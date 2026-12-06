// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';

const directory = resolve(__dirname, '../../../db/migrations');
const sql = (down = false) => readFileSync(resolve(directory,
  `20261204_01_runtime_schema_prerequisites${down ? '.down' : ''}.sql`), 'utf8');
const databases: DatabaseSync[] = [];
function fixture() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE reservations(id TEXT PRIMARY KEY);
    CREATE TABLE reviews(id TEXT PRIMARY KEY);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY, action TEXT);
    CREATE TABLE saas_audit_logs(id TEXT PRIMARY KEY, action TEXT);
    CREATE TABLE subscriptions(id TEXT PRIMARY KEY, current_period_end TEXT, next_billing_date TEXT, updated_at TEXT);
    CREATE INDEX idx_subscriptions_next_billing ON subscriptions(next_billing_date);
    CREATE TRIGGER update_subscriptions_timestamp AFTER UPDATE ON subscriptions FOR EACH ROW BEGIN
      UPDATE subscriptions SET updated_at = datetime('now') WHERE id = NEW.id; END;
    CREATE TRIGGER set_next_billing_on_insert AFTER INSERT ON subscriptions FOR EACH ROW BEGIN
      UPDATE subscriptions SET next_billing_date = NEW.current_period_end WHERE id = NEW.id; END;
    CREATE TRIGGER trg_audit_logs_sync AFTER INSERT ON audit_logs BEGIN
      UPDATE audit_logs SET action=NEW.action WHERE id=NEW.id; END;
    CREATE TABLE stock_movements(id TEXT PRIMARY KEY, tenant_id TEXT, reference_type TEXT, reference_id TEXT,
      ingredient_id TEXT, type TEXT, unit_cost REAL DEFAULT 0, receipt_key TEXT);
    CREATE TABLE inventory_mutation_guards(stock_ok INTEGER NOT NULL DEFAULT 1 CHECK(stock_ok=1),
      po_state_ok INTEGER NOT NULL DEFAULT 1 CHECK(po_state_ok=1));
    CREATE UNIQUE INDEX idx_stock_movements_order_dedup ON stock_movements(tenant_id,reference_type,reference_id,ingredient_id,type)
      WHERE reference_type='order' AND reference_id IS NOT NULL;
    CREATE UNIQUE INDEX idx_stock_movements_receipt_key_uniq ON stock_movements(tenant_id,receipt_key)
      WHERE receipt_key IS NOT NULL AND receipt_key!='';
    CREATE TABLE ingredients(tenant_id TEXT,sku TEXT);
    CREATE TABLE inventory_items(tenant_id TEXT,sku TEXT);
    CREATE TABLE purchase_orders(tenant_id TEXT,po_number TEXT);
    CREATE UNIQUE INDEX idx_ingredients_tenant_sku ON ingredients(tenant_id,sku);
    CREATE UNIQUE INDEX idx_inventory_items_tenant_sku ON inventory_items(tenant_id,sku);
    CREATE UNIQUE INDEX idx_po_tenant_number ON purchase_orders(tenant_id,po_number);
    INSERT INTO stock_movements VALUES ('stock','default','order','order','coffee','consumption',5000,'receipt');
    INSERT INTO reservations VALUES ('reservation'); INSERT INTO reviews VALUES ('review');
    INSERT INTO audit_logs VALUES ('audit','created'); INSERT INTO saas_audit_logs VALUES ('saas','created');`);
  return db;
}
function apply(db: DatabaseSync, down = false) {
  db.exec('BEGIN');
  try { db.exec(sql(down)); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
const inventorySchema = (db: DatabaseSync) => db.prepare(`SELECT name,sql FROM sqlite_schema
  WHERE tbl_name IN ('stock_movements','inventory_mutation_guards','ingredients','inventory_items','purchase_orders','subscriptions') ORDER BY name`).all();
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('runtime full-file migration integrity', () => {
  it('roundtrips without stealing inventory ownership, losing retained rows or weakening audit/subscription behavior', () => {
    const db = fixture();
    const inventory = inventorySchema(db);
    const stock = db.prepare('SELECT * FROM stock_movements').all();
    apply(db);
    db.exec(`INSERT INTO waitlist(id,customer_name,customer_phone) VALUES ('wait','Guest','123');
      INSERT INTO customer_favorites(customer_id,product_id) VALUES ('customer','product');
      INSERT INTO review_helpful_votes(review_id,voter_key) VALUES ('review','voter');`);
    apply(db, true);
    expect(inventorySchema(db)).toEqual(inventory);
    expect(db.prepare('SELECT * FROM stock_movements').all()).toEqual(stock);
    for (const table of ['waitlist', 'customer_favorites', 'review_helpful_votes']) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 1 });
    }
    for (const table of ['audit_logs', 'saas_audit_logs']) {
      expect(() => db.exec(`UPDATE ${table} SET action='tampered'`)).toThrow(/append-only/);
      expect(() => db.exec(`DELETE FROM ${table}`)).toThrow(/append-only/);
      db.exec(`INSERT INTO ${table} VALUES ('new','created')`);
    }
    db.exec("INSERT INTO subscriptions(id,current_period_end) VALUES ('subscription','2027-01-01')");
    expect(db.prepare("SELECT next_billing_date FROM subscriptions WHERE id='subscription'").get()?.next_billing_date).toBe('2027-01-01');
    apply(db);
    expect(inventorySchema(db)).toEqual(inventory);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it.each([
    "DROP TRIGGER trg_saas_audit_logs_no_update",
    "DROP TRIGGER trg_audit_logs_no_update; CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT 1; END",
    "DROP TRIGGER set_next_billing_on_insert; CREATE TRIGGER set_next_billing_on_insert AFTER INSERT ON audit_logs BEGIN SELECT 1; END",
    "UPDATE reservations SET customer_id='customer'",
    'UPDATE reviews SET helpful_count=2',
  ])('fails closed on trigger drift or populated removed columns: %s', drift => {
    const db = fixture();
    apply(db);
    db.exec(drift);
    const before = inventorySchema(db);
    expect(() => apply(db, true)).toThrow(/CHECK/);
    expect(inventorySchema(db)).toEqual(before);
    expect(db.prepare("SELECT name FROM pragma_table_info('reviews') WHERE name='helpful_count'").get()).toBeDefined();
  });
});
