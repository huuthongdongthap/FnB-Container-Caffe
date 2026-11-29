import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import type { Env } from '../../types/env';
import { mockStaffToken, TEST_JWT_SECRET } from '../test-utils';

export const REPO_ROOT = path.resolve(__dirname, '../../../..');
export const WORKER_SCHEMA_PATH = path.join(REPO_ROOT, 'worker/schema.sql');
export const DB_SCHEMA_PATH = path.join(REPO_ROOT, 'db/schema.sql');
export const INVENTORY_MIGRATION_PATH = path.join(
  REPO_ROOT,
  'worker/db/migrations/20261128_02_inventory_guards_indexes_and_bom_cost_fix.sql'
);
export const INVENTORY_DOWN_MIGRATION_PATH = path.join(
  REPO_ROOT,
  'worker/db/migrations/20261128_02_inventory_guards_indexes_and_bom_cost_fix.down.sql'
);

export function createMemoryKV(initial: Record<string, string> = {}): KVNamespace & { store: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    get: async (key: string, type?: string) => {
      const val = store.get(key) ?? null;
      if (val === null) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    put: async (key: string, value: string) => {
      store.set(key, String(value));
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    getWithMetadata: async (key: string) => ({ value: store.get(key) ?? null, metadata: null, cacheStatus: null }),
  } as unknown as KVNamespace & { store: Map<string, string> };
}

export function wrapSqliteAsD1(sqlite: DatabaseSync): D1Database {
  const prepare = (sql: string) => {
    const createBound = (params: unknown[]) => ({
      sql,
      params,
      bind: (...nextParams: unknown[]) => createBound(nextParams),
      first: async <T = Record<string, unknown>>() => {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...(params as SQLInputValue[]));
        return (row ?? null) as T | null;
      },
      all: async <T = Record<string, unknown>>() => {
        const stmt = sqlite.prepare(sql);
        const results = stmt.all(...(params as SQLInputValue[]));
        return { success: true, results: results as T[], meta: { changes: 0, last_row_id: 0 } };
      },
      run: async () => {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...(params as SQLInputValue[]));
        return {
          success: true,
          results: [],
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
      raw: async () => [],
    });
    return createBound([]);
  };

  let batchQueue: Promise<unknown> = Promise.resolve();
  let savepointSeq = 0;

  return {
    prepare,
    batch: (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const runBatch = async () => {
        const sp = `inv_d1_batch_${++savepointSeq}`;
        sqlite.exec(`SAVEPOINT ${sp}`);
        try {
          const out: unknown[] = [];
          for (const s of stmts) {
            out.push(await s.run());
          }
          sqlite.exec(`RELEASE SAVEPOINT ${sp}`);
          return out;
        } catch (err) {
          sqlite.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          sqlite.exec(`RELEASE SAVEPOINT ${sp}`);
          throw err;
        }
      };
      const next = batchQueue.then(runBatch, runBatch);
      batchQueue = next.catch(() => {});
      return next;
    },
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

export function createWorkerSchemaSqlite(options?: { foreignKeys?: boolean }): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(WORKER_SCHEMA_PATH, 'utf8');
  sqlite.exec(schemaSql);
  if (options?.foreignKeys !== false) {
    sqlite.exec('PRAGMA foreign_keys = ON');
  }
  return sqlite;
}

const STAFF_ROLE_ALIASES: Record<string, string> = {
  warehouse: 'staff',
  barista: 'barista',
  chef: 'chef',
  kitchen: 'kitchen',
};

function normalizeHarnessRole(role: string): string {
  const normalized = String(role).trim().toLowerCase();
  return STAFF_ROLE_ALIASES[normalized] || normalized;
}

export function seedStaffUser(
  sqlite: DatabaseSync,
  user: { id: string; email: string; name: string; role: string; tenantId?: string }
): void {
  const now = new Date().toISOString();
  const role = normalizeHarnessRole(user.role);
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO users (id, email, name, password_hash, role, tenant_id, is_active, auth_version, created_at, updated_at)
       VALUES (?, ?, ?, 'test_hash', ?, ?, 1, 1, ?, ?)`
    )
    .run(user.id, user.email, user.name, role, user.tenantId ?? 'default', now, now);
}

export async function mintStaffAuthHeader(
  sqlite: DatabaseSync,
  user: { id: string; email: string; name?: string; role: string; tenantId?: string }
): Promise<string> {
  const tenantId = user.tenantId ?? 'default';
  const normalizedRole = normalizeHarnessRole(user.role);
  seedStaffUser(sqlite, {
    id: user.id,
    email: user.email,
    name: user.name ?? user.id,
    role: normalizedRole,
    tenantId,
  });
  const token = await mockStaffToken(
    {
      id: user.id,
      sub: user.id,
      email: user.email,
      name: user.name ?? user.id,
      role: normalizedRole,
      tenantId,
      authVersion: 1,
    },
    TEST_JWT_SECRET
  );
  return `Bearer ${token}`;
}

export function createSqliteEnv(
  sqlite: DatabaseSync,
  overrides: Partial<Env> = {}
): { env: Env; kv: KVNamespace & { store: Map<string, string> } } {
  const kv = createMemoryKV();
  const db = wrapSqliteAsD1(sqlite);
  const env = {
    AURA_DB: db,
    AUTH_KV: kv,
    CACHE_KV: kv,
    JWT_SECRET: TEST_JWT_SECRET,
    ENVIRONMENT: 'test',
    PILOT_TENANT_ID: 'default',
    ...overrides,
  } as unknown as Env;
  return { env, kv };
}
