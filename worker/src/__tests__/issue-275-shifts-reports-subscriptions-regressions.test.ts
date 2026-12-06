// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import type { Env } from '../types/env';
import { registerReconciliationHandlers } from '../routes/reports-handlers/reconciliation-handlers';
import { registerPnlHandlers } from '../routes/reports-handlers/pnl-handlers';
import { reconcileShiftCash } from '../../../packages/domain/shift/src/policies/cash-reconciliation-policy';
import {
  openCanonicalShift,
  recordShiftSale,
  closeCanonicalShift,
} from '../../../packages/domain/shift/src/policies/shift-lifecycle-policy';
import { settleSubscriptionInvoiceByPayOS } from '../tree/subscriptions/saas-payos-subscription-settlement';
import { processNowPaymentsIpn } from '../../../packages/domain/payment/commands/nowpayments-ipn';

function makeSqliteD1(sqlite: DatabaseSync): D1Database {
  const runMap = new WeakMap<object, () => { success: boolean; meta: { changes: number; last_row_id: number } }>();
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const run = () => {
      const before = Number(sqlite.prepare('SELECT total_changes() AS c').get()?.c ?? 0);
      const res = sqlite.prepare(sql).run(...(args as Array<string | number | null | Uint8Array>));
      const after = Number(sqlite.prepare('SELECT total_changes() AS c').get()?.c ?? 0);
      return { success: true, meta: { changes: after - before, last_row_id: Number(res.lastInsertRowid ?? 0) } };
    };
    const stmt = {
      bind(...values: unknown[]) {
        args = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>() {
        return (sqlite.prepare(sql).get(...(args as Array<string | number | null | Uint8Array>)) ?? null) as T | null;
      },
      async all<T = Record<string, unknown>>() {
        return {
          results: sqlite.prepare(sql).all(...(args as Array<string | number | null | Uint8Array>)) as T[],
          success: true,
          meta: {},
        };
      },
      async run() {
        return run();
      },
      async raw() {
        return [];
      },
    };
    runMap.set(stmt, run);
    return stmt as unknown as D1PreparedStatement;
  };
  return {
    prepare,
    async batch(statements: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => {
          const fn = runMap.get(s);
          if (!fn) throw new Error('Unknown statement in local D1 batch');
          return fn();
        });
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  } as unknown as D1Database;
}

describe('Issue #275 regressions — shifts, reports & subscriptions', () => {
  it('reconciliation report conserves drawer cash across explicit handover, parallel registers, full remittance and partial top-up', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE staff_shifts (
        id TEXT PRIMARY KEY, staff_id TEXT, tenant_id TEXT DEFAULT 'default',
        date TEXT, clock_in TEXT, clock_out TEXT, role TEXT DEFAULT 'cashier',
        attendance_state TEXT DEFAULT 'active'
      );
      CREATE TABLE shift_reconciliations (
        id TEXT PRIMARY KEY, shift_id TEXT, staff_id TEXT, reconciled_by TEXT,
        opening_float INTEGER, cash_payment_total INTEGER, cash_payout_total INTEGER,
        expected_cash INTEGER, actual_cash INTEGER, variance INTEGER,
        variance_status TEXT, denominations TEXT, remitted_cash INTEGER,
        closing_float INTEGER, handover_to_staff_id TEXT, online_sales_total INTEGER,
        tenant_id TEXT DEFAULT 'default', created_at TEXT
      );
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', total INTEGER,
        status TEXT, payment_status TEXT, payment_method TEXT, customer_name TEXT, items TEXT,
        created_at TEXT, cod_paid_at TEXT
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY, order_id TEXT, tenant_id TEXT DEFAULT 'default',
        method TEXT, amount INTEGER, status TEXT, refund_amount INTEGER DEFAULT 0,
        created_at TEXT, updated_at TEXT
      );
    `);

    // Register A morning (07:00-12:00): opening 500k, cash 300k, remitted 300k, closing 500k -> explicit handover to staff-2
    // Register B morning (07:30-12:00, overlapping parallel drawer!): opening 400k, cash 200k, remitted 600k, closing 0
    // Register A afternoon (12:00-18:00, staff-2): opening 650k (500k carried + 150k fresh top-up), cash 100k, remitted 250k, closing 500k
    // Register B afternoon (12:30-18:00, staff-3): opening 300k (fresh injection after Reg B closed at 0), cash 100k, remitted 0, closing 400k
    sqlite.exec(`
      INSERT INTO staff_shifts (id, staff_id, tenant_id, date, clock_in, clock_out) VALUES
        ('sh-a1', 'staff-1', 'cafe-a', '2026-11-28', '2026-11-28T00:00:00.000Z', '2026-11-28T05:00:00.000Z'),
        ('sh-b1', 'staff-b', 'cafe-a', '2026-11-28', '2026-11-28T00:30:00.000Z', '2026-11-28T05:00:00.000Z'),
        ('sh-a2', 'staff-2', 'cafe-a', '2026-11-28', '2026-11-28T05:00:00.000Z', '2026-11-28T11:00:00.000Z'),
        ('sh-b2', 'staff-3', 'cafe-a', '2026-11-28', '2026-11-28T05:30:00.000Z', '2026-11-28T11:00:00.000Z');
      INSERT INTO shift_reconciliations (
        id, shift_id, staff_id, reconciled_by, opening_float, cash_payment_total, cash_payout_total,
        expected_cash, actual_cash, variance, variance_status, denominations, remitted_cash,
        closing_float, handover_to_staff_id, online_sales_total, tenant_id, created_at
      ) VALUES
        ('r-a1', 'sh-a1', 'staff-1', 'staff-1', 500000, 300000, 0, 800000, 800000, 0, 'balanced', '{}', 300000, 500000, 'staff-2', 0, 'cafe-a', '2026-11-28T05:00:00.000Z'),
        ('r-b1', 'sh-b1', 'staff-b', 'staff-b', 400000, 200000, 0, 600000, 600000, 0, 'balanced', '{}', 600000, 0, NULL, 0, 'cafe-a', '2026-11-28T05:01:00.000Z'),
        ('r-a2', 'sh-a2', 'staff-2', 'staff-2', 650000, 100000, 0, 750000, 750000, 0, 'balanced', '{}', 250000, 500000, NULL, 0, 'cafe-a', '2026-11-28T11:00:00.000Z'),
        ('r-b2', 'sh-b2', 'staff-3', 'staff-3', 300000, 100000, 0, 400000, 400000, 0, 'balanced', '{}', 0, 400000, NULL, 0, 'cafe-a', '2026-11-28T11:01:00.000Z');
    `);

    const app = new Hono<{ Bindings: Env }>();
    app.use('*', async (c, next) => {
      c.set('user' as never, { id: 'owner-1', role: 'owner', tenantId: 'cafe-a' } as never);
      c.set('tenantId' as never, 'cafe-a' as never);
      await next();
    });
    registerReconciliationHandlers(app);

    const res = await app.request(
      'http://localhost/reconciliation?from=2026-11-28&to=2026-11-28',
      { headers: { 'X-Tenant-ID': 'cafe-a' } },
      { AURA_DB: makeSqliteD1(sqlite), CASH_RECONCILIATION_ENABLED: 'true', ENVIRONMENT: 'test' } as unknown as Env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        totals: {
          opening_float: number;
          cash_payments: number;
          cash_payouts: number;
          cash_expected: number;
          cash_actual: number;
          remitted_cash: number;
          closing_float: number;
        };
      };
    };
    const s = body.data.totals;
    // Fresh opening float = 500k (Reg A) + 400k (Reg B parallel) + 150k (Reg A top-up) + 300k (Reg B fresh) = 1,350,000
    expect(s.opening_float).toBe(1350000);
    expect(s.cash_payments).toBe(700000);
    expect(s.remitted_cash).toBe(1150000);
    // Unconsumed closing floats = 500k (Reg A afternoon) + 400k (Reg B afternoon) = 900,000
    expect(s.closing_float).toBe(900000);
    // Exact cash conservation: opening_float + net_cash - remitted_cash === closing_float
    expect(s.opening_float + s.cash_payments - s.cash_payouts - s.remitted_cash).toBe(s.closing_float);
  });

  it('P&L recognizes refunded cancelled orders, preserves unclamped cross-day COGS and sums daily total_collected to totals', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', total INTEGER,
        shipping_fee INTEGER DEFAULT 0, service_fee INTEGER DEFAULT 0, tip_amount INTEGER DEFAULT 0,
        discount INTEGER DEFAULT 0, status TEXT, payment_status TEXT, payment_method TEXT,
        customer_name TEXT, items TEXT, created_at TEXT, cod_paid_at TEXT
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY, order_id TEXT, tenant_id TEXT DEFAULT 'default',
        method TEXT, amount INTEGER, status TEXT, refund_status TEXT,
        refund_amount INTEGER DEFAULT 0, refunded_at TEXT, created_at TEXT, updated_at TEXT
      );
      CREATE TABLE inventory_items (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', cost_per_unit INTEGER
      );
      CREATE TABLE inventory_transactions (
        id TEXT PRIMARY KEY, item_id TEXT, tenant_id TEXT DEFAULT 'default',
        type TEXT, quantity REAL, unit_cost INTEGER, created_at TEXT
      );
      CREATE TABLE cash_payouts (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', amount INTEGER,
        status TEXT, created_at TEXT
      );
    `);

    // Day 1 (2026-11-27 ICT): Order paid 100k, later cancelled & fully refunded on Day 2 (2026-11-28 ICT).
    // Day 1 BOM deduction cost 30k; Day 2 BOM release reverses 30k (negative daily COGS on Day 2).
    sqlite.exec(`
      INSERT INTO orders (id, tenant_id, total, status, payment_status, payment_method, items, created_at)
      VALUES ('ord-1', 'cafe-a', 100000, 'cancelled', 'refunded', 'payos', '[{"id":"p1"}]', '2026-11-27T04:00:00.000Z');
      INSERT INTO payments (id, order_id, tenant_id, method, amount, status, refund_status, refund_amount, refunded_at, created_at, updated_at)
      VALUES ('pay-1', 'ord-1', 'cafe-a', 'payos', 100000, 'completed', 'full', 100000, '2026-11-28T04:00:00.000Z', '2026-11-27T04:00:00.000Z', '2026-11-28T04:00:00.000Z');
      INSERT INTO inventory_items (id, tenant_id, cost_per_unit) VALUES ('ing-1', 'cafe-a', 10000);
      INSERT INTO inventory_transactions (id, item_id, tenant_id, type, quantity, unit_cost, created_at) VALUES
        ('tx-out', 'ing-1', 'cafe-a', 'out', -3, 10000, '2026-11-27T04:00:00.000Z'),
        ('tx-rev', 'ing-1', 'cafe-a', 'release', 3, 10000, '2026-11-28T04:00:00.000Z');
    `);

    const app = new Hono<{ Bindings: Env }>();
    app.use('*', async (c, next) => {
      c.set('user' as never, { id: 'owner-1', role: 'owner', tenantId: 'cafe-a' } as never);
      c.set('tenantId' as never, 'cafe-a' as never);
      await next();
    });
    registerPnlHandlers(app);

    const res = await app.request(
      'http://localhost/pnl?from=2026-11-27&to=2026-11-28',
      { headers: { 'X-Tenant-ID': 'cafe-a' } },
      { AURA_DB: makeSqliteD1(sqlite), ENVIRONMENT: 'test' } as unknown as Env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        totals: { gross_sales: number; refunds: number; net_revenue: number; total_collected: number; cogs: number };
        daily: Array<{ date: string; total_collected: number; cogs: number }>;
      };
    };
    const { totals, daily } = body.data;
    // Order recognized on Day 1 (+100k), refunded on Day 2 (-100k) => net_revenue = 0, total_collected = 0
    expect(totals.gross_sales).toBe(100000);
    expect(totals.refunds).toBe(100000);
    expect(totals.net_revenue).toBe(0);
    expect(totals.total_collected).toBe(0);
    // Cross-day BOM reversal nets COGS back to 0 (unclamped Day 2 = -30k)
    expect(totals.cogs).toBe(0);
    expect(daily.find((d) => d.date === '2026-11-28')?.cogs).toBe(-30000);
    expect(daily.find((d) => d.date === '2026-11-28')?.total_collected).toBe(-100000);
    // Daily total_collected sums exactly to totals.total_collected
    expect(daily.reduce((sum, d) => sum + d.total_collected, 0)).toBe(totals.total_collected);
  });

  it('enforces actor, opening_cash and handover recipient validation on legacy shifts without staff_id', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, role TEXT, tenant_id TEXT DEFAULT 'default', is_active INTEGER DEFAULT 1
      );
      CREATE TABLE staff_shifts (
        id TEXT PRIMARY KEY, staff_id TEXT, tenant_id TEXT DEFAULT 'default',
        role TEXT DEFAULT 'cashier', date TEXT, opening_cash INTEGER,
        clock_in TEXT, clock_out TEXT, attendance_state TEXT DEFAULT 'active'
      );
      CREATE TABLE shift_reconciliations (
        id TEXT PRIMARY KEY, shift_id TEXT, staff_id TEXT, reconciled_by TEXT,
        opening_float INTEGER, cash_payment_total INTEGER, cash_payout_total INTEGER,
        expected_cash INTEGER, actual_cash INTEGER, variance INTEGER,
        variance_status TEXT, denominations TEXT, remitted_cash INTEGER,
        closing_float INTEGER, handover_to_staff_id TEXT, online_sales_total INTEGER,
        notes TEXT, tenant_id TEXT DEFAULT 'default', created_at TEXT
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY, order_id TEXT, tenant_id TEXT DEFAULT 'default',
        method TEXT, amount INTEGER, status TEXT, refund_amount INTEGER DEFAULT 0,
        created_at TEXT, updated_at TEXT
      );
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', status TEXT, payment_status TEXT
      );
      CREATE TABLE cash_payment_attributions (
        payment_id TEXT PRIMARY KEY, shift_id TEXT, tenant_id TEXT
      );
      CREATE TABLE cash_payouts (
        id TEXT PRIMARY KEY, shift_id TEXT, tenant_id TEXT DEFAULT 'default',
        amount INTEGER, status TEXT
      );
    `);
    sqlite.exec(`
      INSERT INTO users (id, role, tenant_id, is_active) VALUES
        ('cashier-1', 'cashier', 'cafe-a', 1),
        ('mgr-1', 'manager', 'cafe-a', 1);
      INSERT INTO staff_shifts (id, staff_id, tenant_id, date, opening_cash, clock_in) VALUES
        ('sh-legacy-no-staff', NULL, 'cafe-a', '2026-11-28', 500000, '2026-11-28T01:00:00.000Z'),
        ('sh-no-opening', 'mgr-1', 'cafe-a', '2026-11-28', NULL, '2026-11-28T02:00:00.000Z');
    `);
    const db = makeSqliteD1(sqlite);

    // Non-supervisory cashier cannot reconcile a shift with null staff_id
    await expect(
      reconcileShiftCash(db, { shift_id: 'sh-legacy-no-staff', actual_cash: 500000 }, 'cashier-1', 'cafe-a', 'cashier'),
    ).rejects.toThrow();

    // Missing opening_cash on shift rejects with 409 instead of trusting client opening_float
    await expect(
      reconcileShiftCash(
        db,
        { shift_id: 'sh-no-opening', opening_float: 999999, actual_cash: 999999 },
        'mgr-1',
        'cafe-a',
        'manager',
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Unknown handover_to_staff_id on legacy shift is rejected with 400
    await expect(
      reconcileShiftCash(
        db,
        {
          shift_id: 'sh-legacy-no-staff',
          actual_cash: 500000,
          handover_to_staff_id: 'ghost-staff',
        },
        'mgr-1',
        'cafe-a',
        'manager',
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('hardens canonical shift lifecycle: atomic open, COD cash sales, payout deduction on close and fallback double-close guard', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE staff_shifts (
        id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, staff_name TEXT, role TEXT,
        operating_unit_id TEXT, date TEXT, shift_type TEXT, clock_in TEXT, clock_out TEXT,
        opening_cash INTEGER DEFAULT 0, actual_cash INTEGER, expected_cash INTEGER,
        cash_variance INTEGER, order_count INTEGER DEFAULT 0, total_sales INTEGER DEFAULT 0,
        cash_sales INTEGER DEFAULT 0, online_sales INTEGER DEFAULT 0,
        status TEXT DEFAULT 'open', notes TEXT, tenant_id TEXT DEFAULT 'default',
        created_at TEXT, updated_at TEXT
      );
      CREATE TABLE cash_payouts (
        id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, amount INTEGER NOT NULL,
        status TEXT DEFAULT 'completed', tenant_id TEXT DEFAULT 'default'
      );
    `);
    const db = makeSqliteD1(sqlite);

    const opened = await openCanonicalShift(db, {
      staffId: 'staff-1',
      staffName: 'Lan',
      role: 'cashier',
      openingCash: 500000,
      tenantId: 'cafe-a',
    });
    expect(opened.ok).toBe(true);
    const shiftId = opened.shift!.id;

    // Duplicate active shift for same staff in same tenant is rejected
    const dup = await openCanonicalShift(db, {
      staffId: 'staff-1',
      staffName: 'Lan',
      role: 'cashier',
      openingCash: 500000,
      tenantId: 'cafe-a',
    });
    expect(dup.ok).toBe(false);
    expect(dup.error).toBe('duplicate_active_shift');

    // COD sale must be counted in cash_sales, not online_sales
    const codSale = await recordShiftSale(db, {
      shiftId,
      amount: 120000,
      paymentMethod: 'cod',
      tenantId: 'cafe-a',
    });
    expect(codSale.ok).toBe(true);
    const shiftRow = sqlite
      .prepare(`SELECT cash_sales, online_sales, total_sales FROM staff_shifts WHERE id = ?`)
      .get(shiftId) as { cash_sales: number; online_sales: number; total_sales: number };
    expect(shiftRow.cash_sales).toBe(120000);
    expect(shiftRow.online_sales).toBe(0);

    // Record a completed cash payout of 70k in the same tenant (and an unrelated tenant payout that must be ignored)
    sqlite
      .prepare(
        `INSERT INTO cash_payouts (id, shift_id, amount, status, tenant_id)
         VALUES ('cp-1', ?, 70000, 'completed', 'cafe-a'),
                ('cp-other', ?, 99000, 'completed', 'cafe-b')`,
      )
      .run(shiftId, shiftId);

    // Expected cash = 500k opening + 120k cod cash_sales - 70k payout = 550k
    const closed = await closeCanonicalShift(db, {
      shiftId,
      actualCash: 550000,
      closedByStaffId: 'staff-1',
      closedByRole: 'cashier',
      tenantId: 'cafe-a',
    });
    expect(closed.ok).toBe(true);
    expect(closed.shift?.expected_cash).toBe(550000);
    expect(closed.variance).toBe(0);

    // Second close attempt must be rejected
    const secondClose = await closeCanonicalShift(db, {
      shiftId,
      actualCash: 550000,
      closedByStaffId: 'staff-1',
      closedByRole: 'cashier',
      tenantId: 'cafe-a',
    });
    expect(secondClose.ok).toBe(false);
    expect(secondClose.error).toBe('shift_already_closed');
  });

  it('prevents PayOS and NowPayments subscription webhooks from reviving cancelled subscriptions or clearing past_due while another overdue invoice exists', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL,
        billing_cycle TEXT DEFAULT 'monthly',
        current_period_start TEXT, current_period_end TEXT,
        next_billing_date TEXT, updated_at TEXT
      );
      CREATE TABLE subscription_invoices (
        id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
        amount_vnd INTEGER NOT NULL, status TEXT NOT NULL,
        period_start TEXT, period_end TEXT,
        payment_method TEXT, payment_ref TEXT, paid_at TEXT, updated_at TEXT
      );
    `);

    // Case 1: Cancelled subscription receives late PayOS settlement -> invoice paid, subscription stays cancelled
    sqlite.exec(`
      INSERT INTO subscriptions (id, tenant_id, status, billing_cycle, current_period_start, current_period_end)
      VALUES ('sub-cancelled', 'cafe-a', 'cancelled', 'monthly', '2026-11-01', '2026-12-01');
      INSERT INTO subscription_invoices (id, subscription_id, tenant_id, amount_vnd, status, period_start, period_end, payment_ref)
      VALUES ('inv-payos-c', 'sub-cancelled', 'cafe-a', 299000, 'pending', '2026-11-01', '2026-12-01', 'payos:777001');
    `);

    // Case 2: past_due subscription with TWO overdue invoices receives settlement for only ONE -> stays past_due
    sqlite.exec(`
      INSERT INTO subscriptions (id, tenant_id, status, billing_cycle, current_period_start, current_period_end)
      VALUES ('sub-pastdue', 'cafe-b', 'past_due', 'monthly', '2026-11-01', '2026-12-01');
      INSERT INTO subscription_invoices (id, subscription_id, tenant_id, amount_vnd, status, period_start, period_end, payment_ref)
      VALUES
        ('inv-pd-1', 'sub-pastdue', 'cafe-b', 299000, 'overdue', '2026-10-01', '2026-11-01', 'payos:777002'),
        ('inv-pd-2', 'sub-pastdue', 'cafe-b', 299000, 'overdue', '2026-11-01', '2026-12-01', 'np:888002');
    `);
    const db = makeSqliteD1(sqlite);

    const payosCancelRes = await settleSubscriptionInvoiceByPayOS(db, {
      orderCode: '777001',
      amountPaid: 299000,
      isPaid: true,
      nowIso: '2026-11-28T05:00:00.000Z',
    });
    expect(payosCancelRes.handled).toBe(true);
    const subCancelled = sqlite
      .prepare(`SELECT status FROM subscriptions WHERE id = 'sub-cancelled'`)
      .get() as { status: string };
    expect(subCancelled.status).toBe('cancelled');
    const invCancelled = sqlite
      .prepare(`SELECT status FROM subscription_invoices WHERE id = 'inv-payos-c'`)
      .get() as { status: string };
    expect(invCancelled.status).toBe('paid');

    // Paying only the first overdue invoice leaves sub-pastdue in past_due because inv-pd-2 is still overdue
    const payosPastDueRes = await settleSubscriptionInvoiceByPayOS(db, {
      orderCode: '777002',
      amountPaid: 299000,
      isPaid: true,
      nowIso: '2026-11-28T05:05:00.000Z',
    });
    expect(payosPastDueRes.handled).toBe(true);
    const stillPastDue = sqlite
      .prepare(`SELECT status FROM subscriptions WHERE id = 'sub-pastdue'`)
      .get() as { status: string };
    expect(stillPastDue.status).toBe('past_due');

    // Now paying the final remaining overdue invoice via NowPayments recovers sub-pastdue -> active
    const npRes = await processNowPaymentsIpn(db, {
      payment_id: 'np:888002',
      payment_status: 'finished',
      order_id: 'inv-pd-2',
      price_amount: 299000,
      actually_paid: 12,
      pay_amount: 12,
      price_currency: 'vnd',
      pay_currency: 'usdttrc20',
    });
    expect(npRes.ok).toBe(true);
    const recoveredSub = sqlite
      .prepare(`SELECT status FROM subscriptions WHERE id = 'sub-pastdue'`)
      .get() as { status: string };
    expect(recoveredSub.status).toBe('active');
  });
});
