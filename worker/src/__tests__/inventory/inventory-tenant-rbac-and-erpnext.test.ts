// @vitest-environment node
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openApiInventoryRouter } from '../../routes/openapi-inventory';
import { inventoryForecastingRouter } from '../../routes/inventory-forecasting';
import { erpnextSyncRoutes } from '../../routes/erpnext-sync';
import { handleErpnextPosRequest } from '../../routes/erpnext-pos';
import { registerIntegrationRoutes } from '../../routes/integrations-router';
import { processErpnextRetryQueue } from '../../routes/cron-handlers/erpnext-sync';
import type { Env } from '../../types/env';
import {
  createSqliteEnv,
  createWorkerSchemaSqlite,
  mintStaffAuthHeader,
} from './sqlite-d1-test-harness';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Inventory multi-tenant isolation, RBAC, pagination, forecasting, and ERPNext boundary checks', () => {
  it('enforces cross-tenant isolation, case-insensitive RBAC, direct stock PATCH rejection, soft-deactivate DELETE, and disjoint pagination', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const authOwnerA = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_a',
        email: 'owner-a@aura.local',
        role: 'OWNER',
        tenantId: 'tenant_a',
      });
      const authManagerA = await mintStaffAuthHeader(sqlite, {
        id: 'usr_mgr_a',
        email: 'mgr-a@aura.local',
        role: 'Manager',
        tenantId: 'tenant_a',
      });
      const authWarehouseA = await mintStaffAuthHeader(sqlite, {
        id: 'usr_wh_a',
        email: 'wh-a@aura.local',
        role: 'WAREHOUSE',
        tenantId: 'tenant_a',
      });
      const authBaristaA = await mintStaffAuthHeader(sqlite, {
        id: 'usr_bar_a',
        email: 'bar-a@aura.local',
        role: 'BARISTA',
        tenantId: 'tenant_a',
      });
      const authOwnerB = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_b',
        email: 'owner-b@aura.local',
        role: 'owner',
        tenantId: 'tenant_b',
      });

      // Seed 3 ingredients in tenant_a and 1 in tenant_b
      const createdIdsA: string[] = [];
      for (const [idx, stock] of [
        [1, 0],
        [2, 10],
        [3, 500],
      ] as const) {
        const res = await openApiInventoryRouter.request(
          '/api/inventory/ingredients',
          {
            method: 'POST',
            headers: {
              Authorization: authOwnerA,
              'Content-Type': 'application/json',
              'X-Tenant-ID': 'tenant_a',
            },
            body: JSON.stringify({
              sku: `SKU-A-0${idx}`,
              name: `Tenant A Item ${idx}`,
              category: 'coffee_beans',
              unit: 'g',
              costPerUnit: 200,
              currentStock: stock,
              minStock: 20,
              maxStock: 1000,
            }),
          },
          env
        );
        expect(res.status).toBe(201);
        createdIdsA.push(((await res.json()) as { data: { id: string } }).data.id);
      }

      const resB = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: {
            Authorization: authOwnerB,
            'Content-Type': 'application/json',
            'X-Tenant-ID': 'tenant_b',
          },
          body: JSON.stringify({
            sku: 'SKU-B-01',
            name: 'Tenant B Secret Item',
            category: 'tea',
            unit: 'g',
            costPerUnit: 500,
            currentStock: 100,
            minStock: 10,
          }),
        },
        env
      );
      expect(resB.status).toBe(201);
      const idB = ((await resB.json()) as { data: { id: string } }).data.id;

      // Cross-tenant read/update/delete denied
      const crossGet = await openApiInventoryRouter.request(
        `/api/inventory/ingredients/${idB}`,
        { headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      expect(crossGet.status).toBe(404);

      const crossHeader = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        { headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_b' } },
        env
      );
      expect(crossHeader.status).toBe(403);

      // Case-insensitive RBAC matrix
      // BARISTA can read ingredients, cannot create ingredients, cannot delete
      const baristaList = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        { headers: { Authorization: authBaristaA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      expect(baristaList.status).toBe(200);

      const baristaCreate = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: authBaristaA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ sku: 'BAR-NOPE', name: 'Nope', unit: 'g', costPerUnit: 100 }),
        },
        env
      );
      expect(baristaCreate.status).toBe(403);

      // WAREHOUSE can post outbound movements, cannot post unbacked inbound adjustments or create ingredients
      const warehouseOutMove = await openApiInventoryRouter.request(
        '/api/inventory/movements',
        {
          method: 'POST',
          headers: { Authorization: authWarehouseA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ ingredientId: createdIdsA[2], type: 'out', quantity: 50, notes: 'Warehouse dispatch' }),
        },
        env
      );
      expect(warehouseOutMove.status).toBe(201);

      const warehouseInMove = await openApiInventoryRouter.request(
        '/api/inventory/movements',
        {
          method: 'POST',
          headers: { Authorization: authWarehouseA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ ingredientId: createdIdsA[2], type: 'in', quantity: 50, notes: 'Unbacked restock' }),
        },
        env
      );
      expect(warehouseInMove.status).toBe(403);

      // Manager can post inbound stock movement
      const managerInMove = await openApiInventoryRouter.request(
        '/api/inventory/movements',
        {
          method: 'POST',
          headers: { Authorization: authManagerA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ ingredientId: createdIdsA[2], type: 'in', quantity: 100, notes: 'Manager restock' }),
        },
        env
      );
      expect(managerInMove.status).toBe(201);

      const warehouseCreateIng = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: authWarehouseA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ sku: 'WH-NOPE', name: 'Nope', unit: 'g', costPerUnit: 100 }),
        },
        env
      );
      expect(warehouseCreateIng.status).toBe(403);

      // Direct stock PATCH rejected with 400 DIRECT_STOCK_MUTATION_FORBIDDEN
      const directStockPatch = await openApiInventoryRouter.request(
        `/api/inventory/ingredients/${createdIdsA[2]}`,
        {
          method: 'PATCH',
          headers: { Authorization: authManagerA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ currentStock: 9999 }),
        },
        env
      );
      expect(directStockPatch.status).toBe(400);
      const directPatchErr = (await directStockPatch.json()) as { code?: string };
      expect(directPatchErr.code).toBe('DIRECT_STOCK_MUTATION_FORBIDDEN');

      // Metadata-only PATCH succeeds without wiping omitted fields or changing stock
      const metaPatch = await openApiInventoryRouter.request(
        `/api/inventory/ingredients/${createdIdsA[2]}`,
        {
          method: 'PATCH',
          headers: { Authorization: authManagerA, 'Content-Type': 'application/json', 'X-Tenant-ID': 'tenant_a' },
          body: JSON.stringify({ minStock: 45 }),
        },
        env
      );
      expect(metaPatch.status).toBe(200);
      const afterMeta = sqlite
        .prepare('SELECT current_stock, min_stock, name FROM ingredients WHERE id = ?')
        .get(createdIdsA[2]) as { current_stock: number; min_stock: number; name: string };
      expect(afterMeta.current_stock).toBe(550);
      expect(afterMeta.min_stock).toBe(45);
      expect(afterMeta.name).toBe('Tenant A Item 3');

      // Pagination: page 1 and page 2 return disjoint slices + accurate meta.total and KPI summary across all 3 items
      const page1Res = await openApiInventoryRouter.request(
        '/api/inventory/ingredients?page=1&limit=2',
        { headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      const page2Res = await openApiInventoryRouter.request(
        '/api/inventory/ingredients?page=2&limit=2',
        { headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      expect(page1Res.status).toBe(200);
      expect(page2Res.status).toBe(200);
      const p1 = (await page1Res.json()) as {
        data: Array<{ id: string }>;
        meta: { total: number; totalPages: number };
        summary: { totalCount: number; lowStockCount: number; outOfStockCount: number; totalValuationVnd: number };
      };
      const p2 = (await page2Res.json()) as {
        data: Array<{ id: string }>;
        meta: { total: number };
      };
      expect(p1.data.length).toBe(2);
      expect(p2.data.length).toBe(1);
      expect(p1.meta.total).toBe(3);
      expect(p1.meta.totalPages).toBe(2);
      const p1Ids = new Set(p1.data.map((i) => i.id));
      expect(p2.data.every((i) => !p1Ids.has(i.id))).toBe(true);
      expect(p1.summary.totalCount).toBe(3);
      expect(p1.summary.outOfStockCount).toBe(1);
      expect(p1.summary.lowStockCount).toBe(1); // stock 10 <= 20 (strictly > 0; outOfStockCount tracks <= 0)
      expect(p1.summary.totalValuationVnd).toBe((0 + 10 + 550) * 200);

      // Soft-deactivate DELETE returns 404 for missing/foreign IDs and deactivates valid item cleanly
      const delForeign = await openApiInventoryRouter.request(
        `/api/inventory/ingredients/${idB}`,
        { method: 'DELETE', headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      expect(delForeign.status).toBe(404);

      const delOk = await openApiInventoryRouter.request(
        `/api/inventory/ingredients/${createdIdsA[0]}`,
        { method: 'DELETE', headers: { Authorization: authOwnerA, 'X-Tenant-ID': 'tenant_a' } },
        env
      );
      expect(delOk.status).toBe(200);
      const deactivated = sqlite
        .prepare('SELECT is_active FROM ingredients WHERE id = ?')
        .get(createdIdsA[0]) as { is_active: number };
      expect(deactivated.is_active).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it('handles forecasting edge cases: zero min_stock, mirrored movement deduplication, 999 DOS on zero depletion, and cross-tenant 403', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const auth = await mintStaffAuthHeader(sqlite, {
        id: 'usr_fc_mgr',
        email: 'fc@aura.local',
        role: 'manager',
        tenantId: 'tenant_fc',
      });
      const now = new Date().toISOString();

      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, sku, name, category, unit, current_stock, min_stock, max_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES
             ('ing_fc_zero_min', 'tenant_fc', 'FC-ZERO-MIN', 'Zero Min Item', 'other', 'g', 50, 0, 100, 100, 1, ?, ?),
             ('ing_fc_dedup',    'tenant_fc', 'FC-DEDUP',    'Mirrored Item', 'coffee_beans', 'g', 140, 20, 500, 300, 1, ?, ?)`
        )
        .run(now, now, now, now);

      sqlite
        .prepare(
          `INSERT INTO inventory_items (id, tenant_id, sku, name, category, unit, current_stock, min_stock, max_stock, cost_per_unit, unit_cost, active, created_at, updated_at)
           VALUES
             ('ing_fc_zero_min', 'tenant_fc', 'FC-ZERO-MIN', 'Zero Min Item', 'raw_materials', 'g', 50, 0, 100, 100, 100, 1, ?, ?),
             ('ing_fc_dedup',    'tenant_fc', 'FC-DEDUP',    'Mirrored Item', 'raw_materials', 'g', 140, 20, 500, 300, 300, 1, ?, ?)`
        )
        .run(now, now, now, now);

      // Same 70g depletion recorded in both canonical stock_movements AND mirrored inventory_transactions (must NOT double-count as 140g)
      sqlite
        .prepare(
          `INSERT INTO stock_movements (id, tenant_id, ingredient_id, type, quantity, reference_id, reference_type, created_at)
           VALUES ('sm_fc_1', 'tenant_fc', 'ing_fc_dedup', 'out', -70, 'ord_fc_1', 'order', ?)`
        )
        .run(now);
      sqlite
        .prepare(
          `INSERT INTO inventory_transactions (id, tenant_id, item_id, type, quantity, previous_stock, new_stock, reference_id, reference_type, created_at)
           VALUES ('itx_fc_1', 'tenant_fc', 'ing_fc_dedup', 'out', -70, 210, 140, 'ord_fc_1', 'order', ?)`
        )
        .run(now);

      // Cross-tenant header denied with 403
      const crossRes = await inventoryForecastingRouter.request(
        '/run-rate',
        { headers: { Authorization: auth, 'X-Tenant-ID': 'other_tenant' } },
        env
      );
      expect(crossRes.status).toBe(403);

      const res = await inventoryForecastingRouter.request(
        '/run-rate',
        { headers: { Authorization: auth, 'X-Tenant-ID': 'tenant_fc' } },
        env
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: Array<{ sku: string; daily_run_rate: number; days_of_supply: number; risk_level: string }>;
      };

      const zeroMin = body.data.find((i) => i.sku === 'FC-ZERO-MIN');
      const dedupItem = body.data.find((i) => i.sku === 'FC-DEDUP');
      expect(zeroMin).toBeDefined();
      expect(zeroMin!.daily_run_rate).toBe(0);
      expect(zeroMin!.days_of_supply).toBe(999);
      expect(zeroMin!.risk_level).toBe('HEALTHY');

      // 70g over 7 days = 10g/day (NOT 20g/day from double counting) -> DOS = 140 / 10 = 14 days
      expect(dedupItem).toBeDefined();
      expect(dedupItem!.daily_run_rate).toBe(10);
      expect(dedupItem!.days_of_supply).toBe(14);
    } finally {
      sqlite.close();
    }
  });

  it('enforces ERPNext tenant credential isolation, Stock Reconciliation sync, 405/501 honesty, fail-closed webhook HMAC, retry queue permanent failure, and local D1 availability', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite, {
        ERPNEXT_URL: 'https://erp-default.example.com',
        ERPNEXT_API_KEY: 'default-key',
        ERPNEXT_API_SECRET: 'default-secret',
        ERPNEXT_WEBHOOK_SECRET: '',
        ERPNEXT_MOCK: 'true',
      } as Partial<Env>);

      const authDefault = await mintStaffAuthHeader(sqlite, {
        id: 'usr_erp_def',
        email: 'erp-def@aura.local',
        role: 'owner',
        tenantId: 'default',
      });
      const authStoreB = await mintStaffAuthHeader(sqlite, {
        id: 'usr_erp_b',
        email: 'erp-b@aura.local',
        role: 'owner',
        tenantId: 'store_b',
      });

      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES
             ('ing_erp_1', 'default', 'SKU-ERP-1', 'ERP Coffee', 'coffee_beans', 'g', 250, 50, 320, 1, ?, ?),
             ('ing_erp_b', 'store_b', 'SKU-ERP-B', 'Store B Bean', 'coffee_beans', 'g', 100, 20, 320, 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO inventory_items (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, unit_cost, active, created_at, updated_at)
           VALUES
             ('ing_erp_1', 'default', 'SKU-ERP-1', 'ERP Coffee', 'raw_materials', 'g', 250, 50, 320, 320, 1, ?, ?),
             ('ing_erp_b', 'store_b', 'SKU-ERP-B', 'Store B Bean', 'raw_materials', 'g', 100, 20, 320, 320, 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO inventory_transactions (id, tenant_id, item_id, type, quantity, previous_stock, new_stock, reference_type, created_at)
           VALUES ('itx_erp_1', 'default', 'ing_erp_1', 'in', 250, 0, 250, 'purchase', ?)`
        )
        .run(now);

      const app = new Hono<{ Bindings: Env }>();
      erpnextSyncRoutes(app);

      // 1. GET /api/erpnext/sync/inventory returns 405 Method Not Allowed
      const getSyncRes = await app.request(
        '/api/erpnext/sync/inventory',
        { method: 'GET', headers: { Authorization: authDefault } },
        env
      );
      expect(getSyncRes.status).toBe(405);

      // 2. Non-default tenant without tenant KV credentials does NOT fall back to default env creds
      const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push({
          url,
          method: init?.method || 'GET',
          body: typeof init?.body === 'string' ? init.body : undefined,
        });
        return new Response(JSON.stringify({ data: { name: 'MAT-RECO-001' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });

      const storeBSyncRes = await app.request(
        '/api/erpnext/sync/inventory',
        { method: 'POST', headers: { Authorization: authStoreB, 'X-Tenant-ID': 'store_b' } },
        env
      );
      expect(storeBSyncRes.status).toBe(200);
      const storeBBody = (await storeBSyncRes.json()) as { mock?: boolean; synced?: number };
      expect(storeBBody.mock).toBe(true);
      expect(storeBBody.synced).toBe(0);
      expect(fetchCalls.length).toBe(0);

      // 3. Default tenant posts Stock Reconciliation (never PUT Bin)
      const defSyncRes = await app.request(
        '/api/erpnext/sync/inventory',
        { method: 'POST', headers: { Authorization: authDefault } },
        env
      );
      expect(defSyncRes.status).toBe(200);
      expect(fetchCalls.length).toBe(1);
      expect(fetchCalls[0].method).toBe('POST');
      expect(fetchCalls[0].url).toContain('/api/resource/Stock%20Reconciliation');
      expect(fetchCalls[0].url).not.toContain('/Bin');

      // 4. Admin manual bulk/single entity sync is honest when tenant credentials are absent
      const { env: envWithoutCredentials } = createSqliteEnv(sqlite, {
        ERPNEXT_WEBHOOK_SECRET: '',
        ERPNEXT_MOCK: 'true',
      } as Partial<Env>);
      const syncAllRes = await app.request(
        '/api/admin/erpnext-sync/sync-all',
        { method: 'POST', headers: { Authorization: authDefault } },
        envWithoutCredentials
      );
      expect(syncAllRes.status).toBe(501);
      const syncAllBody = (await syncAllRes.json()) as { status?: string; entity?: string };
      expect(syncAllBody.status).toBe('not_configured');
      expect(syncAllBody.entity).toBe('all');

      const syncEntityRes = await app.request(
        '/api/admin/erpnext-sync/orders',
        { method: 'POST', headers: { Authorization: authDefault } },
        envWithoutCredentials
      );
      expect(syncEntityRes.status).toBe(501);
      const syncEntityBody = (await syncEntityRes.json()) as { status?: string; entity?: string };
      expect(syncEntityBody.status).toBe('not_configured');
      expect(syncEntityBody.entity).toBe('orders');

      // 5. Webhook fails closed when ERPNEXT_WEBHOOK_SECRET is missing even if ERPNEXT_MOCK='true'
      const webhookRes = await handleErpnextPosRequest(
        new Request('http://localhost/api/erpnext-pos/webhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ doctype: 'Item', docname: 'ITEM-1', action: 'on_update' }),
        }),
        env as unknown as Parameters<typeof handleErpnextPosRequest>[1],
        'default'
      );
      expect(webhookRes.status).toBe(503);

      // 6. Retry queue marks unsupported entity_type permanently 'failed' on first pass
      sqlite
        .prepare(
          `INSERT INTO erpnext_sync_queue (id, tenant_id, entity_type, entity_id, action, payload, status, attempts, created_at)
           VALUES (101, 'default', 'inventory_adjustment', 'adj_1', 'sync', '{}', 'pending', 0, ?)`
        )
        .run(now);
      const retryResult = await processErpnextRetryQueue(env as unknown as Record<string, unknown>, 'default');
      expect(retryResult.failed).toBe(1);
      const qRow = sqlite
        .prepare('SELECT status, error_message FROM erpnext_sync_queue WHERE id = 101')
        .get() as { status: string; error_message: string };
      expect(qRow.status).toBe('failed');
      expect(qRow.error_message).toMatch(/Unsupported/i);

      // 7. Public product availability serves local D1 BOM stock (source: 'local')
      sqlite
        .prepare(
          `INSERT INTO categories (id, tenant_id, name, slug, is_active)
           VALUES ('cat_coffee', 'default', 'Coffee', 'coffee', 1)`
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO products (id, tenant_id, slug, name, category_id, price, is_available, created_at, updated_at)
           VALUES ('prod_avail_1', 'default', 'prod-avail-1', 'Espresso', 'cat_coffee', 35000, 1, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active, created_at, updated_at)
           VALUES ('rcp_avail_1', 'default', 'prod_avail_1', 'prod_avail_1', 'Espresso BOM', 1, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES ('ri_avail_1', 'default', 'rcp_avail_1', 'ing_erp_1', 25, 'g')`
        )
        .run();

      const intApp = new Hono<{ Bindings: Env }>();
      registerIntegrationRoutes(intApp);
      const availRes = await intApp.request('/api/public/products/prod_avail_1/availability', {}, env);
      expect(availRes.status).toBe(200);
      const availBody = (await availRes.json()) as {
        data: { productId: string; available: boolean; stock: number; source: string };
      };
      expect(availBody.data).toEqual({
        productId: 'prod_avail_1',
        available: true,
        stock: 10, // 250g / 25g = 10 servings
        source: 'local',
      });
    } finally {
      sqlite.close();
    }
  });

  it('prevents default-tenant forecasting and ERPNext log cross-tenant leaks on empty sets, filters inactive recipes, supports recipe_ingredients fallback, and enforces cookie auth rules', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const authDefault = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_def_iso',
        email: 'owner-def-iso@aura.local',
        role: 'owner',
        tenantId: 'default',
      });
      const authStoreB = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_b_iso',
        email: 'owner-b-iso@aura.local',
        role: 'owner',
        tenantId: 'store_b',
      });
      const now = '2026-11-23T09:00:00.000Z';

      // 1. Seed inventory_items and ERPNext sync logs ONLY for store_b (default has 0 items and 0 logs)
      sqlite
        .prepare(
          `INSERT INTO inventory_items (id, tenant_id, name, sku, category, unit, current_stock, min_stock, cost_per_unit, created_at, updated_at)
           VALUES ('inv_storeb_only', 'store_b', 'Store B Beans', 'SB-001', 'coffee', 'g', 50, 200, 300, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO erpnext_sync_logs (id, tenant_id, method, endpoint, status, created_at)
           VALUES ('log_storeb_1', 'store_b', 'POST', '/api/resource/POS Invoice', 'synced', ?)`
        )
        .run(now);

      // Default tenant forecasting must return [] and write 0 snapshots (never leak store_b items)
      const fcApp = new Hono<{ Bindings: Env }>();
      fcApp.route('/api/inventory/forecasting', inventoryForecastingRouter);
      const defRunRate = await fcApp.request(
        '/api/inventory/forecasting/run-rate?days=7',
        { headers: { Authorization: authDefault } },
        env
      );
      expect(defRunRate.status).toBe(200);
      expect(((await defRunRate.json()) as { data: unknown[] }).data).toEqual([]);
      const snapCount = sqlite
        .prepare("SELECT COUNT(*) as cnt FROM inventory_forecast_snapshots WHERE tenant_id = 'default'")
        .get() as { cnt: number };
      expect(snapCount.cnt).toBe(0);

      // Default tenant ERPNext status must return 0 logs (never leak store_b's log)
      const erpApp = new Hono<{ Bindings: Env }>();
      erpnextSyncRoutes(erpApp);
      const defStatus = await erpApp.request(
        '/api/admin/erpnext-sync/status',
        { headers: { Authorization: authDefault } },
        env
      );
      expect(defStatus.status).toBe(200);
      const defStatusBody = (await defStatus.json()) as {
        data?: { recentLogs?: unknown[] };
        recentLogs?: unknown[];
      };
      const logs = defStatusBody.data?.recentLogs ?? defStatusBody.recentLogs ?? [];
      expect(logs).toEqual([]);

      // 2. Public availability resolves recipe_ingredients fallback and ignores is_active = 0 recipes
      sqlite
        .prepare(`INSERT INTO categories (id, tenant_id, name, slug, is_active) VALUES ('cat_iso', 'default', 'Tea', 'tea', 1)`)
        .run();
      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, name, sku, category, unit, current_stock, min_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES ('ing_tea_active', 'default', 'Matcha', 'SKU-TEA-ACT', 'tea', 'g', 100, 10, 500, 1, ?, ?),
                  ('ing_tea_inactive', 'default', 'Old Syrup', 'SKU-TEA-OLD', 'syrup', 'ml', 0, 10, 100, 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO products (id, tenant_id, slug, name, category_id, price, is_available, created_at, updated_at)
           VALUES ('prod_ri_fallback', 'default', 'matcha-latte', 'Matcha Latte', 'cat_iso', 55000, 1, ?, ?)`
        )
        .run(now, now);
      // Inactive recipe with 0-stock ingredient must be ignored; active recipe uses recipe_ingredients table
      sqlite
        .prepare(
          `INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active, created_at, updated_at)
           VALUES ('rcp_inactive', 'default', 'prod_ri_fallback', 'prod_ri_fallback', 'Retired Recipe', 0, ?, ?),
                  ('rcp_active_ri', 'default', 'prod_ri_fallback', 'prod_ri_fallback', 'Active Matcha Recipe', 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES ('ri_retired', 'default', 'rcp_inactive', 'ing_tea_inactive', 10, 'ml')`
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO recipe_ingredients (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES ('ring_active', 'default', 'rcp_active_ri', 'ing_tea_active', 20, 'g')`
        )
        .run();

      const intApp = new Hono<{ Bindings: Env }>();
      registerIntegrationRoutes(intApp);
      const riAvailRes = await intApp.request('/api/public/products/prod_ri_fallback/availability', {}, env);
      expect(riAvailRes.status).toBe(200);
      const riAvailBody = (await riAvailRes.json()) as { data: { available: boolean; stock: number; source: string } };
      expect(riAvailBody.data).toMatchObject({ available: true, stock: 5, source: 'local' });

      // 3. PO list supports snake_case supplier_id filter & OpenAPI inventory auth supports Cookie GET while blocking Cookie POST
      const invApp = new Hono<{ Bindings: Env }>();
      invApp.route('/', openApiInventoryRouter);
      sqlite
        .prepare(
          `INSERT INTO suppliers (id, tenant_id, name, is_active, created_at, updated_at)
           VALUES ('sup_b_1', 'store_b', 'Supplier B1', 1, ?, ?),
                  ('sup_b_2', 'store_b', 'Supplier B2', 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_id, status, order_date, subtotal, total, created_at, updated_at)
           VALUES ('po_b_1', 'store_b', 'PO-B-1', 'sup_b_1', 'ordered', '2026-11-23', 1000, 1000, ?, ?),
                  ('po_b_2', 'store_b', 'PO-B-2', 'sup_b_2', 'ordered', '2026-11-23', 2000, 2000, ?, ?)`
        )
        .run(now, now, now, now);

      const poListRes = await invApp.request(
        '/api/inventory/purchase-orders?supplier_id=sup_b_2',
        { headers: { Authorization: authStoreB } },
        env
      );
      expect(poListRes.status).toBe(200);
      const poListBody = (await poListRes.json()) as { data: Array<{ id: string }> };
      expect(poListBody.data.map((o) => o.id)).toEqual(['po_b_2']);

      const rawToken = authStoreB.replace(/^Bearer\s+/i, '');
      const cookieGet = await invApp.request(
        '/api/inventory/ingredients',
        { headers: { Cookie: `access_token=${rawToken}` } },
        env
      );
      expect(cookieGet.status).toBe(200);

      const cookiePost = await invApp.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Cookie: `access_token=${rawToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Blocked Cookie Write', unit: 'g', currentStock: 10, minStock: 1 }),
        },
        env
      );
      expect(cookiePost.status).toBe(403);
    } finally {
      sqlite.close();
    }
  });
});
