// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../../..');
const script = join(root, 'worker/scripts/prepare-migration-resume.mjs');
const migration = join(root, 'worker/db/migrations/20261204_01_runtime_schema_prerequisites.sql');
const databases: DatabaseSync[] = [];
const directories: string[] = [];
afterEach(() => {
  databases.splice(0).forEach(db => db.close());
  directories.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});
function fixture() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(`CREATE TABLE reservations(id TEXT PRIMARY KEY);
    CREATE TABLE reviews(id TEXT PRIMARY KEY);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY, actor_id TEXT, user_id TEXT, resource_type TEXT,
      entity_type TEXT, resource_id TEXT, entity_id TEXT, details TEXT, metadata TEXT);
    CREATE TABLE saas_audit_logs(id TEXT PRIMARY KEY);
    CREATE TABLE subscriptions(id TEXT PRIMARY KEY, next_billing_date TEXT, current_period_end TEXT, updated_at TEXT);`);
  return db;
}
function prepare(db: DatabaseSync) {
  const temp = mkdtempSync(join(tmpdir(), 'runtime-resume-'));
  directories.push(temp);
  const query = spawnSync(process.execPath, [script, '--query', migration], { encoding: 'utf8' });
  expect(query.status, query.stderr).toBe(0);
  const snapshot = join(temp, 'schema.json');
  const destination = join(temp, 'residual.sql');
  writeFileSync(snapshot, JSON.stringify([{ success: true, results: db.prepare(query.stdout).all() }]));
  const result = spawnSync(process.execPath, [script, '--prepare', migration, snapshot, destination], { encoding: 'utf8' });
  return { result, destination };
}

describe('pinned runtime prerequisite resume (local SQLite only)', () => {
  it('emits complete trigger bodies, skips compatible DDL and reaches verified no-op', () => {
    const db = fixture();
    db.exec('ALTER TABLE reservations ADD COLUMN customer_id TEXT');
    const prepared = prepare(db);
    expect(prepared.result.status, prepared.result.stderr).toBe(0);
    const residual = readFileSync(prepared.destination, 'utf8');
    expect(residual).not.toContain('ALTER TABLE reservations ADD COLUMN');
    expect(residual).toContain("UPDATE subscriptions SET next_billing_date = NEW.current_period_end WHERE id = NEW.id;\nEND;");
    db.exec(residual);
    const again = prepare(db);
    expect(again.result.status, again.result.stderr).toBe(0);
    expect(readFileSync(again.destination, 'utf8')).toBe('');
  });

  it('rejects a same-name weakened immutable trigger before producing output', () => {
    const db = fixture();
    db.exec('CREATE TRIGGER trg_audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT 1; END');
    const prepared = prepare(db);
    expect(prepared.result.status).toBe(1);
    expect(prepared.result.stderr).toContain('Schema drift: trigger trg_audit_logs_no_update');
  });

  it('rejects wrong target for legacy sync trigger rather than deleting it', () => {
    const db = fixture();
    db.exec('CREATE TRIGGER trg_audit_logs_sync AFTER INSERT ON saas_audit_logs BEGIN SELECT 1; END');
    const prepared = prepare(db);
    expect(prepared.result.status).toBe(1);
    expect(prepared.result.stderr).toContain('Schema drift: trigger trg_audit_logs_sync');
  });

  it('includes only the verified old sync-trigger removal, not partial trigger statements', () => {
    const db = fixture();
    db.exec(`CREATE TRIGGER trg_audit_logs_sync AFTER INSERT ON audit_logs BEGIN
      UPDATE audit_logs SET actor_id = COALESCE(actor_id, user_id, 'system'), user_id = COALESCE(user_id, actor_id),
      resource_type = COALESCE(resource_type, entity_type, 'system'), entity_type = COALESCE(entity_type, resource_type),
      resource_id = COALESCE(resource_id, entity_id), entity_id = COALESCE(entity_id, resource_id),
      details = COALESCE(details, metadata, '{}'), metadata = COALESCE(metadata, details, '{}') WHERE rowid = NEW.rowid; END;`);
    const prepared = prepare(db);
    expect(prepared.result.status, prepared.result.stderr).toBe(0);
    expect(readFileSync(prepared.destination, 'utf8')).toContain('DROP TRIGGER IF EXISTS trg_audit_logs_sync;');
    db.exec(readFileSync(prepared.destination, 'utf8'));
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='trg_audit_logs_sync'").get()).toBeUndefined();
  });
});
