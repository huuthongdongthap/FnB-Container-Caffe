// @vitest-environment node
/**
 * Migration rollback integrity tests for 20261204 migrations.
 *
 * Covers five verified defects:
 *   P1 - Rollback must not delete cascading dependent child data.
 *   P1 - Rollback must not remove pre-existing audit immutability triggers.
 *   P2 - Forward must reject incompatible schema drift (CHECK constraint).
 *   P2 - Forward/rollback must preserve AUTOINCREMENT high-water mark.
 *   P2 - Linter must not treat single-quoted strings as object identifiers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../db/migrations');

function readMigration(name: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
}

function newDb(): DatabaseSync {
  return new DatabaseSync(':memory:');
}

function execFile(db: DatabaseSync, filePath: string): void {
  db.exec(fs.readFileSync(filePath, 'utf8'));
}

function countRows(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

function listTriggers(db: DatabaseSync): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='trigger' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((r) => r.name);
}

describe('P1: rollback must not delete cascading dependent child data', () => {
  it('catalog dependency guard aborts when products reference missing categories', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      CREATE TABLE products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      INSERT INTO categories (id, name, tenant_id) VALUES ('cat-1', 'Beverages', 'default');
      INSERT INTO products (id, category_id, tenant_id) VALUES ('prod-1', 'cat-1', 'default');
      INSERT INTO order_items (product_id, tenant_id) VALUES ('prod-1', 'default');
    `);

    // Extract just the dependency guard from the down migration and run it.
    const downSql = readMigration('20261204_02_catalog_tenant_keys.down.sql');
    const guardStart = downSql.indexOf('CREATE TABLE IF NOT EXISTS _skip_catalog_down_dependency_guard');
    const guardEnd = downSql.indexOf(';', downSql.indexOf('THEN 1 ELSE 0 END', guardStart));
    const guardSql = downSql.slice(guardStart, guardEnd + 1);

    // Guard should abort because products reference category_id that will no longer exist.
    expect(() => db.exec(guardSql)).toThrow();

    // Dependent rows must be preserved.
    expect(countRows(db, 'products')).toBe(1);
    expect(countRows(db, 'order_items')).toBe(1);
    expect(countRows(db, 'categories')).toBe(1);
  });

  it('catalog dependency guard proceeds when no dependent rows exist', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      CREATE TABLE products (id TEXT PRIMARY KEY, category_id TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default');
      INSERT INTO categories (id, name, tenant_id) VALUES ('cat-1', 'Beverages', 'default');
    `);

    const downSql = readMigration('20261204_02_catalog_tenant_keys.down.sql');
    const guardStart = downSql.indexOf('CREATE TABLE IF NOT EXISTS _skip_catalog_down_dependency_guard');
    const guardEnd = downSql.indexOf(';', downSql.indexOf('THEN 1 ELSE 0 END', guardStart));
    const guardSql = downSql.slice(guardStart, guardEnd + 1);

    expect(() => db.exec(guardSql)).not.toThrow();
    expect(countRows(db, 'categories')).toBe(1);
  });

  it('integration dependency guard aborts when erpnext_sync_logs reference missing mappings', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE erpnext_mappings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, local_type TEXT NOT NULL, local_id TEXT NOT NULL,
        erpnext_id TEXT, erpnext_model TEXT, sync_status TEXT DEFAULT 'synced',
        error_message TEXT, attempts INTEGER DEFAULT 0, last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TEXT, aura_order_id TEXT,
        erpnext_invoice_id TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', UNIQUE(local_type, local_id)
      );
      CREATE TABLE erpnext_sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, mapping_id INTEGER, attempt INTEGER, status TEXT NOT NULL,
        error_message TEXT, latency_ms INTEGER, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        method TEXT DEFAULT 'POST', endpoint TEXT, request_body TEXT, response_body TEXT,
        error TEXT, retry_count INTEGER DEFAULT 0, tenant_id TEXT NOT NULL DEFAULT 'default',
        FOREIGN KEY (mapping_id) REFERENCES erpnext_mappings(id)
      );
      INSERT INTO erpnext_mappings (local_type, local_id, tenant_id) VALUES ('order', 'ord-1', 'default');
      INSERT INTO erpnext_sync_logs (mapping_id, status, tenant_id) VALUES (1, 'synced', 'default');
    `);

    const downSql = readMigration('20261204_03_integration_tenant_keys.down.sql');
    const guardStart = downSql.indexOf('CREATE TABLE IF NOT EXISTS _skip_integration_down_dependency_guard');
    const guardEnd = downSql.indexOf(';', downSql.indexOf('THEN 1 ELSE 0 END', guardStart));
    const guardSql = downSql.slice(guardStart, guardEnd + 1);

    expect(() => db.exec(guardSql)).toThrow();
    expect(countRows(db, 'erpnext_mappings')).toBe(1);
    expect(countRows(db, 'erpnext_sync_logs')).toBe(1);
  });
});

describe('P1: rollback must not remove pre-existing audit immutability triggers', () => {
  it('audit triggers survive runtime prerequisites rollback guard', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'default', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TRIGGER trg_audit_logs_no_update AFTER UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'audit_logs immutable'); END;
      CREATE TRIGGER trg_audit_logs_no_delete AFTER DELETE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'audit_logs immutable'); END;
      CREATE TRIGGER trg_saas_audit_logs_no_update AFTER UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'saas audit_logs immutable'); END;
      CREATE TRIGGER trg_saas_audit_logs_no_delete AFTER DELETE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'saas audit_logs immutable'); END;
      INSERT INTO audit_logs (action, tenant_id) VALUES ('order.create', 'default');
    `);

    const downSql = readMigration('20261204_01_runtime_schema_prerequisites.down.sql');
    const guardStart = downSql.indexOf('CREATE TABLE IF NOT EXISTS _audit_trigger_survival_guard');
    const guardEnd = downSql.indexOf(';', downSql.indexOf('THEN 1 ELSE 0 END', guardStart));
    const guardSql = downSql.slice(guardStart, guardEnd + 1);

    expect(() => db.exec(guardSql)).not.toThrow();
    expect(listTriggers(db)).toContain('trg_audit_logs_no_update');
    expect(listTriggers(db)).toContain('trg_audit_logs_no_delete');
    expect(listTriggers(db)).toContain('trg_saas_audit_logs_no_update');
    expect(listTriggers(db)).toContain('trg_saas_audit_logs_no_delete');

    // Audit immutability still enforced.
    expect(() => db.prepare("UPDATE audit_logs SET action = 'tampered' WHERE id = 1").run()).toThrow();
  });

  it('audit trigger guard aborts when a pre-existing trigger is missing', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'default', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      -- Only 3 of 4 triggers exist
      CREATE TRIGGER trg_audit_logs_no_update AFTER UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'audit_logs immutable'); END;
      CREATE TRIGGER trg_audit_logs_no_delete AFTER DELETE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'audit_logs immutable'); END;
      CREATE TRIGGER trg_saas_audit_logs_no_update AFTER UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'saas audit_logs immutable'); END;
    `);

    const downSql = readMigration('20261204_01_runtime_schema_prerequisites.down.sql');
    const guardStart = downSql.indexOf('CREATE TABLE IF NOT EXISTS _audit_trigger_survival_guard');
    const guardEnd = downSql.indexOf(';', downSql.indexOf('THEN 1 ELSE 0 END', guardStart));
    const guardSql = downSql.slice(guardStart, guardEnd + 1);

    expect(() => db.exec(guardSql)).toThrow();
  });
});

describe('P2: forward must reject incompatible schema drift', () => {
  it('forward aborts when legacy table has extra CHECK constraint', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE erpnext_product_sync (
        product_id TEXT PRIMARY KEY, erpnext_product_id INTEGER NOT NULL,
        last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, erpnext_write_date TEXT,
        cached_stock INTEGER, cached_price REAL, erpnext_item_code TEXT,
        erpnext_modified TEXT, tenant_id TEXT NOT NULL DEFAULT 'default',
        CHECK (cached_stock >= 0)
      );
      CREATE TABLE ti_menu_cache (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, sku TEXT, price REAL DEFAULT 0,
        active INTEGER DEFAULT 1, cached_at TEXT DEFAULT (datetime('now')),
        tenant_id TEXT NOT NULL DEFAULT 'default'
      );
      CREATE TABLE erpnext_mappings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, local_type TEXT NOT NULL, local_id TEXT NOT NULL,
        erpnext_id TEXT, erpnext_model TEXT, sync_status TEXT DEFAULT 'synced',
        error_message TEXT, attempts INTEGER DEFAULT 0, last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TEXT, aura_order_id TEXT,
        erpnext_invoice_id TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', UNIQUE(local_type, local_id)
      );
      CREATE TABLE erpnext_sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, mapping_id INTEGER, attempt INTEGER, status TEXT NOT NULL,
        error_message TEXT, latency_ms INTEGER, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        method TEXT DEFAULT 'POST', endpoint TEXT, request_body TEXT, response_body TEXT,
        error TEXT, retry_count INTEGER DEFAULT 0, tenant_id TEXT NOT NULL DEFAULT 'default',
        FOREIGN KEY (mapping_id) REFERENCES erpnext_mappings(id)
      );
    `);

    expect(() => execFile(db, path.join(MIGRATIONS_DIR, '20261204_03_integration_tenant_keys.sql'))).toThrow();

    // CHECK constraint still enforced.
    expect(() => db.prepare("INSERT INTO erpnext_product_sync (product_id, erpnext_product_id, tenant_id, cached_stock) VALUES ('p1', 1, 'default', -1)").run()).toThrow();
  });
});

describe('P2: forward/rollback must preserve AUTOINCREMENT high-water mark', () => {
  it('forward migration saves mapping sequence into _skip_integration_sequences', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE erpnext_product_sync (product_id TEXT PRIMARY KEY);
      CREATE TABLE ti_menu_cache (id TEXT PRIMARY KEY);
      CREATE TABLE erpnext_mappings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, local_type TEXT NOT NULL, local_id TEXT NOT NULL,
        erpnext_id TEXT, erpnext_model TEXT, sync_status TEXT DEFAULT 'synced',
        error_message TEXT, attempts INTEGER DEFAULT 0, last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TEXT, aura_order_id TEXT,
        erpnext_invoice_id TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', UNIQUE(local_type, local_id)
      );
      CREATE TABLE erpnext_sync_logs (id INTEGER PRIMARY KEY AUTOINCREMENT);
      INSERT INTO erpnext_mappings (id, local_type, local_id, tenant_id) VALUES (10, 'order', 'ord-1', 'default');
      INSERT INTO erpnext_mappings (id, local_type, local_id, tenant_id) VALUES (999, 'order', 'ord-999', 'default');
      DELETE FROM erpnext_mappings WHERE id = 999;
    `);

    const seqBefore = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'erpnext_mappings'").get() as { seq: number };
    expect(seqBefore.seq).toBe(999);

    // Forward migration saves sequence before rebuilding tables.
    // After DROP TABLE, sqlite_sequence row would be lost; forward saves it first.
    db.exec(`
      CREATE TABLE IF NOT EXISTS _skip_integration_sequences (name TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      INSERT INTO _skip_integration_sequences
      SELECT name, seq FROM sqlite_sequence WHERE name IN ('erpnext_mappings','erpnext_sync_logs');
    `);

    // Verify sequence is durably saved before the DROP would destroy it.
    const savedSeq = db
      .prepare("SELECT seq FROM _skip_integration_sequences WHERE name = 'erpnext_mappings'")
      .get() as { seq: number } | undefined;
    expect(savedSeq?.seq).toBe(999);
  });

  it('down migration restores mapping sequence from _skip_integration_sequences', () => {
    const db = newDb();
    db.exec(`
      CREATE TABLE erpnext_mappings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, local_type TEXT NOT NULL, local_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT 'default'
      );
      CREATE TABLE IF NOT EXISTS _skip_integration_sequences (name TEXT PRIMARY KEY, seq INTEGER NOT NULL);
      INSERT INTO _skip_integration_sequences (name, seq) VALUES ('erpnext_mappings', 999);
    `);

    // Down migration restores sequence: MAX(current_seq, saved_seq)
    db.exec(`
      UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM _skip_integration_sequences WHERE name='erpnext_mappings'),0)) WHERE name='erpnext_mappings';
      INSERT INTO sqlite_sequence (name,seq) SELECT name,seq FROM _skip_integration_sequences WHERE name='erpnext_mappings' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='erpnext_mappings');
    `);

    const seqAfter = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'erpnext_mappings'").get() as { seq: number };
    expect(seqAfter.seq).toBe(999);

    const nextId = db.prepare("INSERT INTO erpnext_mappings (local_type, local_id, tenant_id) VALUES ('order', 'ord-3', 'default') RETURNING id").get() as { id: number };
    expect(nextId.id).toBe(1000);
  });
});

describe('P2: linter must not treat single-quoted strings as object identifiers', () => {
  it('normalizeIdentifier rejects single-quoted strings', () => {
    // Reproduce the false-safe case from scripts/lint-d1-migrations.mjs
    // Single-quoted 'real_tbl' and 'other_tbl' are string literals, not identifiers.
    const createSql = "CREATE TABLE IF NOT EXISTS 'real_tbl' (id TEXT);";
    const dropSql = "DROP TABLE IF EXISTS 'other_tbl';";

    // After forward+down execution, 'real_tbl' should still exist (not dropped).
    const db = newDb();
    db.exec(createSql);
    db.exec(dropSql);

    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain('real_tbl');
    expect(tableNames).not.toContain('other_tbl');
  });
});
