// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { franchiseRouter } from '../routes/franchise-locations';
import { mediaRouter } from '../routes/media';
import { customersRouter } from '../routes/customers';
import { resendVerificationEmail } from '../routes/auth-register';
import { kdsRouter, stationTicketsRouter } from '@aura/domain-kitchen';
import { toActorRole, canActorTransition } from '@aura/domain-order';
import { paymentSqliteDB } from './helpers/payment-sqlite-db';
import { createMockEnv, createMockKV, TEST_JWT_SECRET } from './test-utils';
import { issueStaffSession, requireStaffAccount } from '../lib/staff-session';
import { generateJWT } from '../lib/jwt';
import type { Env } from '../types/env';

async function seedUserToken(
  db: Env['AURA_DB'],
  sqlite: ReturnType<typeof paymentSqliteDB>['sqlite'],
  id: string,
  role: string,
  tenantId: string,
) {
  sqlite
    .prepare('INSERT OR REPLACE INTO users (id, name, role, tenant_id, is_active, auth_version) VALUES (?, ?, ?, ?, 1, 1)')
    .run(id, `User ${id}`, role, tenantId);
  const { token } = await issueStaffSession({ JWT_SECRET: TEST_JWT_SECRET }, await requireStaffAccount(db, id), {
    sessionType: 'staff-web',
  });
  return token;
}

describe('Franchise HQ PATCH/DELETE & aggregated metrics regressions', () => {
  it('allows HQ super-admin (targetTenant=*) to PATCH and DELETE a location without SQLite bind mismatch', async () => {
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: true, authVersion: true });
    sqlite.exec(`
      CREATE TABLE franchise_locations (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE,
        name TEXT,
        address TEXT,
        city TEXT,
        phone TEXT,
        royalty_percentage REAL DEFAULT 5.0,
        status TEXT DEFAULT 'active',
        tenant_id TEXT DEFAULT 'default',
        updated_at TEXT
      );
      INSERT INTO franchise_locations (id, code, name, city, royalty_percentage, status, tenant_id)
      VALUES ('loc-1', 'LOC-01', 'Sa Dec 01', 'Dong Thap', 5.0, 'active', 'store-a');
    `);

    const hqToken = await seedUserToken(db, sqlite, 'hq-owner', 'owner', 'hq');
    const env = createMockEnv({ AURA_DB: db, JWT_SECRET: TEST_JWT_SECRET });

    const patchRes = await franchiseRouter.request(
      'http://local.test/locations/loc-1',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${hqToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ royalty_percentage: 7.5, name: 'Sa Dec Flagship' }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { success: boolean; data: { name: string; royalty_percentage: number } };
    expect(patchBody.success).toBe(true);
    expect(patchBody.data.name).toBe('Sa Dec Flagship');
    expect(patchBody.data.royalty_percentage).toBe(7.5);

    const delRes = await franchiseRouter.request(
      'http://local.test/locations/loc-1',
      { method: 'DELETE', headers: { Authorization: `Bearer ${hqToken}` } },
      env,
    );
    expect(delRes.status).toBe(200);
    const row = sqlite.prepare('SELECT status FROM franchise_locations WHERE id = ?').get('loc-1') as { status: string };
    expect(row.status).toBe('closed');
  });

  it('sums assigned and unassigned orders for single-location tenants and handles legacy orders without location_id', async () => {
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: true, authVersion: true });
    sqlite.exec(`
      CREATE TABLE franchise_locations (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE,
        name TEXT,
        city TEXT,
        royalty_percentage REAL DEFAULT 10.0,
        status TEXT DEFAULT 'active',
        tenant_id TEXT DEFAULT 'default'
      );
      INSERT INTO franchise_locations (id, code, name, city, royalty_percentage, status, tenant_id)
      VALUES ('loc-a', 'CODE-A', 'Store A', 'HCMC', 10.0, 'active', 'tenant-a');
    `);
    sqlite.exec(`ALTER TABLE orders ADD COLUMN location_id TEXT`);
    sqlite.exec(`
      INSERT INTO orders (id, status, payment_status, total, tenant_id, location_id, created_at)
      VALUES
        ('ord-1', 'completed', 'paid', 100000, 'tenant-a', 'loc-a', '2026-12-01 10:00:00'),
        ('ord-2', 'completed', 'paid', 50000, 'tenant-a', NULL, '2026-12-01 11:00:00');
    `);

    const hqToken = await seedUserToken(db, sqlite, 'hq-metrics', 'owner', 'hq');
    const env = createMockEnv({ AURA_DB: db, JWT_SECRET: TEST_JWT_SECRET });

    const res = await franchiseRouter.request(
      'http://local.test/metrics',
      { method: 'GET', headers: { Authorization: `Bearer ${hqToken}` } },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: Array<{ location_id: string; order_count: number; gross_sales: number }>;
    };
    expect(body.success).toBe(true);
    expect(body.data[0]?.order_count).toBe(2);
    expect(body.data[0]?.gross_sales).toBe(150000);

    // Legacy orders table lacking location_id should still aggregate via fallback query
    const { db: legacyDb, sqlite: legacySqlite } = paymentSqliteDB({ canonicalStaff: true, authVersion: true });
    legacySqlite.exec(`
      CREATE TABLE franchise_locations (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE,
        name TEXT,
        city TEXT,
        royalty_percentage REAL DEFAULT 10.0,
        status TEXT DEFAULT 'active',
        tenant_id TEXT DEFAULT 'default'
      );
      INSERT INTO franchise_locations (id, code, name, city, royalty_percentage, status, tenant_id)
      VALUES ('loc-leg', 'LEG-01', 'Legacy Store', 'Sa Dec', 10.0, 'active', 'tenant-leg');
      INSERT INTO orders (id, status, payment_status, total, tenant_id, created_at)
      VALUES ('ord-leg-1', 'completed', 'paid', 80000, 'tenant-leg', '2026-12-01 10:00:00');
    `);
    const legToken = await seedUserToken(legacyDb, legacySqlite, 'hq-leg', 'owner', 'hq');
    const legRes = await franchiseRouter.request(
      'http://local.test/metrics',
      { method: 'GET', headers: { Authorization: `Bearer ${legToken}` } },
      createMockEnv({ AURA_DB: legacyDb, JWT_SECRET: TEST_JWT_SECRET }),
    );
    expect(legRes.status).toBe(200);
    const legBody = (await legRes.json()) as { data: Array<{ order_count: number; gross_sales: number }> };
    expect(legBody.data[0]?.order_count).toBe(1);
    expect(legBody.data[0]?.gross_sales).toBe(80000);
  });
});

describe('Vietnamese RBAC role aliases (bep, phuc_vu) across KDS and Order State Machine', () => {
  it('maps bep -> kitchen and phuc_vu -> staff in order transition authorization', () => {
    expect(toActorRole('bep')).toBe('kitchen');
    expect(toActorRole('phuc_vu')).toBe('staff');
    expect(canActorTransition(toActorRole('bep'), 'confirmed', 'preparing').ok).toBe(true);
    expect(canActorTransition(toActorRole('bep'), 'preparing', 'ready').ok).toBe(true);
    expect(canActorTransition(toActorRole('phuc_vu'), 'ready', 'served').ok).toBe(true);
    expect(canActorTransition(toActorRole('phuc_vu'), 'served', 'completed').ok).toBe(true);
  });

  it('allows bep to prepare/ready and phuc_vu to serve/complete while blocking cashier and kitchen prep by phuc_vu', async () => {
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: true, authVersion: true });
    sqlite.exec(`
      INSERT INTO orders (id, status, payment_status, total, tenant_id, items, created_at)
      VALUES
        ('ord-bep', 'confirmed', 'paid', 55000, 'store-k', '[{"id":"item-1","name":"Latte"}]', '2026-12-01 10:00:00'),
        ('ord-pv', 'ready', 'paid', 55000, 'store-k', '[{"id":"item-2","name":"Tea"}]', '2026-12-01 10:00:00');
    `);

    const bepToken = await seedUserToken(db, sqlite, 'u-bep', 'bep', 'store-k');
    const pvToken = await seedUserToken(db, sqlite, 'u-pv', 'phuc_vu', 'store-k');
    const cashierToken = await seedUserToken(db, sqlite, 'u-cashier', 'cashier', 'store-k');
    const env = createMockEnv({ AURA_DB: db, JWT_SECRET: TEST_JWT_SECRET });

    const bepPrep = await kdsRouter.request(
      'http://local.test/orders/ord-bep/status',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${bepToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'preparing' }),
      },
      env,
    );
    expect(bepPrep.status).toBe(200);

    const bepReady = await kdsRouter.request(
      'http://local.test/orders/ord-bep/ready',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${bepToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemIndex: 0 }),
      },
      env,
    );
    expect(bepReady.status).toBe(200);

    const pvPrepDenied = await kdsRouter.request(
      'http://local.test/orders/ord-pv/status',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${pvToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'preparing' }),
      },
      env,
    );
    expect(pvPrepDenied.status).toBe(403);

    const pvReadyDenied = await kdsRouter.request(
      'http://local.test/orders/ord-pv/ready',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${pvToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemIndex: 0 }),
      },
      env,
    );
    expect(pvReadyDenied.status).toBe(403);

    const pvServe = await kdsRouter.request(
      'http://local.test/orders/ord-pv/status',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${pvToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'served' }),
      },
      env,
    );
    expect(pvServe.status).toBe(200);

    const cashierDenied = await kdsRouter.request(
      'http://local.test/orders/ord-pv/status',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      },
      env,
    );
    expect(cashierDenied.status).toBe(403);

    // Station ticket mutation route must not reject pre-authenticated 'bep' users with 403
    const stApp = new Hono<{ Bindings: Env }>();
    stApp.use('*', async (c, next) => {
      c.set('user', { id: 'u-bep', email: 'bep@test.local', name: 'Bep', role: 'bep', tenantId: 'store-k' });
      await next();
    });
    stApp.route('/', stationTicketsRouter);
    const stRes = await stApp.request(
      'http://local.test/st-1/tickets/ord-missing/start',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) },
      env,
    );
    expect(stRes.status).not.toBe(403);
  });
});

describe('Auth-register production URL, legacy customer birthday, and HQ media upload regressions', () => {
  it('omits localhost fallback in resendVerificationEmail when ENVIRONMENT=production', async () => {
    const kv = createMockKV();
    await kv.put(
      'user:alice@example.com',
      JSON.stringify({ id: 'USR_1', email: 'alice@example.com', name: 'Alice', email_verified: false }),
    );
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: false, authVersion: false });
    sqlite.exec(`
      CREATE TABLE email_verifications (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'default',
        user_id TEXT,
        email TEXT NOT NULL,
        code TEXT NOT NULL,
        token TEXT,
        type TEXT NOT NULL DEFAULT 'verify',
        expires_at TEXT NOT NULL,
        verified INTEGER DEFAULT 0,
        used INTEGER DEFAULT 0,
        verified_at TEXT,
        attempts INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    const sentBodies: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      sentBodies.push(String(init?.body || ''));
      return new Response(JSON.stringify({ id: 'msg_1' }), { status: 200 });
    });
    try {
      const req = new Request('https://api.auraspace.cafe/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
        body: JSON.stringify({ email: 'alice@example.com' }),
      });
      const res = await resendVerificationEmail(req, {
        AURA_DB: db,
        AUTH_KV: kv,
        ENVIRONMENT: 'production',
        RESEND_API_KEY: 're_test_key',
      });
      expect(res.status).toBe(200);
      expect(sentBodies.length).toBe(1);
      expect(sentBodies[0]).not.toContain('localhost:3000');
      expect(sentBodies[0]).toContain('/verify-email?email=alice%40example.com');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('updates customer birthday on legacy customers table lacking date_of_birth column', async () => {
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: false, authVersion: false });
    sqlite.exec(`
      CREATE TABLE customers (
        id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT,
        phone TEXT,
        birthday TEXT,
        tenant_id TEXT DEFAULT 'default',
        updated_at TEXT
      );
      INSERT INTO customers (id, name, email, tenant_id)
      VALUES ('cust-legacy', 'Old Member', 'legacy@test.local', 'default');
    `);
    const customerToken = await generateJWT(
      { id: 'cust-legacy', email: 'legacy@test.local', name: 'Old Member', role: 'customer', tenantId: 'default' },
      TEST_JWT_SECRET,
      3600,
    );
    const res = await customersRouter.request(
      'http://local.test/me',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${customerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ birthday: '1995-05-15' }),
      },
      createMockEnv({ AURA_DB: db, JWT_SECRET: TEST_JWT_SECRET }),
    );
    expect(res.status).toBe(200);
    const row = sqlite.prepare('SELECT birthday FROM customers WHERE id = ?').get('cust-legacy') as { birthday: string };
    expect(row.birthday).toBe('1995-05-15');
  });

  it('scopes HQ media upload to X-Tenant-ID and sets X-Content-Type-Options: nosniff on GET', async () => {
    const { db, sqlite } = paymentSqliteDB({ canonicalStaff: true, authVersion: true });
    const hqToken = await seedUserToken(db, sqlite, 'hq-media', 'owner', 'hq');

    const stored = new Map<string, { body: ArrayBuffer; contentType: string }>();
    const mockBucket = {
      async put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
        stored.set(key, { body: value, contentType: opts?.httpMetadata?.contentType || 'image/png' });
      },
      async get(key: string) {
        const entry = stored.get(key);
        if (!entry) return null;
        return { body: entry.body, httpMetadata: { contentType: entry.contentType } };
      },
    };

    const env = createMockEnv({
      AURA_DB: db,
      JWT_SECRET: TEST_JWT_SECRET,
      MEDIA_BUCKET: mockBucket as unknown as Env['MEDIA_BUCKET'],
    });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const form = new FormData();
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'logo.png');

    const uploadRes = await mediaRouter.request(
      'http://local.test/upload',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${hqToken}`, 'X-Tenant-ID': 'store-alpha' },
        body: form,
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as { success: boolean; data: { key: string } };
    expect(uploadBody.success).toBe(true);
    expect(uploadBody.data.key.startsWith('store-alpha/')).toBe(true);

    const getRes = await mediaRouter.request(`http://local.test/${uploadBody.data.key}`, { method: 'GET' }, env);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
