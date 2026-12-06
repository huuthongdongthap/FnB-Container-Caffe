import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { staffMobileRouter } from '../routes/staff-mobile';
import { kitchenStationsRouter } from '@aura/domain-kitchen';
import { handleListOrders } from '../routes/openapi-orders-handlers/order-read-handlers';
import { app } from '../index';
import { mockStaffToken } from './test-utils';
import type { Env } from '../types/env';

const TEST_JWT_SECRET = 'test-secret-1234567890';

describe('POS / KDS / Tables / Realtime FE-BE contract', () => {
  it('mounts POST /mobile/kds/orders/:id/ready on staffMobileRouter (not 404)', async () => {
    const res = await staffMobileRouter.request(
      'http://localhost/kds/orders/ord-1/ready',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemIndex: 0 }),
      },
      { JWT_SECRET: TEST_JWT_SECRET } as Env,
    );
    // Without auth it returns 401 from requireStaff — proves route is mounted and not 404
    expect(res.status).toBe(401);
  });

  it('includes category_mappings in GET /api/kitchen-stations response', async () => {
    const mockDb = {
      prepare(sql: string) {
        return {
          bind() {
            return {
              async first() {
                if (sql.includes('FROM users')) {
                  return { id: 'u1', role: 'kitchen', is_active: 1, auth_version: 1, tenant_id: 'default' };
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM category_stations')) {
                  return { results: [{ category_id: 'cat-coffee', station_id: 'st-bar', tenant_id: 'default' }] };
                }
                return {
                  results: [{ id: 'st-bar', name: 'Bar', slug: 'bar', sort_order: 1, active: 1, tenant_id: 'default' }],
                };
              },
            };
          },
          async all() {
            return { results: [] };
          },
        };
      },
    };

    const token = await mockStaffToken({ id: 'u1', role: 'kitchen', tenantId: 'default' }, TEST_JWT_SECRET);
    const testApp = new Hono<{ Bindings: Env }>();
    testApp.route('/api/kitchen-stations', kitchenStationsRouter);

    const res = await testApp.request(
      'http://localhost/api/kitchen-stations',
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
      { AURA_DB: mockDb, JWT_SECRET: TEST_JWT_SECRET } as unknown as Env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: Array<{ id: string }>;
      category_mappings: Array<{ category_id: string; station_id: string }>;
    };
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.category_mappings).toEqual([{ category_id: 'cat-coffee', station_id: 'st-bar' }]);
  });

  it('filters GET /api/orders by order_type=dine_in and allows limit up to 200', async () => {
    const capturedQueries: Array<{ sql: string; params: unknown[] }> = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          bind(...params: unknown[]) {
            capturedQueries.push({ sql, params });
            return {
              async first() {
                return { total: 0 };
              },
              async all() {
                return { results: [] };
              },
            };
          },
        };
      },
    };

    const testApp = new Hono<{ Bindings: Env }>();
    testApp.use('*', async (c, next) => {
      c.set('user' as never, { id: 'u1', role: 'manager', tenantId: 'default' } as never);
      c.set('tenantId' as never, 'default' as never);
      await next();
    });
    testApp.get('/api/orders', (c) => handleListOrders(c));

    const res = await testApp.request(
      'http://localhost/api/orders?limit=200&order_type=dine_in',
      { method: 'GET' },
      { AURA_DB: mockDb } as unknown as Env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { meta: { limit: number } } };
    expect(body.success).toBe(true);
    expect(body.data.meta.limit).toBe(200);
    expect(capturedQueries.some((q) => q.sql.includes('o.order_type = ?') && q.params.includes('dine_in'))).toBe(true);
  });

  it('rejects unauthenticated store-wide realtime access even without JWT_SECRET', async () => {
    const mockDo = {
      idFromName: () => ({} as DurableObjectId),
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    };
    const env = { ORDER_BROADCASTER: mockDo } as unknown as Env;

    const res = await app.request('http://localhost/api/realtime/kds', { method: 'GET' }, env);

    expect(res.status).toBe(401);
    expect((await res.json() as { error?: string }).error).toContain('staff session required');
  });

  it('rejects unauthenticated guest on store-wide realtime channel but reaches order-token check on single-order channel', async () => {
    const mockDo = {
      idFromName: () => ({} as DurableObjectId),
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    };
    const mockDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                return {
                  id: 'ord-guest-1',
                  customer_id: null,
                  guest_token_hash: 'deadbeef',
                  tenant_id: 'default',
                };
              },
            };
          },
        };
      },
    };
    const env = {
      JWT_SECRET: 'test-secret-1234567890',
      ORDER_BROADCASTER: mockDo,
      AURA_DB: mockDb,
    } as unknown as Env;

    // Store-wide channel without auth -> 401 from handleRealtimeChannel
    const storeRes = await app.request('http://localhost/api/realtime/kds', { method: 'GET' }, env);
    expect(storeRes.status).toBe(401);
    const storeBody = (await storeRes.json()) as { error?: string };
    expect(storeBody.error).toContain('staff session required');

    // Single-order channel without token -> 401 from handleRealtimeChannel's order_token check (not requireAuth)
    const orderRes = await app.request('http://localhost/api/realtime/ord-guest-1', { method: 'GET' }, env);
    expect(orderRes.status).toBe(401);
    const orderBody = (await orderRes.json()) as { error?: string };
    expect(orderBody.error).toContain('order tracking token required');
  });

  it('rejects unauthenticated walk-in order realtime access without a guest token or customer', async () => {
    const mockDo = {
      idFromName: () => ({} as DurableObjectId),
      get: () => ({ fetch: async () => new Response('ok', { status: 200 }) }),
    };
    const mockDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() {
                return {
                  id: 'ord-walk-in-1',
                  customer_id: null,
                  guest_token_hash: null,
                  tenant_id: 'default',
                };
              },
            };
          },
        };
      },
    };
    const env = {
      ORDER_BROADCASTER: mockDo,
      AURA_DB: mockDb,
    } as unknown as Env;

    const res = await app.request('http://localhost/api/realtime/ord-walk-in-1', { method: 'GET' }, env);

    expect(res.status).toBe(401);
    expect((await res.json() as { error?: string }).error).toContain('staff session required');
  });
});
