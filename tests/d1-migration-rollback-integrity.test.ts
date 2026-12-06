// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORKER_SCHEMA = readFileSync(join(REPO_ROOT, 'worker/schema.sql'), 'utf8');
const MIGRATIONS_DIR = join(REPO_ROOT, 'worker/db/migrations');

const openDbs: Set<DatabaseSync> = new Set();
function openBootstrapDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  openDbs.add(db);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(WORKER_SCHEMA);
  return db;
}

function closeDb(db: DatabaseSync): void {
  if (openDbs.delete(db)) {
    db.close();
  }
}

afterEach(() => {
  for (const db of Array.from(openDbs)) closeDb(db);
});

function collectProdTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist') continue;
      collectProdTsFiles(full, acc);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

describe('D1 migration rollback runtime integrity and audit immutability', () => {
  it('executes every .down.sql in worker/db/migrations cleanly under PRAGMA foreign_keys = ON', () => {
    const downFiles = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.down.sql'))
      .sort();

    expect(downFiles.length).toBeGreaterThanOrEqual(75);

    // Replaying the 113KB bootstrap schema per file dominates runtime. Run every
    // down file against one bootstrap, wrapping each in a transaction that is
    // always rolled back so the next file sees the identical pristine schema.
    let db = openBootstrapDb();
    const failures: string[] = [];
    for (const file of downFiles) {
      db.exec('BEGIN');
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      try {
        db.exec(sql);
        const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
        if (fkViolations.length > 0) {
          failures.push(`${file}: PRAGMA foreign_key_check returned ${fkViolations.length} violations`);
        }
      } catch (err) {
        failures.push(`${file}: ${(err as Error).message}`);
      } finally {
        try {
          db.exec('ROLLBACK');
        } catch {
          closeDb(db);
          db = openBootstrapDb();
        }
      }
    }
    closeDb(db);

    expect(failures).toEqual([]);
  }, 30000);

  it('preserves FK-referenced multi-tenant duplicate keys during 20261125_01 rollback under PRAGMA foreign_keys = ON', () => {
    const db = openBootstrapDb();

    // Seed duplicate subscription_plans.slug across two tenants, both referenced by subscriptions + invoices
    db.exec(`
      INSERT INTO subscription_plans (id, name, slug, monthly_price_vnd, tenant_id)
      VALUES
        ('plan_t1', 'Starter T1', 'dup-starter', 100000, 'tenant_a'),
        ('plan_t2', 'Starter T2', 'dup-starter', 100000, 'tenant_b');
      INSERT INTO subscriptions (id, plan_id, customer_name, customer_email, customer_phone, current_period_start, current_period_end, next_billing_date, amount_vnd, tenant_id)
      VALUES
        ('sub_t1', 'plan_t1', 'Alice', 'a@example.com', '0900000001', '2026-11-01', '2026-12-01', '2026-12-01', 100000, 'tenant_a'),
        ('sub_t2', 'plan_t2', 'Bob', 'b@example.com', '0900000002', '2026-11-01', '2026-12-01', '2026-12-01', 100000, 'tenant_b');
      INSERT INTO subscription_invoices (id, subscription_id, amount_vnd, status, period_start, period_end, tenant_id)
      VALUES
        ('inv_t1', 'sub_t1', 100000, 'paid', '2026-11-01', '2026-12-01', 'tenant_a'),
        ('inv_t2', 'sub_t2', 100000, 'paid', '2026-11-01', '2026-12-01', 'tenant_b');

      INSERT INTO suppliers (id, name, tenant_id)
      VALUES
        ('sup_t1', 'Supplier A', 'tenant_a'),
        ('sup_t2', 'Supplier B', 'tenant_b');

      INSERT INTO ingredients (id, name, sku, category, unit, tenant_id)
      VALUES
        ('ing_t1', 'Beans A', 'SKU-BEANS', 'coffee', 'g', 'tenant_a'),
        ('ing_t2', 'Beans B', 'SKU-BEANS', 'coffee', 'g', 'tenant_b');
      INSERT INTO stock_movements (id, ingredient_id, type, quantity, tenant_id)
      VALUES
        ('sm_t1', 'ing_t1', 'purchase', 100, 'tenant_a'),
        ('sm_t2', 'ing_t2', 'purchase', 200, 'tenant_b');
      INSERT INTO waste_log (id, ingredient_id, quantity, unit, reason, tenant_id)
      VALUES
        ('wl_t1', 'ing_t1', 5, 'g', 'spillage', 'tenant_a'),
        ('wl_t2', 'ing_t2', 8, 'g', 'spillage', 'tenant_b');

      INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, status, total_amount, tenant_id)
      VALUES
        ('po_t1', 'PO-DUP-001', 'sup_t1', '2026-11-01', 'ordered', 500000, 'tenant_a'),
        ('po_t2', 'PO-DUP-001', 'sup_t2', '2026-11-01', 'ordered', 600000, 'tenant_b');
      INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price, tenant_id)
      VALUES
        ('poi_t1', 'po_t1', 'ing_t1', 10, 50000, 500000, 'tenant_a'),
        ('poi_t2', 'po_t2', 'ing_t2', 12, 50000, 600000, 'tenant_b');

      INSERT INTO inventory_items (id, sku, name, category, unit, current_stock, tenant_id)
      VALUES
        ('inv_item_t1', 'INV-DUP-01', 'Milk A', 'dairy', 'ml', 500, 'tenant_a'),
        ('inv_item_t2', 'INV-DUP-01', 'Milk B', 'dairy', 'ml', 700, 'tenant_b');
      INSERT INTO inventory_transactions (id, item_id, type, quantity, previous_stock, new_stock, tenant_id)
      VALUES
        ('itx_t1', 'inv_item_t1', 'in', 500, 0, 500, 'tenant_a'),
        ('itx_t2', 'inv_item_t2', 'in', 700, 0, 700, 'tenant_b');
    `);

    const downSql = readFileSync(
      join(MIGRATIONS_DIR, '20261125_01_unified_kds_shifts_inventory_saas_schema.down.sql'),
      'utf8'
    );
    expect(() => db.exec(downSql)).not.toThrow();
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    expect((db.prepare('SELECT COUNT(*) AS c FROM subscription_plans WHERE id IN (\'plan_t1\', \'plan_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM subscriptions WHERE id IN (\'sub_t1\', \'sub_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM subscription_invoices WHERE id IN (\'inv_t1\', \'inv_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM ingredients WHERE id IN (\'ing_t1\', \'ing_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM stock_movements WHERE id IN (\'sm_t1\', \'sm_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM waste_log WHERE id IN (\'wl_t1\', \'wl_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM purchase_orders WHERE id IN (\'po_t1\', \'po_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM purchase_order_items WHERE id IN (\'poi_t1\', \'poi_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM inventory_items WHERE id IN (\'inv_item_t1\', \'inv_item_t2\')').get() as { c: number }).c).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS c FROM inventory_transactions WHERE id IN (\'itx_t1\', \'itx_t2\')').get() as { c: number }).c).toBe(2);
  });

  it('has zero production UPDATE or DELETE statements targeting immutable audit_logs tables', () => {
    const prodFiles = [
      ...collectProdTsFiles(join(REPO_ROOT, 'worker/src')),
      ...collectProdTsFiles(join(REPO_ROOT, 'packages')),
    ];
    const violations: string[] = [];
    const forbidden = /\b(?:UPDATE|DELETE\s+FROM)\s+(?:saas_)?audit_logs\b/i;

    for (const file of prodFiles) {
      const text = readFileSync(file, 'utf8');
      if (forbidden.test(text)) {
        violations.push(file.slice(REPO_ROOT.length + 1));
      }
    }

    expect(violations).toEqual([]);
  });
});
