// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../index';
import { staffSessionClaims } from '../test-utils';
import { generateJWT } from '../../lib/jwt';
import { orderCreationFixture } from './order-creation-fixture';
import { payosCheckoutResponse } from '../helpers/payment-sqlite-db';

const fixtures: ReturnType<typeof orderCreationFixture>[] = [];
const fixture = () => { const value = orderCreationFixture(); value.sqlite.prepare('INSERT INTO users(id,name,role,tenant_id) VALUES (?,?,?,?)').run('staff-a','Waiter','waiter','cafe-a'); value.sqlite.prepare('INSERT INTO users(id,name,role,tenant_id) VALUES (?,?,?,?)').run('staff-default','Default Waiter','waiter','default'); fixtures.push(value); return value; };
afterEach(() => { vi.restoreAllMocks(); for (const { sqlite } of fixtures.splice(0)) sqlite.close(); });
const PARENT_ID = 'ord-parent-boundary';
function seedParent(sqlite: any, tableId: string, productId: string, tenantId: string, qty = 2, total = 40000) {
  sqlite.prepare(
    `INSERT INTO orders (id, customer_name, customer_phone, table_id, items, total, status, payment_status, payment_method, tenant_id)
     VALUES (?, 'Parent guest', '0900000010', ?, ?, ?, 'pending', 'unpaid', 'cod', ?)`
  ).run(PARENT_ID, tableId, JSON.stringify([{ id: productId, product_id: productId, name: 'Coffee', price: 20000, quantity: qty }]), total, tenantId);
}
const entryFor = (productId = 'coffee') => ({
  customer_name: 'Split guest', customer_phone: '0900000010',
  items: [{ id: productId, name: 'Forged', quantity: 1, price: 1000 }], discount: 0, shipping_fee: 0,
});
const entry = entryFor('coffee-a');
const guestEntry = entryFor('coffee');
const auth = (tenantId = 'cafe-a', userId = 'staff-a') => {
  const issuedAt = Math.floor(Date.now() / 1000);
  return generateJWT({ id: userId, role: 'waiter', tenantId, ...staffSessionClaims({ authTime: issuedAt }) }, 'test-jwt-secret-at-least-16-chars', 28800, issuedAt);
};
function split(env: any, table_id: string, orders: unknown[], token?: string, parent_order_id = PARENT_ID) {
  return app.fetch(new Request('https://test.aura/api/orders/split?tenant_id=cafe-b', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-tenant-id': 'cafe-b',
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ table_id, parent_order_id, tenant_id: 'cafe-b', orders }),
  }), env);
}

describe('Split bill server financial and tenant boundaries', () => {
  it('uses server prices, persists scoped lines and creates a ledger only for COD', async () => {
    const { env, sqlite } = fixture();
    seedParent(sqlite, 'table-a', 'coffee-a', 'cafe-a');
    const response = await split(env, 'A1', [{ ...entry, payment_method: 'cod' }, { ...entry, payment_method: 'payos' }], await auth());
    expect(response.status).toBe(201);
    const { data } = await response.json() as any;
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({ total: 20000, table_id: 'table-a', payment_status: 'unpaid' });
    expect(data[0].items[0]).toMatchObject({ name: 'Coffee', menuItemId: 'coffee-a', price: 20000 });
    expect(sqlite.prepare("SELECT total, discount, tenant_id FROM orders WHERE id != ?").all(PARENT_ID))
      .toEqual([{ total: 20000, discount: 0, tenant_id: 'cafe-a' }, { total: 20000, discount: 0, tenant_id: 'cafe-a' }]);
    expect(sqlite.prepare('SELECT product_id,subtotal FROM order_items').all())
      .toEqual([{ product_id: 'coffee-a', subtotal: 20000 }, { product_id: 'coffee-a', subtotal: 20000 }]);
    expect(sqlite.prepare('SELECT method,amount,status FROM payments').all())
      .toEqual([{ method: 'cod', amount: 20000, status: 'pending' }]);
  });

  it('allows a split PayOS bill to reserve and create its first payment link', async () => {
    const { env, sqlite } = fixture();
    seedParent(sqlite, 'table-default', 'coffee', 'default');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      payosCheckoutResponse(JSON.parse(String(init?.body)), env.PAYOS_CHECKSUM_KEY, 'split-link'));
    const response = await split(env, 'D1', [{ ...guestEntry, payment_method: 'payos' }, guestEntry], await auth('default', 'staff-default'));
    expect(response.status).toBe(201);
    const { data } = await response.json() as any;
    const link = await app.fetch(new Request('https://test.aura/api/payment/create-link', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(data[0]?.order_token ? { 'X-Order-Token': data[0].order_token } : {}),
      },
      body: JSON.stringify({ order_id: data[0].id }),
    }), env);
    expect(link.status).toBe(200);
    expect(sqlite.prepare('SELECT method,amount,status,transaction_id FROM payments WHERE order_id=?').get(data[0].id))
      .toMatchObject({ method: 'payos', amount: 20000, status: 'pending', transaction_id: expect.any(String) });
  });

  it('confines guest tables to default and staff tables to their signed store', async () => {
    {
      const { env, sqlite } = fixture();
      expect((await split(env, 'table-b', [entry, entry], undefined)).status).toBe(401);
      expect(sqlite.prepare('SELECT COUNT(*) AS count FROM orders').get()).toMatchObject({ count: 0 });
      expect(sqlite.prepare('SELECT status FROM cafe_tables WHERE id=?').get('table-b')).toMatchObject({ status: 'Available' });
    }
    {
      const { env, sqlite } = fixture();
      expect((await split(env, 'table-b', [entry, entry], await auth())).status).toBe(400);
      expect(sqlite.prepare('SELECT COUNT(*) AS count FROM orders').get()).toMatchObject({ count: 0 });
      expect(sqlite.prepare('SELECT status FROM cafe_tables WHERE id=?').get('table-b')).toMatchObject({ status: 'Available' });
    }
    const { env, sqlite } = fixture();
    seedParent(sqlite, 'table-default', 'coffee', 'default');
    expect((await split(env, 'D1', [guestEntry, guestEntry], await auth('default', 'staff-default'))).status).toBe(201);
    expect(sqlite.prepare('SELECT DISTINCT tenant_id FROM orders').all()).toEqual([{ tenant_id: 'default' }]);
  });

  it('rejects an unknown second item before any sub-order or table write', async () => {
    const { env, sqlite } = fixture();
    seedParent(sqlite, 'table-a', 'coffee-a', 'cafe-a');
    const response = await split(env, 'A1', [entry, { ...entry, items: [{ ...entry.items[0], id: 'coffee-cheap' }] }], await auth());
    expect(response.status).toBe(400);
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM orders WHERE id != ?').get(PARENT_ID)).toMatchObject({ count: 0 });
    expect(sqlite.prepare('SELECT status FROM cafe_tables WHERE id=?').get('table-a')).toMatchObject({ status: 'Available' });
  });

  it('rolls back all sub-orders when a ledger insert fails', async () => {
    const { env, sqlite } = fixture();
    seedParent(sqlite, 'table-a', 'coffee-a', 'cafe-a');
    sqlite.exec("CREATE TRIGGER deny_split_payment BEFORE INSERT ON payments BEGIN SELECT RAISE(ABORT, 'injected'); END");
    expect((await split(env, 'A1', [entry, entry], await auth())).status).toBe(500);
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM orders WHERE id != ?').get(PARENT_ID)).toMatchObject({ count: 0 });
    expect(sqlite.prepare('SELECT status FROM orders WHERE id = ?').get(PARENT_ID)).toMatchObject({ status: 'pending' });
    for (const table of ['order_items', 'payments']) {
      expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toMatchObject({ count: 0 });
    }
    expect(sqlite.prepare('SELECT status FROM cafe_tables WHERE id=?').get('table-a')).toMatchObject({ status: 'Available' });
  });
});
