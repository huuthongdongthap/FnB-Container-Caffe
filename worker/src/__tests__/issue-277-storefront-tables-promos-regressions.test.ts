// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from '../types/env';
import workerDefault from '../index';
import { generateJWT } from '../lib/jwt';
import { reviewsRouter } from '../routes/reviews';
import { signageRouter } from '../routes/signage';
import { registerIntegrationRoutes } from '../routes/integrations-router';
import { promotionsRouter } from '../routes/promotions';
import { openApiPromotionsRouter } from '../routes/openapi-promotions';
import { openApiTableZonesRouter } from '../routes/openapi-tables';
import { tableSessionsRouter } from '../routes/table-sessions';
import { tablesRouter } from '../../../packages/domain/table/commands/tables';
import { reservationsRouter } from '../../../packages/domain/reservation/src/routes/reservations';
import { ProductVariantSchema, ProductModifierSchema } from '../../../packages/domain/catalog/schemas/products';
import { contactRouter } from '../routes/contact';
import { chatRouter } from '../routes/chat';
import { pushRouter } from '../routes/push';
import { checkinRouter } from '../routes/checkin';
import { broadcastRouter, segmentSQL } from '../routes/broadcast';

const JWT_SECRET = 'issue277-regression-jwt-secret-key-at-least-32-chars!';

function makeKvMock() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
}

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  const makePrepared = (sql: string, params: unknown[] = []) => ({
    bind: (...nextParams: unknown[]) => makePrepared(sql, nextParams),
    run: async () => {
      const stmt = sqlite.prepare(sql);
      const res = stmt.run(...(params as Array<string | number | null | Uint8Array>));
      return {
        success: true,
        meta: { changes: Number(res.changes ?? 0), last_row_id: Number(res.lastInsertRowid ?? 0) },
      };
    },
    first: async <T = Record<string, unknown>>() => {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...(params as Array<string | number | null | Uint8Array>));
      return (row as T | undefined) ?? null;
    },
    all: async <T = Record<string, unknown>>() => {
      const stmt = sqlite.prepare(sql);
      const rows = stmt.all(...(params as Array<string | number | null | Uint8Array>));
      return { success: true, results: (rows as T[]) || [] };
    },
  });
  return {
    prepare: (sql: string) => makePrepared(sql, []),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 1, duration: 1 };
    },
  } as unknown as D1Database;
}

async function issueToken(role: string, tenantId: string, id = `usr_${role}_${tenantId}`) {
  const now = Math.floor(Date.now() / 1000);
  return generateJWT(
    {
      id,
      sub: id,
      role,
      tenantId,
      tenant_id: tenantId,
      authVersion: 1,
      authTime: now - 5,
      sessionType: 'staff-web',
      tokenType: 'access',
    } as Record<string, unknown>,
    JWT_SECRET,
    3600,
  );
}

function seedStaff(sqlite: DatabaseSync, id: string, role: string, tenantId: string) {
  const phone = `09${Math.floor(10000000 + Math.random() * 89999999)}`;
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO users (id, name, email, phone, role, active, is_active, tenant_id, auth_version)
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, 1)`,
    )
    .run(id, `${role} ${tenantId}`, `${id}@aura.vn`, phone, role, tenantId);
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO staff_accounts (id, name, phone, pin_hash, role, active, is_active, tenant_id, auth_version)
       VALUES (?, ?, ?, 'hash', ?, 1, 1, ?, 1)`,
    )
    .run(id, `${role} ${tenantId}`, phone, role, tenantId);
}

function createCoreSchema(sqlite: DatabaseSync) {
  sqlite.exec(`
    CREATE TABLE staff_accounts (
      id TEXT PRIMARY KEY,
      name TEXT,
      phone TEXT,
      pin_hash TEXT,
      role TEXT,
      active INTEGER DEFAULT 1,
      is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default',
      auth_version INTEGER DEFAULT 1
    );
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT,
      email TEXT,
      phone TEXT,
      role TEXT,
      active INTEGER DEFAULT 1,
      is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default',
      auth_version INTEGER DEFAULT 1
    );
    CREATE TABLE customers (
      id TEXT PRIMARY KEY,
      name TEXT,
      phone TEXT,
      email TEXT,
      loyalty_tier TEXT DEFAULT 'bronze',
      loyalty_points INTEGER DEFAULT 0,
      date_of_birth TEXT,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE consents (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      purpose TEXT,
      channel TEXT,
      granted INTEGER DEFAULT 1,
      revoked_at TEXT,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE reviews (
      id TEXT PRIMARY KEY,
      order_id TEXT,
      rating INTEGER,
      comment TEXT,
      customer_name TEXT,
      internal_moderation_note TEXT,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      table_id TEXT,
      session_id TEXT,
      table_number TEXT,
      customer_phone TEXT,
      status TEXT DEFAULT 'pending',
      payment_status TEXT DEFAULT 'unpaid',
      total INTEGER DEFAULT 0,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE digital_signage_slides (
      id TEXT PRIMARY KEY,
      title TEXT,
      image_url TEXT,
      duration_seconds INTEGER DEFAULT 10,
      sort_order INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE promotions (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name TEXT,
      description TEXT,
      type TEXT,
      discount_type TEXT,
      value REAL,
      discount_value REAL,
      percent INTEGER NOT NULL DEFAULT 0,
      min_order REAL DEFAULT 0,
      min_order_amount REAL DEFAULT 0,
      max_discount REAL,
      max_uses INTEGER,
      usage_limit INTEGER,
      used_count INTEGER DEFAULT 0,
      usage_count INTEGER DEFAULT 0,
      current_uses INTEGER DEFAULT 0,
      starts_at TEXT,
      expires_at TEXT,
      valid_from TEXT,
      valid_until TEXT,
      start_date TEXT,
      end_date TEXT,
      active INTEGER DEFAULT 1,
      is_active INTEGER DEFAULT 1,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE promotion_usages (
      id TEXT PRIMARY KEY,
      promotion_id TEXT,
      order_id TEXT,
      customer_id TEXT,
      discount_amount REAL,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE table_zones (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      color TEXT,
      sort_order INTEGER DEFAULT 0,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE cafe_tables (
      id TEXT PRIMARY KEY,
      table_number TEXT NOT NULL,
      name TEXT,
      zone TEXT DEFAULT 'Indoor',
      zone_id TEXT,
      capacity INTEGER DEFAULT 4,
      status TEXT DEFAULT 'Available',
      current_session_id TEXT,
      current_order_id TEXT,
      qr_token TEXT,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE table_sessions (
      id TEXT PRIMARY KEY,
      table_id TEXT NOT NULL,
      status TEXT DEFAULT 'active',
      notes TEXT,
      guest_count INTEGER DEFAULT 2,
      tenant_id TEXT DEFAULT 'default',
      opened_at TEXT,
      started_at TEXT,
      closed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE reservations (
      id TEXT PRIMARY KEY,
      table_id TEXT,
      customer_id TEXT,
      customer_name TEXT,
      customer_phone TEXT,
      guest_count INTEGER,
      date TEXT,
      time TEXT,
      zone TEXT,
      notes TEXT,
      status TEXT DEFAULT 'confirmed',
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE checkins (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_name TEXT,
      checkin_date TEXT,
      checkin_time TEXT,
      reward_amount INTEGER DEFAULT 0,
      status TEXT DEFAULT 'pending',
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE push_subscriptions (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      endpoint TEXT,
      p256dh TEXT,
      auth TEXT,
      role TEXT,
      tenant_id TEXT DEFAULT 'default',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE contact_messages (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      classification TEXT,
      name TEXT,
      phone TEXT,
      email TEXT,
      category TEXT,
      content TEXT,
      status TEXT DEFAULT 'unread',
      direction TEXT,
      is_read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

describe('Issue #277 backend storefront, promo, tables, public endpoints, reservations & broadcast regressions', () => {
  let sqlite: DatabaseSync;
  let db: D1Database;
  let kv: ReturnType<typeof makeKvMock>;

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    createCoreSchema(sqlite);
    db = createSqliteD1(sqlite);
    kv = makeKvMock();
  });

  it('honors hostTenantId on guest reviews & signage and omits internal review columns from public output', async () => {
    sqlite
      .prepare(
        `INSERT INTO reviews (id, order_id, rating, comment, customer_name, internal_moderation_note, tenant_id)
         VALUES ('rev_def', 'ord_def', 5, 'Flagship', 'An', 'SECRET_NOTE_DEF', 'default'),
                ('rev_sadec', 'ord_sadec', 4, 'Sa Dec Store', 'Binh', 'SECRET_NOTE_SADEC', 'tenant_sadec_02')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO promotions (id, code, name, type, discount_type, value, discount_value, percent, active, is_active, tenant_id)
         VALUES ('pr_def', 'FLAG10', 'Flagship 10%', 'percentage', 'percentage', 10, 10, 10, 1, 1, 'default'),
                ('pr_sadec', 'SADEC20K', 'Sa Dec 20k', 'fixed', 'fixed', 20000, 20000, 0, 1, 1, 'tenant_sadec_02')`,
      )
      .run();

    const app = new Hono<{ Bindings: Env; Variables: { hostTenantId?: string } }>();
    app.use('*', async (c, next) => {
      c.set('hostTenantId', 'tenant_sadec_02');
      await next();
    });
    app.route('/api/reviews', reviewsRouter);
    app.route('/api/signage', signageRouter);

    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;

    const revRes = await app.fetch(new Request('https://sadec.auraspace.cafe/api/reviews'), env);
    expect(revRes.status).toBe(200);
    const revJson = (await revRes.json()) as { data: Array<Record<string, unknown>> };
    expect(revJson.data.map((r) => r.id)).toEqual(['rev_sadec']);
    expect(revJson.data[0]).not.toHaveProperty('internal_moderation_note');

    const sigRes = await app.fetch(new Request('https://sadec.auraspace.cafe/api/signage/promos'), env);
    expect(sigRes.status).toBe(200);
    const sigJson = (await sigRes.json()) as { promos?: Array<{ code: string }>; data?: Array<{ code: string }> };
    const promos = sigJson.promos ?? sigJson.data ?? [];
    expect(promos.map((p) => p.code)).toEqual(['SADEC20K']);
  });

  it('honors hostTenantId in integrationsRouter public product availability and sets Vary: Host', async () => {
    const app = new Hono<{ Bindings: Env; Variables: { hostTenantId?: string } }>();
    app.use('*', async (c, next) => {
      c.set('hostTenantId', 'tenant_sadec_02');
      await next();
    });
    registerIntegrationRoutes(app as unknown as Hono<{ Bindings: Env }>);

    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;
    const res = await app.fetch(new Request('https://sadec.auraspace.cafe/api/public/products/prod_1/availability'), env);
    expect(res.headers.get('Vary')).toContain('Host');
  });

  it('keeps fixed-amount promotions unmasked by percent=0 across legacy and OpenAPI handlers', async () => {
    seedStaff(sqlite, 'usr_admin_default', 'admin', 'default');
    const adminToken = await issueToken('admin', 'default', 'usr_admin_default');

    const legacyApp = new Hono<{ Bindings: Env }>();
    legacyApp.route('/api/promotions', promotionsRouter);
    const openApiApp = new Hono<{ Bindings: Env }>();
    openApiApp.route('/', openApiPromotionsRouter);
    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;

    const createRes = await legacyApp.fetch(
      new Request('https://api.test/api/promotions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          code: 'FIXED25K',
          name: 'Giảm 25k',
          discount_type: 'fixed',
          discount_value: 25000,
          min_order_amount: 50000,
          active: true,
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);

    const legacyValRes = await legacyApp.fetch(
      new Request('https://api.test/api/promotions/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'FIXED25K', order_total: 100000 }),
      }),
      env,
    );
    expect(legacyValRes.status).toBe(200);
    const legacyVal = (await legacyValRes.json()) as {
      data?: { discount_amount?: number; discountAmount?: number };
      discount_amount?: number;
      discount?: number;
    };
    const legacyDiscount =
      legacyVal.data?.discount_amount ?? legacyVal.data?.discountAmount ?? legacyVal.discount_amount ?? legacyVal.discount;
    expect(legacyDiscount).toBe(25000);

    const openApiValRes = await openApiApp.fetch(
      new Request('https://api.test/api/promotions/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ code: 'FIXED25K', orderAmount: 100000 }),
      }),
      env,
    );
    expect(openApiValRes.status).toBe(200);
    const openApiVal = (await openApiValRes.json()) as {
      data?: { discount?: number; discount_amount?: number; discountAmount?: number };
      discount_amount?: number;
    };
    const openApiDiscount =
      openApiVal.data?.discount ?? openApiVal.data?.discount_amount ?? openApiVal.data?.discountAmount ?? openApiVal.discount_amount;
    expect(openApiDiscount).toBe(25000);
  });

  it('enforces table deletion RBAC, blocks release/delete with session_id or table_number unpaid orders, and avoids duplicate paying/paid sessions', async () => {
    seedStaff(sqlite, 'usr_waiter_default', 'waiter', 'default');
    seedStaff(sqlite, 'usr_admin_default', 'admin', 'default');
    const waiterToken = await issueToken('waiter', 'default', 'usr_waiter_default');
    const adminToken = await issueToken('admin', 'default', 'usr_admin_default');

    sqlite
      .prepare(
        `INSERT INTO cafe_tables (id, table_number, name, zone, capacity, status, current_session_id, tenant_id)
         VALUES ('tbl_occ', 'T10', 'Bàn 10', 'Indoor', 4, 'Occupied', 'sess_pay_1', 'default'),
                ('tbl_idle', 'T11', 'Bàn 11', 'Indoor', 4, 'Available', NULL, 'default')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO table_sessions (id, table_id, status, tenant_id)
         VALUES ('sess_pay_1', 'tbl_occ', 'paying', 'default')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO orders (id, table_id, session_id, table_number, status, payment_status, total, tenant_id)
         VALUES ('ord_sess_only', NULL, 'sess_pay_1', 'T10', 'preparing', 'unpaid', 65000, 'default')`,
      )
      .run();

    const app = new Hono<{ Bindings: Env }>();
    app.route('/api/tables', tablesRouter);
    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;

    // Waiter cannot DELETE a table
    const waiterDel = await app.fetch(
      new Request('https://api.test/api/tables/tbl_idle', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${waiterToken}` },
      }),
      env,
    );
    expect(waiterDel.status).toBe(403);

    // Admin cannot DELETE an Occupied table with an active paying session
    const adminDelOcc = await app.fetch(
      new Request('https://api.test/api/tables/tbl_occ', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(adminDelOcc.status).toBe(409);

    // Staff cannot release tbl_occ to Available while an unpaid order is linked via session_id / table_number
    const releaseRes = await app.fetch(
      new Request('https://api.test/api/tables/tbl_occ/status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ status: 'Available' }),
      }),
      env,
    );
    expect(releaseRes.status).toBe(409);

    // Re-marking tbl_occ as Occupied does NOT create a duplicate session when a 'paying' session already exists
    await app.fetch(
      new Request('https://api.test/api/tables/tbl_occ/status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ status: 'Occupied' }),
      }),
      env,
    );
    const sessionCountRow = sqlite
      .prepare("SELECT COUNT(*) as cnt FROM table_sessions WHERE table_id = 'tbl_occ'")
      .get() as { cnt: number };
    expect(sessionCountRow.cnt).toBe(1);

    // Admin CAN delete an idle Available table
    const adminDelIdle = await app.fetch(
      new Request('https://api.test/api/tables/tbl_idle', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      env,
    );
    expect(adminDelIdle.status).toBe(200);
  });

  it('unshadows /api/tables/zones, rejects HQ wildcard writes without concrete tenant, protects standalone table-sessions, and rejects negative catalog priceAdjustment', async () => {
    seedStaff(sqlite, 'usr_hq_owner', 'owner', '*');
    const hqToken = await issueToken('owner', '*', 'usr_hq_owner');
    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;

    // OpenAPI table zones router rejects HQ '*' write without explicit target tenant (no silent fallback to default)
    const openApiApp = new Hono<{ Bindings: Env }>();
    openApiApp.route('/', openApiTableZonesRouter);

    const hqCreateZone = await openApiApp.fetch(
      new Request('https://api.test/api/table-zones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hqToken}` },
        body: JSON.stringify({ name: 'Rooftop' }),
      }),
      env,
    );
    expect([400, 403]).toContain(hqCreateZone.status);

    // Standalone tableSessionsRouter requires auth even outside production
    const standaloneSessions = new Hono<{ Bindings: Env }>();
    standaloneSessions.route('/api/table-sessions', tableSessionsRouter);
    const unauthSessions = await standaloneSessions.fetch(
      new Request('https://api.test/api/table-sessions'),
      env,
    );
    expect(unauthSessions.status).toBe(401);

    // Worker main app exposes /api/table-zones without shadowing by /api/tables/:id
    const zonesRes = await workerDefault.fetch(
      new Request('https://api.test/api/table-zones', {
        headers: { Authorization: `Bearer ${hqToken}`, 'X-Tenant-ID': 'default' },
      }),
      env,
    );
    expect(zonesRes.status).toBe(200);

    // Catalog schemas reject negative priceAdjustment
    const badVariant = ProductVariantSchema.safeParse({
      name: 'Small',
      priceAdjustment: -5000,
    });
    expect(badVariant.success).toBe(false);

    const badModifier = ProductModifierSchema.safeParse({
      name: 'Shot',
      type: 'single',
      options: [{ name: 'Extra', priceAdjustment: -1000 }],
    });
    expect(badModifier.success).toBe(false);
  });

  it('hardens contact, chat, push, and checkin public endpoints (fail-closed prod KV, control char strip, anti-spoofing, strict tenant lookup)', async () => {
    const prodNoKvEnv = { AURA_DB: db, JWT_SECRET, ENVIRONMENT: 'production' } as unknown as Env;

    // Contact fails closed (503) in production without AUTH_KV
    const contactProdRes = await contactRouter.fetch(
      new Request('https://sadec.auraspace.cafe/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '1.2.3.4' },
        body: JSON.stringify({ name: 'An', phone: '0901234567', content: 'Hello store' }),
      }),
      prodNoKvEnv as unknown as Record<string, unknown>,
      { hostTenantId: 'tenant_sadec_02' },
    );
    expect(contactProdRes.status).toBe(503);

    // Contact with KV honors hostTenantId
    const contactOkRes = await contactRouter.fetch(
      new Request('https://sadec.auraspace.cafe/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'An', phone: '0901234567', content: 'Hello Sa Dec' }),
      }),
      { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Record<string, unknown>,
      { hostTenantId: 'tenant_sadec_02' },
    );
    expect(contactOkRes.status).toBe(201);
    const savedContact = sqlite.prepare("SELECT tenant_id FROM contact_messages WHERE content = 'Hello Sa Dec'").get() as {
      tenant_id: string;
    };
    expect(savedContact.tenant_id).toBe('tenant_sadec_02');

    // Chat fails closed (503) in production without AUTH_KV and strips control chars
    const chatApp = new Hono<{ Bindings: Env }>();
    chatApp.route('/api/chat', chatRouter);
    const chatProdRes = await chatApp.fetch(
      new Request('https://api.test/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'An\u0000\u0007', phone: '0909876543', message: 'Hi\u0000 there' }),
      }),
      prodNoKvEnv,
    );
    expect(chatProdRes.status).toBe(503);

    const chatCleanRes = await chatApp.fetch(
      new Request('https://api.test/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'An\u0000\u0007', phone: '0909876543', message: 'Hi\u0000\u001f there' }),
      }),
      { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env,
    );
    expect(chatCleanRes.status).toBe(201);
    const savedChat = sqlite.prepare("SELECT name, content FROM contact_messages WHERE classification = 'chat'").get() as {
      name: string;
      content: string;
    };
    expect(savedChat.name).toBe('An');
    expect(savedChat.content).toBe('Hi there');

    // Push rejects unauthenticated cross-tenant X-Tenant-ID spoofing with 403 and fails closed in prod without KV
    const pushApp = new Hono<{ Bindings: Env }>();
    pushApp.route('/api/push', pushRouter);
    const spoofPush = await pushApp.fetch(
      new Request('https://api.test/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_other' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          keys: { p256dh: 'p256key1234567890', auth: 'authkey12345' },
        }),
      }),
      { AURA_DB: db, AUTH_KV: kv, JWT_SECRET, PILOT_TENANT_ID: 'default' } as unknown as Env,
    );
    expect(spoofPush.status).toBe(403);

    const prodNoKvPush = await pushApp.fetch(
      new Request('https://api.test/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          keys: { p256dh: 'p256key1234567890', auth: 'authkey12345' },
        }),
      }),
      prodNoKvEnv,
    );
    expect(prodNoKvPush.status).toBe(503);

    // Checkin strictly scopes phone lookup per tenant (never resolves default customer for another store)
    sqlite
      .prepare(
        `INSERT INTO customers (id, name, phone, tenant_id)
         VALUES ('cust_def_only', 'Default Guest', '0905556666', 'default')`,
      )
      .run();
    seedStaff(sqlite, 'usr_mgr_sadec', 'manager', 'tenant_sadec_02');
    const sadecToken = await issueToken('manager', 'tenant_sadec_02', 'usr_mgr_sadec');
    const checkinApp = new Hono<{ Bindings: Env }>();
    const { optionalAuth } = await import('../middleware/auth');
    checkinApp.use('*', optionalAuth());
    checkinApp.route('/api/checkin', checkinRouter);

    const checkinRes = await checkinApp.fetch(
      new Request('https://api.test/api/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sadecToken}` },
        body: JSON.stringify({ phone: '0905556666' }),
      }),
      { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env,
    );
    expect(checkinRes.status).toBe(201);
    const checkinJson = (await checkinRes.json()) as { data: { customer_id: string } };
    expect(checkinJson.data.customer_id).not.toBe('cust_def_only');
  });

  it('prevents overlapping reservation bookings, overlapping PATCH reschedules, and seating on an Occupied table', async () => {
    seedStaff(sqlite, 'usr_mgr_def', 'manager', 'default');
    const mgrToken = await issueToken('manager', 'default', 'usr_mgr_def');
    sqlite
      .prepare(
        `INSERT INTO cafe_tables (id, table_number, name, zone, capacity, status, tenant_id)
         VALUES ('tbl_rsv_1', 'R1', 'Bàn R1', 'Garden', 4, 'Available', 'default')`,
      )
      .run();

    const app = new Hono<{ Bindings: Env }>();
    app.route('/api/reservations', reservationsRouter);
    const env = { AURA_DB: db, AUTH_KV: kv, JWT_SECRET } as unknown as Env;

    const first = await app.fetch(
      new Request('https://api.test/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
        body: JSON.stringify({
          table_id: 'tbl_rsv_1',
          customer_name: 'Khách A',
          customer_phone: '0901111111',
          guest_count: 2,
          date: '2026-12-20',
          time: '18:00',
        }),
      }),
      env,
    );
    expect(first.status).toBe(201);

    // Overlapping slot within 90 minutes (18:30) is rejected with 409
    const overlap = await app.fetch(
      new Request('https://api.test/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
        body: JSON.stringify({
          table_id: 'tbl_rsv_1',
          customer_name: 'Khách B',
          customer_phone: '0902222222',
          guest_count: 2,
          date: '2026-12-20',
          time: '18:30',
        }),
      }),
      env,
    );
    expect(overlap.status).toBe(409);

    // Non-overlapping later slot (20:00) succeeds
    const second = await app.fetch(
      new Request('https://api.test/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
        body: JSON.stringify({
          table_id: 'tbl_rsv_1',
          customer_name: 'Khách C',
          customer_phone: '0903333333',
          guest_count: 2,
          date: '2026-12-20',
          time: '20:00',
        }),
      }),
      env,
    );
    expect(second.status).toBe(201);
    const secondJson = (await second.json()) as { data: { id: string } };

    // Rescheduling the 20:00 booking into the 18:00 window (18:45) rejects with 409
    const rescheduleConflict = await app.fetch(
      new Request(`https://api.test/api/reservations/${secondJson.data.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
        body: JSON.stringify({ time: '18:45' }),
      }),
      env,
    );
    expect(rescheduleConflict.status).toBe(409);

    // Seating onto an already-Occupied table rejects with 409
    sqlite.prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = 'tbl_rsv_1'").run();
    const seatConflict = await app.fetch(
      new Request(`https://api.test/api/reservations/${secondJson.data.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgrToken}` },
        body: JSON.stringify({ status: 'seated' }),
      }),
      env,
    );
    expect(seatConflict.status).toBe(409);
  });

  it('enforces broadcast idempotency, clean segmentSQL placeholders, and tenant-scoped consent isolation', async () => {
    // 1. segmentSQL avoids mixed ?/?1 and scopes all segments when tenantId is provided
    const inactive = segmentSQL('inactive_90d', 'tenant_sadec_02');
    expect(inactive.sql).not.toContain('?1');
    expect(inactive.sql).toContain("COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?");
    expect(inactive.params).toEqual(['tenant_sadec_02']);

    const allSeg = segmentSQL('all', 'tenant_sadec_02');
    expect(allSeg.sql).toContain("COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?");
    expect(allSeg.params).toEqual(['tenant_sadec_02']);

    // 2. Broadcast idempotency replays cached result without re-sending SMS
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: 'success', code: '00' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    try {
      sqlite
        .prepare(
          `INSERT INTO customers (id, name, phone, email, tenant_id)
           VALUES ('cust_bc_1', 'Khách A', '0904445555', 'a@aura.vn', 'tenant_sadec_02')`,
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO consents (id, customer_id, purpose, channel, granted, tenant_id)
           VALUES ('con_1', 'cust_bc_1', 'marketing', 'sms', 1, 'tenant_sadec_02')`,
        )
        .run();

      const app = new Hono<{ Bindings: Env; Variables: { user?: Record<string, unknown>; tenantId?: string } }>();
      app.use('*', async (c, next) => {
        c.set('user', { id: 'usr_mgr_sadec', role: 'manager', tenantId: 'tenant_sadec_02', tenant_id: 'tenant_sadec_02' });
        c.set('tenantId', 'tenant_sadec_02');
        await next();
      });
      app.route('/api/broadcast', broadcastRouter);

      const env = {
        AURA_DB: db,
        AUTH_KV: kv,
        JWT_SECRET,
        SPEEDSMS_API_KEY: 'test-speedsms-key',
      } as unknown as Env;

      const firstRes = await app.fetch(
        new Request('https://api.test/api/broadcast/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': 'bc-key-277-01',
          },
          body: JSON.stringify({
            segment: 'all',
            channel: 'sms',
            message: 'Khuyến mãi cuối tuần tại AURA!',
          }),
        }),
        env,
      );
      expect(firstRes.status).toBe(200);
      const firstBody = (await firstRes.json()) as { success: boolean; sent_count?: number; idempotent_replay?: boolean };
      expect(firstBody.success).toBe(true);
      expect(firstBody.idempotent_replay).toBeUndefined();
      const callsAfterFirst = fetchSpy.mock.calls.length;

      // Replay with the same Idempotency-Key returns cached payload without sending again
      const replayRes = await app.fetch(
        new Request('https://api.test/api/broadcast/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': 'bc-key-277-01',
          },
          body: JSON.stringify({
            segment: 'all',
            channel: 'sms',
            message: 'Khuyến mãi cuối tuần tại AURA!',
          }),
        }),
        env,
      );
      expect(replayRes.status).toBe(200);
      const replayBody = (await replayRes.json()) as { success: boolean; idempotent_replay?: boolean };
      expect(replayBody.success).toBe(true);
      expect(replayBody.idempotent_replay).toBe(true);
      expect(fetchSpy.mock.calls.length).toBe(callsAfterFirst);

      // Concurrent in_progress request returns 409
      await kv.put('idemp:broadcast:tenant_sadec_02:bc-in-flight', JSON.stringify({ status: 'in_progress' }));
      const inProgressRes = await app.fetch(
        new Request('https://api.test/api/broadcast/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': 'bc-in-flight',
          },
          body: JSON.stringify({
            segment: 'all',
            channel: 'sms',
            message: 'Khuyến mãi đang gửi',
          }),
        }),
        env,
      );
      expect(inProgressRes.status).toBe(409);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
