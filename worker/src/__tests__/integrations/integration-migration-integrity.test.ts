// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';

const directory = resolve(__dirname, '../../../db/migrations');
const sql = (down = false) => readFileSync(resolve(directory,
  `20261204_03_integration_tenant_keys${down ? '.down' : ''}.sql`), 'utf8');
const databases: DatabaseSync[] = [];
function fixture(strict = false) {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE erpnext_product_sync (product_id TEXT PRIMARY KEY, erpnext_product_id INTEGER NOT NULL,
      last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, erpnext_write_date TEXT, cached_stock INTEGER,
      cached_price REAL, erpnext_item_code TEXT, erpnext_modified TEXT, tenant_id TEXT NOT NULL DEFAULT 'default');
    CREATE TABLE ti_menu_cache (id TEXT PRIMARY KEY, name TEXT NOT NULL, sku TEXT, price REAL DEFAULT 0,
      active INTEGER DEFAULT 1, cached_at TEXT DEFAULT (datetime('now')), tenant_id TEXT NOT NULL DEFAULT 'default');
    CREATE TABLE erpnext_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT,
      local_type TEXT NOT NULL${strict ? " CHECK(local_type IN('order','customer','product'))" : ''}, local_id TEXT NOT NULL,
      erpnext_id ${strict ? 'INTEGER NOT NULL' : 'TEXT'}, erpnext_model TEXT${strict ? ' NOT NULL' : ''},
      sync_status TEXT DEFAULT 'synced', error_message TEXT, attempts INTEGER DEFAULT 0,
      last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT, aura_order_id TEXT, erpnext_invoice_id TEXT,
      tenant_id TEXT NOT NULL DEFAULT 'default', UNIQUE(local_type,local_id));
    CREATE TABLE erpnext_sync_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, mapping_id INTEGER,
      attempt INTEGER, status TEXT NOT NULL, error_message TEXT, latency_ms INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, method TEXT DEFAULT 'POST', endpoint TEXT,
      request_body TEXT, response_body TEXT, error TEXT, retry_count INTEGER DEFAULT 0,
      tenant_id TEXT NOT NULL DEFAULT 'default', FOREIGN KEY(mapping_id) REFERENCES erpnext_mappings(id));
    INSERT INTO erpnext_product_sync(product_id,erpnext_product_id,cached_price) VALUES ('p',20,45000);
    INSERT INTO ti_menu_cache(id,name,sku) VALUES ('p','Latte','LATTE');
    INSERT INTO erpnext_mappings(id,local_type,local_id,erpnext_id,erpnext_model) VALUES (10,'order','order',20,'Sales Invoice');
    INSERT INTO erpnext_sync_logs(id,mapping_id,status) VALUES (30,10,'synced');
    INSERT INTO erpnext_mappings(id,local_type,local_id,erpnext_id,erpnext_model) VALUES (999,'order','deleted',21,'Sales Invoice');
    DELETE FROM erpnext_mappings WHERE id=999;
    INSERT INTO erpnext_sync_logs(id,status) VALUES (2000,'deleted');
    DELETE FROM erpnext_sync_logs WHERE id=2000;`);
  return db;
}
function apply(db: DatabaseSync, down = false) {
  db.exec('BEGIN');
  try { db.exec(sql(down)); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
const tables = ['erpnext_product_sync', 'ti_menu_cache', 'erpnext_mappings', 'erpnext_sync_logs'];
const rows = (db: DatabaseSync) => tables.map(table => db.prepare(`SELECT rowid AS original_rowid,* FROM ${table} ORDER BY rowid`).all()
  .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
    value !== null && ['id', 'mapping_id', 'erpnext_id'].includes(key) ? String(value) : value]))));
afterEach(() => databases.splice(0).forEach(db => db.close()));

describe('integration full-file migration integrity', () => {
  it.each([false, true])('roundtrips linked data, legacy constraints and deleted allocator high-water marks (strict=%s)', strict => {
    const db = fixture(strict);
    const before = rows(db);
    apply(db);
    expect(rows(db)).toEqual(before);
    db.exec("INSERT INTO erpnext_sync_logs(id,status) VALUES (3000,'new'); DELETE FROM erpnext_sync_logs WHERE id=3000");
    apply(db, true);
    expect(rows(db)).toEqual(before);
    expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='erpnext_mappings'").get()).toEqual({ seq: 999 });
    expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='erpnext_sync_logs'").get()).toEqual({ seq: 3000 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name LIKE '_skip_%' OR name LIKE '_rb_%'").get()).toEqual({ n: 0 });
    if (strict) expect(() => db.exec("INSERT INTO erpnext_mappings(local_type,local_id,erpnext_id,erpnext_model) VALUES ('invoice','bad',22,'Invoice')")).toThrow(/CHECK/);
    apply(db);
    expect(rows(db)).toEqual(before);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare("INSERT INTO erpnext_sync_logs(status) VALUES ('new') RETURNING id").get()?.id).toBe(3001);
  });

  it('supports repeated omitted ids and tenant-local identities without allowing cross-tenant log references', () => {
    const db = fixture();
    apply(db);
    db.exec(`INSERT INTO erpnext_mappings(local_type,local_id,erpnext_id,erpnext_model) VALUES ('order','new1','INV1','Sales Invoice');
      INSERT INTO erpnext_mappings(local_type,local_id,erpnext_id,erpnext_model) VALUES ('order','new2','INV2','Sales Invoice');
      INSERT INTO erpnext_mappings(id,local_type,local_id,tenant_id) VALUES ('10','order','order','other');
      INSERT INTO erpnext_product_sync(product_id,erpnext_product_id,tenant_id) VALUES ('p',25,'other');
      INSERT INTO ti_menu_cache(id,name,tenant_id) VALUES ('p','Other Latte','other');`);
    const generated = db.prepare("SELECT id FROM erpnext_mappings WHERE local_id LIKE 'new%' ORDER BY local_id").all();
    expect(generated).toHaveLength(2);
    expect(generated[0]?.id).toMatch(/^[0-9a-f]{32}$/);
    expect(generated[0]?.id).not.toBe(generated[1]?.id);
    expect(() => db.exec("INSERT INTO erpnext_mappings(local_type,local_id) VALUES ('order','new1')")).toThrow(/UNIQUE/);
    expect(() => db.exec("INSERT INTO erpnext_sync_logs(mapping_id,status,tenant_id) VALUES ('10','synced','absent')")).toThrow(/FOREIGN KEY/);
    const before = rows(db);
    expect(() => apply(db, true)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
  });

  it.each([false, true])('rejects changed CHECK/default schema and retains data (down=%s)', down => {
    const db = fixture();
    if (down) apply(db);
    db.exec('ALTER TABLE ti_menu_cache ADD COLUMN new_flag INTEGER CHECK(new_flag>=0)');
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(() => db.exec("UPDATE ti_menu_cache SET new_flag=-1")).toThrow(/CHECK/);
  });

  it.each([false, true])('rejects changed defaults with unchanged column counts (down=%s)', down => {
    const db = fixture();
    if (down) apply(db);
    db.exec(`ALTER TABLE ti_menu_cache RENAME COLUMN price TO price_before;
      ALTER TABLE ti_menu_cache DROP COLUMN price_before;
      ALTER TABLE ti_menu_cache ADD COLUMN price REAL DEFAULT 100;`);
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
  });

  it.each([false, true])('rejects unknown cascading integration dependents (down=%s)', down => {
    const db = fixture();
    if (down) apply(db);
    db.exec(`CREATE TABLE sync_dependents(id TEXT PRIMARY KEY, sync_id INTEGER REFERENCES erpnext_sync_logs(id) ON DELETE CASCADE);
      INSERT INTO sync_dependents VALUES ('dependent',30);`);
    const before = rows(db);
    expect(() => apply(db, down)).toThrow(/CHECK/);
    expect(rows(db)).toEqual(before);
    expect(db.prepare('SELECT * FROM sync_dependents').all()).toEqual([{ id: 'dependent', sync_id: 30 }]);
  });

  it('rejects incompatible UNIQUE behavior hiding behind an allowed index name', () => {
    const db = fixture();
    db.exec('CREATE UNIQUE INDEX idx_odoo_mappings_status ON erpnext_mappings(sync_status)');
    expect(() => apply(db)).toThrow(/CHECK/);
    expect(() => db.exec("INSERT INTO erpnext_mappings(local_type,local_id) VALUES ('order','other')")).toThrow(/UNIQUE/);
  });

  it('rejects strict rollback when a new numeric-id row violates original entity constraints', () => {
    const db = fixture(true);
    apply(db);
    db.exec("INSERT INTO erpnext_mappings(id,local_type,local_id) VALUES ('500','invoice','new')");
    const before = rows(db);
    expect(() => apply(db, true)).toThrow(/constraint/i);
    expect(rows(db)).toEqual(before);
  });
});
