// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { D1Database, D1PreparedStatement, KVNamespace } from '@cloudflare/workers-types';
import type { Env } from '../types/env';
import { handleRefund } from '../routes/refunds-handlers/mutation-handlers';
import { handleRecallKdsOrder } from '../routes/orders-hono-handlers/kds-handlers';
import { runPaymentReconciliation } from '../routes/cron-handlers/payment-reconcile';
import { reconcilePayOSPayment } from '../../../packages/domain/payment/commands/payos-reconcile';
import { FINANCIAL_ROLES } from '../../../packages/domain/payment/policies/payment-access';
import { splitOrders } from '../../../packages/domain/order/commands/split-orders';
import { reconcileShiftCash } from '../../../packages/domain/shift/src/policies/cash-reconciliation-policy';
import { compensateVoidedOrder } from '../../../packages/domain/order/policies/order-rollback';
import { paymentSqliteDB, signedPayOSResponse } from './helpers/payment-sqlite-db';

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

function buildRefundApp(db: D1Database, actor: { id: string; role: string; tenantId: string }) {
  const app = new Hono<{ Bindings: Env }>();
  app.use('*', async (c, next) => {
    c.set('user' as never, actor as never);
    c.set('tenantId' as never, actor.tenantId as never);
    await next();
  });
  app.post('/refund', (c) => handleRefund(c));
  return {
    post: (body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) =>
      app.request(
        'http://localhost/refund',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': actor.tenantId, ...extraHeaders },
          body: JSON.stringify(body),
        },
        { AURA_DB: db, ENVIRONMENT: 'test', CASH_RECONCILIATION_ENABLED: 'true' } as unknown as Env,
      ),
  };
}

function createRefundFinanceSchema(sqlite: DatabaseSync) {
  sqlite.exec(`
    ALTER TABLE orders ADD COLUMN points_earned INTEGER DEFAULT 0;
    ALTER TABLE orders ADD COLUMN cashback_earned INTEGER DEFAULT 0;
    CREATE TABLE customers (
      id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', name TEXT, phone TEXT,
      points INTEGER DEFAULT 0, loyalty_points INTEGER DEFAULT 0, lifetime_points INTEGER DEFAULT 0,
      loyalty_tier TEXT DEFAULT 'bronze', cashback_balance INTEGER DEFAULT 0, total_spent INTEGER DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE loyalty_transactions (
      id TEXT PRIMARY KEY, customer_id TEXT, order_id TEXT, points INTEGER, type TEXT,
      description TEXT, tenant_id TEXT DEFAULT 'default', created_at TEXT
    );
    CREATE TABLE loyalty_point_logs (
      id TEXT PRIMARY KEY, customer_id TEXT, order_id TEXT, points_change INTEGER,
      reason TEXT, balance_after INTEGER, description TEXT,
      tenant_id TEXT DEFAULT 'default', created_at TEXT
    );
    CREATE TABLE loyalty_audit_log (
      id TEXT PRIMARY KEY, customer_id TEXT, action TEXT, amount_vnd INTEGER,
      order_id TEXT, metadata TEXT, tenant_id TEXT DEFAULT 'default', created_at TEXT
    );
    CREATE TABLE loyalty_accounts (
      id TEXT PRIMARY KEY, customer_id TEXT, tenant_id TEXT DEFAULT 'default',
      current_points INTEGER DEFAULT 0, lifetime_points INTEGER DEFAULT 0,
      tier TEXT DEFAULT 'bronze', updated_at TEXT
    );
    CREATE TABLE cashback_transactions (
      id TEXT PRIMARY KEY, customer_id TEXT, order_id TEXT, amount INTEGER, type TEXT,
      description TEXT, tenant_id TEXT DEFAULT 'default', created_at TEXT
    );
    CREATE TABLE vouchers (
      id TEXT PRIMARY KEY, code TEXT, customer_id TEXT, order_id TEXT, status TEXT,
      used_at TEXT, tenant_id TEXT DEFAULT 'default', updated_at TEXT
    );
    CREATE TABLE promotions (
      id TEXT PRIMARY KEY, code TEXT, current_uses INTEGER DEFAULT 0,
      tenant_id TEXT DEFAULT 'default', updated_at TEXT
    );
    CREATE TABLE promotion_usages (
      id TEXT PRIMARY KEY, promotion_id TEXT, order_id TEXT, customer_id TEXT,
      discount_amount INTEGER, tenant_id TEXT DEFAULT 'default', created_at TEXT
    );
    CREATE TABLE staff_shifts (
      id TEXT PRIMARY KEY, staff_id TEXT NOT NULL, tenant_id TEXT DEFAULT 'default',
      role TEXT DEFAULT 'cashier', date TEXT, opening_cash INTEGER,
      hours_worked REAL DEFAULT 0, status TEXT DEFAULT 'open', notes TEXT,
      clock_in TEXT, clock_out TEXT, attendance_state TEXT DEFAULT 'active'
    );
    CREATE TABLE cash_payment_attributions (
      payment_id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE cash_payouts (
      id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, amount INTEGER NOT NULL,
      reason TEXT, category TEXT, created_by TEXT, notes TEXT,
      status TEXT DEFAULT 'completed', tenant_id TEXT DEFAULT 'default',
      created_at TEXT
    );
    CREATE TABLE shift_reconciliations (
      id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, staff_id TEXT, reconciled_by TEXT,
      opening_float INTEGER NOT NULL, opening_cash INTEGER DEFAULT 0,
      cash_payment_total INTEGER NOT NULL, cash_sales INTEGER DEFAULT 0,
      cash_payout_total INTEGER NOT NULL, expected_cash INTEGER NOT NULL,
      actual_cash INTEGER NOT NULL, variance INTEGER NOT NULL,
      variance_amount INTEGER DEFAULT 0, variance_status TEXT NOT NULL, status TEXT,
      denominations TEXT, remitted_cash INTEGER DEFAULT 0,
      closing_float INTEGER DEFAULT 0, handover_to_staff_id TEXT,
      online_sales_total INTEGER DEFAULT 0, notes TEXT,
      tenant_id TEXT DEFAULT 'default', created_at TEXT NOT NULL
    );
  `);
}

describe('Issue #275 regressions — refunds, payments, orders, KDS & roles', () => {
  it('avoids double-deducting unattributed cash full refund while recording partial cash refund payout', async () => {
    const fixture = paymentSqliteDB();
    createRefundFinanceSchema(fixture.sqlite);
    fixture.sqlite.exec(`ALTER TABLE payments ADD COLUMN tenant_id TEXT DEFAULT 'default'`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN discount INTEGER DEFAULT 0`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN points_used INTEGER DEFAULT 0`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN cashback_used INTEGER DEFAULT 0`);

    fixture.staffAccount('cashier-1', 'manager', 'cafe-a');
    fixture.sqlite
      .prepare(
        `INSERT INTO staff_shifts (id, staff_id, tenant_id, role, date, opening_cash, clock_in, clock_out)
         VALUES ('sh-1', 'cashier-1', 'cafe-a', 'manager', '2026-11-28', 500000, '2026-11-28T01:00:00.000Z', NULL)`,
      )
      .run();

    // Order 1: unattributed cash payment fully refunded during open shift
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, total, payment_status, payment_method, status, created_at, updated_at)
         VALUES ('ord-cash-full', 'cafe-a', 100000, 'paid', 'cash', 'pending', '2026-11-28T02:00:00.000Z', '2026-11-28T02:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, tenant_id, method, amount, status, created_at, updated_at)
         VALUES ('pay-cash-full', 'ord-cash-full', 'cafe-a', 'cash', 100000, 'completed', '2026-11-28T02:00:00.000Z', '2026-11-28T02:00:00.000Z')`,
      )
      .run();

    // Order 2: unattributed cash payment partially refunded (40k of 100k) during same open shift
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, total, payment_status, payment_method, status, created_at, updated_at)
         VALUES ('ord-cash-part', 'cafe-a', 100000, 'paid', 'cash', 'completed', '2026-11-28T02:10:00.000Z', '2026-11-28T02:10:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, tenant_id, method, amount, status, created_at, updated_at)
         VALUES ('pay-cash-part', 'ord-cash-part', 'cafe-a', 'cash', 100000, 'completed', '2026-11-28T02:10:00.000Z', '2026-11-28T02:10:00.000Z')`,
      )
      .run();

    const api = buildRefundApp(fixture.db, { id: 'cashier-1', role: 'manager', tenantId: 'cafe-a' });

    const fullRes = await api.post({
      paymentId: 'pay-cash-full',
      amount: 100000,
      reason: 'Customer cancelled before prep',
      manual_transfer_ref: 'ref-full-1',
    });
    expect(fullRes.status).toBe(200);

    const partRes = await api.post({
      paymentId: 'pay-cash-part',
      amount: 40000,
      reason: 'Missing add-on',
      manual_transfer_ref: 'ref-part-1',
    });
    expect(partRes.status).toBe(200);

    const payouts = fixture.sqlite
      .prepare(`SELECT id, amount FROM cash_payouts WHERE shift_id = 'sh-1' AND status = 'completed' ORDER BY id`)
      .all() as Array<{ id: string; amount: number }>;
    // Only the partial refund creates a completed cash_payouts row; full unattributed cash refund does not.
    expect(payouts).toHaveLength(1);
    expect(payouts[0].id).toMatch(/^cpo_pref_/);
    expect(payouts[0].amount).toBe(40000);

    // Reconciling the shift must expect opening(500k) + remaining cash order(100k) - partial payout(40k) = 560k.
    const recon = await reconcileShiftCash(
      fixture.db,
      {
        shift_id: 'sh-1',
        opening_float: 500000,
        denominations: {
          denominations: [
            { denomination: 500000, count: 1 },
            { denomination: 50000, count: 1 },
            { denomination: 10000, count: 1 },
          ],
          total: 560000,
        },
      },
      'cashier-1',
      'cafe-a',
      'manager',
    );
    expect(recon.cash_payment_total).toBe(100000);
    expect(recon.cash_payout_total).toBe(40000);
    expect(recon.expected_cash).toBe(560000);
    expect(recon.variance).toBe(0);
  });

  it('full refund on a completed order refunds cash only and keeps consumed points/cashback/voucher intact', async () => {
    const fixture = paymentSqliteDB();
    createRefundFinanceSchema(fixture.sqlite);
    fixture.sqlite.exec(`ALTER TABLE payments ADD COLUMN tenant_id TEXT DEFAULT 'default'`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN discount INTEGER DEFAULT 0`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN points_used INTEGER DEFAULT 50`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN cashback_used INTEGER DEFAULT 10000`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN voucher_code TEXT`);
    fixture.sqlite.exec(`ALTER TABLE orders ADD COLUMN promo_code TEXT`);

    fixture.staffAccount('mgr-1', 'manager', 'cafe-a');
    fixture.sqlite
      .prepare(
        `INSERT INTO refund_tenant_readiness (tenant_id, reconciled_at, reconciled_by, evidence)
         VALUES ('cafe-a', '2026-11-28T00:00:00.000Z', 'mgr-1', 'bank-reconciled')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO customers (id, tenant_id, name, phone, points, cashback_balance, total_spent)
         VALUES ('cust-1', 'cafe-a', 'An', '0901234567', 200, 15000, 100000)`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, customer_id, total, payment_status, payment_method, status, points_used, cashback_used, voucher_code, promo_code, created_at, updated_at)
         VALUES ('ord-done', 'cafe-a', 'cust-1', 60000, 'paid', 'payos', 'completed', 50, 10000, 'VCH-DONE', 'PROMO10', '2026-11-28T02:00:00.000Z', '2026-11-28T02:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, tenant_id, method, amount, status, transaction_id, created_at, updated_at)
         VALUES ('pay-done', 'ord-done', 'cafe-a', 'payos', 60000, 'completed', '123456', '2026-11-28T02:00:00.000Z', '2026-11-28T02:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO loyalty_transactions (id, customer_id, order_id, points, type, description, tenant_id, created_at)
         VALUES ('lt-redeem', 'cust-1', 'ord-done', -50, 'redeem', 'Redeemed', 'cafe-a', '2026-11-28T02:00:00.000Z'),
                ('lt-earn', 'cust-1', 'ord-done', 10, 'earn', 'Earned', 'cafe-a', '2026-11-28T02:05:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO cashback_transactions (id, customer_id, order_id, amount, type, description, tenant_id, created_at)
         VALUES ('cb-redeem', 'cust-1', 'ord-done', -10000, 'redeem', 'Used cashback', 'cafe-a', '2026-11-28T02:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO vouchers (id, code, customer_id, order_id, status, used_at, tenant_id)
         VALUES ('vch-1', 'VCH-DONE', 'cust-1', 'ord-done', 'used', '2026-11-28T02:00:00.000Z', 'cafe-a')`,
      )
      .run();
    fixture.sqlite
      .prepare(`INSERT INTO promotions (id, code, current_uses, tenant_id) VALUES ('promo-1', 'PROMO10', 1, 'cafe-a')`)
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO promotion_usages (id, promotion_id, order_id, customer_id, discount_amount, tenant_id, created_at)
         VALUES ('pu-1', 'promo-1', 'ord-done', 'cust-1', 10000, 'cafe-a', '2026-11-28T02:00:00.000Z')`,
      )
      .run();

    const api = buildRefundApp(fixture.db, { id: 'mgr-1', role: 'manager', tenantId: 'cafe-a' });
    const res = await api.post({
      paymentId: 'pay-done',
      amount: 60000,
      reason: 'Quality complaint after service',
      manual_transfer_ref: 'bank-ref-done-1',
    });
    expect(res.status).toBe(200);

    const order = fixture.sqlite
      .prepare(`SELECT status, payment_status FROM orders WHERE id = 'ord-done'`)
      .get() as { status: string; payment_status: string };
    expect(order.status).toBe('completed');
    expect(order.payment_status).toBe('refunded');

    const cust = fixture.sqlite
      .prepare(`SELECT points, cashback_balance, total_spent FROM customers WHERE id = 'cust-1'`)
      .get() as { points: number; cashback_balance: number; total_spent: number };
    expect(cust.points).toBe(200);
    expect(cust.cashback_balance).toBe(15000);
    expect(cust.total_spent).toBe(40000);

    const voucher = fixture.sqlite.prepare(`SELECT status FROM vouchers WHERE id = 'vch-1'`).get() as { status: string };
    expect(voucher.status).toBe('used');

    const promo = fixture.sqlite.prepare(`SELECT current_uses FROM promotions WHERE id = 'promo-1'`).get() as { current_uses: number };
    expect(promo.current_uses).toBe(1);
  });

  it('enforces idempotent refund replay and exact remaining customers.total_spent delta on partial-refund-then-cancel', async () => {
    const fixture = paymentSqliteDB();
    createRefundFinanceSchema(fixture.sqlite);
    fixture.sqlite.exec(`ALTER TABLE payments ADD COLUMN tenant_id TEXT DEFAULT 'default'`);
    fixture.staffAccount('mgr-1', 'manager', 'cafe-a');
    fixture.sqlite
      .prepare(
        `INSERT INTO refund_tenant_readiness (tenant_id, reconciled_at, reconciled_by, evidence)
         VALUES ('cafe-a', '2026-11-28T00:00:00.000Z', 'mgr-1', 'bank-reconciled')`,
      )
      .run();

    fixture.sqlite
      .prepare(`INSERT INTO customers (id, tenant_id, name, phone, loyalty_points, lifetime_points, total_spent) VALUES ('cust-2', 'cafe-a', 'Binh', '0907654321', 10, 10, 120000)`)
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, customer_id, total, points_earned, payment_status, payment_method, status, created_at, updated_at)
         VALUES ('ord-part-cancel', 'cafe-a', 'cust-2', 100000, 10, 'paid', 'payos', 'preparing', '2026-11-28T03:00:00.000Z', '2026-11-28T03:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO loyalty_point_logs (id, customer_id, order_id, points_change, reason, balance_after, description, tenant_id, created_at)
         VALUES ('ptl-earn-pc', 'cust-2', 'ord-part-cancel', 10, 'earn', 10, 'Earned on order', 'cafe-a', '2026-11-28T03:00:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, tenant_id, method, amount, status, transaction_id, created_at, updated_at)
         VALUES ('pay-part-cancel', 'ord-part-cancel', 'cafe-a', 'payos', 100000, 'completed', '123457', '2026-11-28T03:00:00.000Z', '2026-11-28T03:00:00.000Z')`,
      )
      .run();

    const api = buildRefundApp(fixture.db, { id: 'mgr-1', role: 'manager', tenantId: 'cafe-a' });
    const first = await api.post({
      paymentId: 'pay-part-cancel',
      amount: 40000,
      reason: 'Item out of stock',
      idempotency_key: 'idem-part-40k',
      manual_transfer_ref: 'bank-pc-40k',
    });
    expect(first.status).toBe(200);

    // Replay same manual_transfer_ref after settlement + loyalty reversal completed
    // is rejected with 409 and must never double-refund or double-decrement total_spent.
    const replay = await api.post({
      paymentId: 'pay-part-cancel',
      amount: 40000,
      reason: 'Item out of stock',
      idempotency_key: 'idem-part-40k',
      manual_transfer_ref: 'bank-pc-40k',
    });
    expect(replay.status).toBe(409);

    const afterPartial = fixture.sqlite
      .prepare(`SELECT total_spent FROM customers WHERE id = 'cust-2'`)
      .get() as { total_spent: number };
    expect(afterPartial.total_spent).toBe(80000);

    // Subsequent order cancellation rollback must subtract ONLY remaining 60k (120k - 40k - 60k = 20k, not 0)
    await compensateVoidedOrder({
      db: fixture.db,
      orderId: 'ord-part-cancel',
      tenantId: 'cafe-a',
      reason: 'Remaining order cancelled',
      preCancelStatus: 'preparing',
    });
    const afterCancel = fixture.sqlite
      .prepare(`SELECT total_spent FROM customers WHERE id = 'cust-2'`)
      .get() as { total_spent: number };
    expect(afterCancel.total_spent).toBe(20000);
  });

  it('recovers split-brain PayOS settlements and isolates late payments on cancelled orders', async () => {
    const fixture = paymentSqliteDB();
    fixture.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS staff_shifts (
        id TEXT PRIMARY KEY, staff_id TEXT, tenant_id TEXT DEFAULT 'default',
        role TEXT DEFAULT 'cashier', status TEXT DEFAULT 'open',
        clock_in TEXT, clock_out TEXT, online_sales INTEGER DEFAULT 0,
        total_sales INTEGER DEFAULT 0, order_count INTEGER DEFAULT 0, updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS _metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, value REAL, tags TEXT, created_at TEXT
      );
    `);
    fixture.sqlite
      .prepare(
        `INSERT INTO staff_shifts (id, staff_id, tenant_id, role, status, clock_in, online_sales, total_sales)
         VALUES ('shift-payos-1', 'cashier-1', 'cafe-a', 'cashier', 'open', '2026-11-28T00:00:00.000Z', 0, 0)`,
      )
      .run();

    // Case A: Split-brain — payments.status is already 'completed', while orders.payment_status is still 'unpaid'.
    // Reconcile must repair the order, report outcome='settled' (orderChanged), and credit open shift online_sales.
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, total, payment_status, payment_method, status, created_at, updated_at)
         VALUES ('ord-split', 'cafe-a', 75000, 'unpaid', 'payos', 'confirmed', '2026-11-28T01:00:00.000Z', '2026-11-28T01:05:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, method, amount, status, transaction_id, created_at, updated_at)
         VALUES ('pay-split', 'ord-split', 'payos', 75000, 'completed', '999002', '2026-11-28T01:00:00.000Z', '2026-11-28T01:00:00.000Z')`,
      )
      .run();

    // Case B: Late payment arriving after order reached terminal 'cancelled' state.
    fixture.sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, total, payment_status, payment_method, status, created_at, updated_at)
         VALUES ('ord-cancelled', 'cafe-a', 50000, 'unpaid', 'payos', 'cancelled', '2026-11-28T01:00:00.000Z', '2026-11-28T01:05:00.000Z')`,
      )
      .run();
    fixture.sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, method, amount, status, transaction_id, created_at, updated_at)
         VALUES ('pay-cancelled', 'ord-cancelled', 'payos', 50000, 'pending', '999001', '2026-11-28T01:00:00.000Z', '2026-11-28T01:00:00.000Z')`,
      )
      .run();

    const checksumKey = 'test-payos-checksum-key';
    const kvStore = new Map<string, string>();
    const kv = {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvStore.set(k, v);
      },
    } as unknown as KVNamespace;

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        signedPayOSResponse(
          { orderCode: 999002, amount: 75000, amountPaid: 75000, status: 'PAID' },
          checksumKey,
        ),
      )
      .mockResolvedValueOnce(
        signedPayOSResponse(
          { orderCode: 999001, amount: 50000, amountPaid: 50000, status: 'PAID' },
          checksumKey,
        ),
      );
    try {
      const splitRes = await reconcilePayOSPayment({
        db: fixture.db,
        kv,
        paymentId: 'pay-split',
        clientId: 'cid',
        apiKey: 'akey',
        checksumKey,
        tenantId: 'cafe-a',
        source: 'manual',
      });
      expect(splitRes.ok).toBe(true);
      expect(splitRes.outcome).toBe('settled');
      expect(splitRes.paymentChanged).toBe(true);

      const splitOrder = fixture.sqlite
        .prepare(`SELECT status, payment_status FROM orders WHERE id = 'ord-split'`)
        .get() as { status: string; payment_status: string };
      expect(splitOrder.payment_status).toBe('paid');

      const shiftAfterSplit = fixture.sqlite
        .prepare(`SELECT online_sales FROM staff_shifts WHERE id = 'shift-payos-1'`)
        .get() as { online_sales: number };
      expect(shiftAfterSplit.online_sales).toBe(75000);

      const cancelledRes = await reconcilePayOSPayment({
        db: fixture.db,
        kv,
        paymentId: 'pay-cancelled',
        clientId: 'cid',
        apiKey: 'akey',
        checksumKey,
        tenantId: 'cafe-a',
        source: 'manual',
      });
      expect(cancelledRes.ok).toBe(true);

      const replayCancelled = await reconcilePayOSPayment({
        db: fixture.db,
        kv,
        paymentId: 'pay-cancelled',
        clientId: 'cid',
        apiKey: 'akey',
        checksumKey,
        tenantId: 'cafe-a',
        source: 'manual',
      });
      expect(replayCancelled.outcome).toBe('already_settled');
      expect(replayCancelled.paymentChanged).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }

    const cancelledOrder = fixture.sqlite
      .prepare(`SELECT status, payment_status, notes FROM orders WHERE id = 'ord-cancelled'`)
      .get() as { status: string; payment_status: string; notes: string | null };
    expect(cancelledOrder.status).toBe('cancelled');
    expect(cancelledOrder.payment_status).toBe('paid');
    expect(cancelledOrder.notes ?? '').toContain('PAID_ON_CANCELLED_ORDER_REQUIRES_REVIEW');

    // Cancelled order's late payment MUST NOT credit the active shift's online_sales.
    const shiftAfterCancelled = fixture.sqlite
      .prepare(`SELECT online_sales FROM staff_shifts WHERE id = 'shift-payos-1'`)
      .get() as { online_sales: number };
    expect(shiftAfterCancelled.online_sales).toBe(75000);
    expect([...kvStore.values()].some((v) => v.includes('PAID_ON_CANCELLED_ORDER'))).toBe(true);
  });

  it('rejects splitOrders without parent_order_id and blocks cross-tenant parent_order_id', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', table_id TEXT,
        total INTEGER, status TEXT, payment_status TEXT, items TEXT
      );
      CREATE TABLE cafe_tables (id TEXT PRIMARY KEY, table_number TEXT, tenant_id TEXT DEFAULT 'default', status TEXT);
    `);
    sqlite.prepare(`INSERT INTO cafe_tables (id, table_number, tenant_id, status) VALUES ('tbl-1', 'T1', 'cafe-a', 'occupied')`).run();
    sqlite
      .prepare(`INSERT INTO orders (id, tenant_id, table_id, total, status, payment_status, items) VALUES ('ord-b', 'cafe-b', 'tbl-1', 100000, 'pending', 'unpaid', '[]')`)
      .run();
    const db = makeSqliteD1(sqlite);

    const twoOrders = [
      {
        items: [{ id: 'p1', name: 'Latte', price: 50000, quantity: 1 }],
        customer_name: 'Guest A',
        customer_phone: '0901234567',
      },
      {
        items: [{ id: 'p2', name: 'Espresso', price: 50000, quantity: 1 }],
        customer_name: 'Guest B',
        customer_phone: '0901234568',
      },
    ];
    const missingParentReq = new Request('http://localhost/api/orders/split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': 'cafe-a' },
      body: JSON.stringify({ table_id: 'tbl-1', orders: twoOrders }),
    });
    const missingParentRes = await splitOrders(missingParentReq, { AURA_DB: db }, undefined, {
      id: 'staff-a',
      role: 'cashier',
      tenantId: 'cafe-a',
    });
    expect(missingParentRes.status).toBe(400);

    const foreignParentReq = new Request('http://localhost/api/orders/split', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': 'cafe-a' },
      body: JSON.stringify({ parent_order_id: 'ord-b', table_id: 'tbl-1', orders: twoOrders }),
    });
    const foreignParentRes = await splitOrders(foreignParentReq, { AURA_DB: db }, undefined, {
      id: 'staff-a',
      role: 'cashier',
      tenantId: 'cafe-a',
    });
    expect(foreignParentRes.status).toBe(404);
  });

  it('blocks KDS recall on served orders with an issued e-invoice and keeps payment reconcile cron off partially_refunded orders', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE orders (
        id TEXT PRIMARY KEY, tenant_id TEXT DEFAULT 'default', status TEXT,
        payment_status TEXT, total INTEGER, items TEXT, customer_name TEXT,
        customer_phone TEXT, table_id TEXT, created_at TEXT, updated_at TEXT
      );
      CREATE TABLE erpnext_mappings (
        id TEXT PRIMARY KEY, aura_order_id TEXT, local_type TEXT, local_id TEXT,
        sync_status TEXT, erpnext_id TEXT, erpnext_invoice_id TEXT
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY, order_id TEXT, method TEXT, amount INTEGER, status TEXT,
        transaction_id TEXT, refund_status TEXT, created_at TEXT, updated_at TEXT
      );
      CREATE TABLE payment_reconciliation_jobs (
        payment_id TEXT PRIMARY KEY, next_attempt_at TEXT, lease_until TEXT,
        lease_owner TEXT, last_checked_at TEXT, last_outcome TEXT,
        attempts INTEGER DEFAULT 0, updated_at TEXT
      );
    `);
    sqlite
      .prepare(
        `INSERT INTO orders (id, tenant_id, status, payment_status, total, items, created_at, updated_at)
         VALUES ('ord-inv', 'cafe-a', 'served', 'paid', 80000, '[]', '2026-11-28T01:00:00.000Z', '2026-11-28T01:05:00.000Z'),
                ('ord-pref', 'cafe-a', 'completed', 'partially_refunded', 80000, '[]', '2026-11-28T00:00:00.000Z', '2026-11-28T00:10:00.000Z')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO erpnext_mappings (id, aura_order_id, local_type, local_id, sync_status, erpnext_id, erpnext_invoice_id)
         VALUES ('map-1', 'ord-inv', 'order', 'ord-inv', 'synced', 'SINV-001', 'SINV-001')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO payments (id, order_id, method, amount, status, transaction_id, refund_status, created_at, updated_at)
         VALUES ('pay-pref', 'ord-pref', 'payos', 80000, 'completed', '888001', 'partial', '2026-11-28T00:00:00.000Z', '2026-11-28T00:10:00.000Z')`,
      )
      .run();
    const db = makeSqliteD1(sqlite);

    const app = new Hono<{ Bindings: Env }>();
    app.use('*', async (c, next) => {
      c.set('user' as never, { id: 'chef-1', role: 'kitchen', tenantId: 'cafe-a' } as never);
      c.set('tenantId' as never, 'cafe-a' as never);
      await next();
    });
    app.post('/:id/recall', handleRecallKdsOrder);

    const recallRes = await app.request(
      'http://localhost/ord-inv/recall',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': 'cafe-a' },
        body: JSON.stringify({ target_status: 'preparing' }),
      },
      { AURA_DB: db, ENVIRONMENT: 'test' } as unknown as Env,
    );
    expect(recallRes.status).toBe(409);
    const recallBody = (await recallRes.json()) as { code?: string };
    expect(recallBody.code).toBe('EINVOICE_ADJUSTMENT_REQUIRED');

    // Cron payment reconciliation must not sweep partially_refunded orders
    const cronRes = await runPaymentReconciliation(
      {
        AURA_DB: db,
        PAYOS_CLIENT_ID: 'cid',
        PAYOS_API_KEY: 'akey',
        PAYOS_CHECKSUM_KEY: 'ckey',
      },
      { tenantId: 'cafe-a', nowMs: Date.parse('2026-11-28T02:00:00.000Z') },
    );
    expect(cronRes.processed).toBe(0);

    // Canonical FINANCIAL_ROLES stays restricted to management/supervisory roles
    expect(FINANCIAL_ROLES).toEqual(['owner', 'admin', 'manager', 'supervisor']);
  });
});
