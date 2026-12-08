// @vitest-environment node
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  UnitConversionError,
  calculateWeightedAverageCost,
  convertRecipeQuantity,
  convertUnit,
  deductInventoryForOrder,
  restoreInventoryForOrder,
} from '@aura/domain-inventory';
import { openApiInventoryRouter } from '../../routes/openapi-inventory';
import { registerPnlHandlers } from '../../routes/reports-handlers/pnl-handlers';
import { checkInventoryAlerts } from '../../routes/cron-handlers/order-checks';
import type { Env } from '../../types/env';
import {
  createSqliteEnv,
  createWorkerSchemaSqlite,
  mintStaffAuthHeader,
} from './sqlite-d1-test-harness';

describe('Inventory ledger, WAC, CAS atomicity, BOM deduction, P&L COGS, and low-stock cron', () => {
  it('converts compatible F&B units accurately and throws UnitConversionError on mismatched dimensions', () => {
    expect(convertUnit(500, 'g', 'kg')).toBeCloseTo(0.5, 6);
    expect(convertUnit(1.25, 'kg', 'gr')).toBeCloseTo(1250, 6);
    expect(convertUnit(1, 'oz', 'g')).toBeCloseTo(28.3495, 3);
    expect(convertUnit(250, 'ml', 'lít')).toBeCloseTo(0.25, 6);
    expect(convertUnit(1, 'fl_oz', 'ml')).toBeCloseTo(29.5735, 3);
    expect(convertUnit(3, 'ly', 'pcs')).toBe(3);
    expect(convertUnit(2, 'hộp', 'box')).toBe(2);
    expect(convertUnit(2, 'chai', 'bottle')).toBe(2);
    expect(convertRecipeQuantity(25, 'g', 'kg')).toBeCloseTo(0.025, 6);

    expect(() => convertUnit(100, 'g', 'ml')).toThrow(UnitConversionError);
    expect(() => convertUnit(1, 'kg', 'pcs')).toThrow(UnitConversionError);
    expect(() => convertUnit(1, 'hộp', 'chai')).toThrow(UnitConversionError);
  });

  it('computes weighted average cost accurately including zero-stock and negative-stock recovery', () => {
    expect(calculateWeightedAverageCost(1000, 300, 500, 450)).toBe(350);
    expect(calculateWeightedAverageCost(0, 120, 500, 450)).toBe(450);
    expect(calculateWeightedAverageCost(-50, 100, 200, 400)).toBe(400);
  });

  it('enforces dual-table mirror parity, rejects over-deduction atomically, and keeps inventory_transactions CHECK-valid', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const auth = await mintStaffAuthHeader(sqlite, {
        id: 'usr_mgr_1',
        email: 'mgr1@aura.local',
        role: 'manager',
        tenantId: 'default',
      });

      const createRes = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sku: 'COF-ATOM-01',
            name: 'Arabica Atomic',
            category: 'coffee_beans',
            unit: 'g',
            costPerUnit: 300,
            currentStock: 100,
            minStock: 20,
            maxStock: 500,
          }),
        },
        env
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { data: { id: string } };
      const ingredientId = created.data.id;

      // Mirror row exists with matching stock and cost
      const invBefore = sqlite
        .prepare('SELECT current_stock, cost_per_unit FROM inventory_items WHERE id = ?')
        .get(ingredientId) as { current_stock: number; cost_per_unit: number };
      expect(invBefore.current_stock).toBe(100);
      expect(invBefore.cost_per_unit).toBe(300);

      // Valid deduction mirrors cleanly across both tables
      const okMove = await openApiInventoryRouter.request(
        '/api/inventory/movements',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ingredientId,
            type: 'out',
            quantity: 40,
            notes: 'Barista usage',
          }),
        },
        env
      );
      expect(okMove.status).toBe(201);

      const ingAfterOk = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get(ingredientId) as { current_stock: number };
      const invAfterOk = sqlite
        .prepare('SELECT current_stock FROM inventory_items WHERE id = ?')
        .get(ingredientId) as { current_stock: number };
      expect(ingAfterOk.current_stock).toBe(60);
      expect(invAfterOk.current_stock).toBe(60);

      // Concurrent over-deduction: two parallel 40g deductions against 60g stock -> exactly one succeeds, one returns 409, zero partial writes
      const makeMoveReq = () =>
        openApiInventoryRouter.request(
          '/api/inventory/movements',
          {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ingredientId,
              type: 'out',
              quantity: 40,
              notes: 'Concurrent pull',
            }),
          },
          env
        );

      const [r1, r2] = await Promise.all([makeMoveReq(), makeMoveReq()]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 400]);

      const ingFinal = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get(ingredientId) as { current_stock: number };
      const invFinal = sqlite
        .prepare('SELECT current_stock FROM inventory_items WHERE id = ?')
        .get(ingredientId) as { current_stock: number };
      expect(ingFinal.current_stock).toBe(20);
      expect(invFinal.current_stock).toBe(20);

      // Stock movement and inventory transaction counts match exactly (2 successful out movements)
      const smCount = (
        sqlite
          .prepare("SELECT COUNT(*) AS cnt FROM stock_movements WHERE ingredient_id = ? AND type = 'out'")
          .get(ingredientId) as { cnt: number }
      ).cnt;
      const itxCount = (
        sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM inventory_transactions WHERE item_id = ?')
          .get(ingredientId) as { cnt: number }
      ).cnt;
      expect(smCount).toBe(2);
      expect(itxCount).toBe(2);
    } finally {
      sqlite.close();
    }
  });

  it('enforces PO draft guard, WAC recalculation, partial-to-full decimal receipt, idempotent receiptKey, CAS over-receive, and PATCH financial fields', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const auth = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_po',
        email: 'owner-po@aura.local',
        role: 'owner',
        tenantId: 'default',
      });

      const supRes = await openApiInventoryRouter.request(
        '/api/inventory/suppliers',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Viva Star Coffee Vietnam',
            contactName: 'Supply Desk',
            phone: '19002079',
            paymentTerms: 'NET15',
          }),
        },
        env
      );
      expect(supRes.status).toBe(201);
      const supplierId = ((await supRes.json()) as { data: { id: string } }).data.id;

      const ingRes = await openApiInventoryRouter.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sku: 'COF-WAC-01',
            name: 'Viva Star Robusta',
            category: 'coffee_beans',
            unit: 'g',
            costPerUnit: 300,
            currentStock: 1000,
            minStock: 200,
            maxStock: 5000,
            supplierId,
          }),
        },
        env
      );
      expect(ingRes.status).toBe(201);
      const ingredientId = ((await ingRes.json()) as { data: { id: string } }).data.id;

      // Create PO in draft with decimal-friendly quantity 500.5
      const poRes = await openApiInventoryRouter.request(
        '/api/inventory/purchase-orders',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            supplierId,
            items: [{ ingredientId, quantity: 500, unitCost: 450 }],
            shipping: 25000,
            tax: 15000,
            expectedDate: '2026-12-01',
            notes: 'Monthly coffee roast',
          }),
        },
        env
      );
      expect(poRes.status).toBe(201);
      const poId = ((await poRes.json()) as { data: { id: string } }).data.id;

      // Draft PO cannot be received directly (must be approved/ordered first)
      const draftReceiveRes = await openApiInventoryRouter.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: [{ ingredientId, receivedQuantity: 100 }] }),
        },
        env
      );
      expect(draftReceiveRes.status).toBe(409);

      // PATCH PO to ordered and update shipping/tax/expected_delivery_date
      const patchPoRes = await openApiInventoryRouter.request(
        `/api/inventory/purchase-orders/${poId}`,
        {
          method: 'PATCH',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'ordered',
            shipping: 30000,
            tax: 20000,
            expectedDeliveryDate: '2026-12-05',
          }),
        },
        env
      );
      expect(patchPoRes.status).toBe(200);
      const poAfterPatch = sqlite
        .prepare('SELECT status, shipping, tax, expected_delivery_date, subtotal, total FROM purchase_orders WHERE id = ?')
        .get(poId) as {
        status: string;
        shipping: number;
        tax: number;
        expected_delivery_date: string;
        subtotal: number;
        total: number;
      };
      expect(poAfterPatch.status).toBe('ordered');
      expect(poAfterPatch.shipping).toBe(30000);
      expect(poAfterPatch.tax).toBe(20000);
      expect(poAfterPatch.expected_delivery_date).toBe('2026-12-05');
      expect(poAfterPatch.total).toBe(poAfterPatch.subtotal + 30000 + 20000);

      // Partial decimal receipt with idempotency key (200.5g @ 450)
      const partialRes = await openApiInventoryRouter.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            receiptKey: 'rcpt-batch-1',
            items: [{ ingredientId, receivedQuantity: 200.5 }],
          }),
        },
        env
      );
      expect(partialRes.status).toBe(200);
      const partialJson = (await partialRes.json()) as { data: { status: string } };
      expect(partialJson.data.status).toBe('partially_received');

      // Replaying the exact same receiptKey is idempotent (no duplicate stock increase)
      const replayRes = await openApiInventoryRouter.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            receiptKey: 'rcpt-batch-1',
            items: [{ ingredientId, receivedQuantity: 200.5 }],
          }),
        },
        env
      );
      expect(replayRes.status).toBe(200);
      const stockAfterReplay = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get(ingredientId) as { current_stock: number };
      expect(stockAfterReplay.current_stock).toBeCloseTo(1200.5, 4);

      // Concurrent final receipts of remaining 299.5g: exactly one succeeds -> status 'received', one gets 409
      const makeFinalReceive = (key: string) =>
        openApiInventoryRouter.request(
          `/api/inventory/purchase-orders/${poId}/receive`,
          {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              receiptKey: key,
              items: [{ ingredientId, receivedQuantity: 299.5 }],
            }),
          },
          env
        );
      const [fin1, fin2] = await Promise.all([
        makeFinalReceive('rcpt-final-a'),
        makeFinalReceive('rcpt-final-b'),
      ]);
      expect([fin1.status, fin2.status].sort((a, b) => a - b)).toEqual([200, 409]);

      // Final stock = 1500g, WAC = (1000*300 + 500*450) / 1500 = 350 across both ingredients & inventory_items
      const ingFinal = sqlite
        .prepare('SELECT current_stock, cost_per_unit FROM ingredients WHERE id = ?')
        .get(ingredientId) as { current_stock: number; cost_per_unit: number };
      const invFinal = sqlite
        .prepare('SELECT current_stock, cost_per_unit, unit_cost FROM inventory_items WHERE id = ?')
        .get(ingredientId) as { current_stock: number; cost_per_unit: number; unit_cost: number };
      const poFinal = sqlite
        .prepare('SELECT status FROM purchase_orders WHERE id = ?')
        .get(poId) as { status: string };

      expect(poFinal.status).toBe('received');
      expect(ingFinal.current_stock).toBeCloseTo(1500, 4);
      expect(invFinal.current_stock).toBeCloseTo(1500, 4);
      expect(ingFinal.cost_per_unit).toBeCloseTo(350, 2);
      expect(invFinal.cost_per_unit).toBeCloseTo(350, 2);
      expect(invFinal.unit_cost).toBeCloseTo(350, 2);
    } finally {
      sqlite.close();
    }
  });

  it('deducts multi-line orders sharing an ingredient without collision, restores pre-prep cancel, and logs waste once on post-prep cancel', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const now = new Date().toISOString();

      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES
             ('ing_bean_bom', 'default', 'SKU-BEAN-BOM', 'Coffee Bean', 'coffee_beans', 'g', 500, 50, 320, 1, ?, ?),
             ('ing_milk_bom', 'default', 'SKU-MILK-BOM', 'Fresh Milk', 'dairy', 'ml', 1000, 100, 35, 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO inventory_items (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, unit_cost, active, created_at, updated_at)
           VALUES
             ('ing_bean_bom', 'default', 'SKU-BEAN-BOM', 'Coffee Bean', 'raw_materials', 'g', 500, 50, 320, 320, 1, ?, ?),
             ('ing_milk_bom', 'default', 'SKU-MILK-BOM', 'Fresh Milk', 'raw_materials', 'ml', 1000, 100, 35, 35, 1, ?, ?)`
        )
        .run(now, now, now, now);

      sqlite
        .prepare(
          `INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active, created_at, updated_at)
           VALUES
             ('rcp_latte_t', 'default', 'prod_latte', 'prod_latte', 'Latte', 1, ?, ?),
             ('rcp_capp_t', 'default', 'prod_capp', 'prod_capp', 'Cappuccino', 1, ?, ?)`
        )
        .run(now, now, now, now);
      sqlite
        .prepare(
          `INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES
             ('ri_latte_1', 'default', 'rcp_latte_t', 'ing_bean_bom', 18, 'g'),
             ('ri_latte_2', 'default', 'rcp_latte_t', 'ing_milk_bom', 150, 'ml'),
             ('ri_capp_1', 'default', 'rcp_capp_t', 'ing_bean_bom', 20, 'g'),
             ('ri_capp_2', 'default', 'rcp_capp_t', 'ing_milk_bom', 100, 'ml')`
        )
        .run();

      // Order 1: two products sharing both ing_bean_bom (18*2 + 20*1 = 56g) and ing_milk_bom (150*2 + 100*1 = 400ml)
      sqlite
        .prepare(
          `INSERT INTO orders (id, tenant_id, order_number, items, customer_name, customer_phone, payment_method, status, payment_status, subtotal, total, created_at, updated_at)
           VALUES ('ord_multi_1', 'default', 'ORD-M1', '[]', 'Test Guest', '0900000001', 'cash', 'pending', 'paid', 120000, 120000, ?, ?)`
        )
        .run(now, now);

      await deductInventoryForOrder(
        env,
        'ord_multi_1',
        [
          { product_id: 'prod_latte', quantity: 2, name: 'Latte' },
          { product_id: 'prod_capp', quantity: 1, name: 'Cappuccino' },
        ],
        'default'
      );

      // Re-running deduction for same order is idempotent
      await deductInventoryForOrder(
        env,
        'ord_multi_1',
        [
          { product_id: 'prod_latte', quantity: 2, name: 'Latte' },
          { product_id: 'prod_capp', quantity: 1, name: 'Cappuccino' },
        ],
        'default'
      );

      const beanAfterDeduct = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get('ing_bean_bom') as { current_stock: number };
      const milkAfterDeduct = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get('ing_milk_bom') as { current_stock: number };
      expect(beanAfterDeduct.current_stock).toBe(444);
      expect(milkAfterDeduct.current_stock).toBe(600);

      // Pre-prep cancel restores full 56g + 400ml stock idempotently
      await restoreInventoryForOrder(env, 'ord_multi_1', 'default', 'pending');
      await restoreInventoryForOrder(env, 'ord_multi_1', 'default', 'pending');

      const beanAfterRestore = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get('ing_bean_bom') as { current_stock: number };
      const milkAfterRestore = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get('ing_milk_bom') as { current_stock: number };
      expect(beanAfterRestore.current_stock).toBe(500);
      expect(milkAfterRestore.current_stock).toBe(1000);

      // Order 2: post-prep cancel ('preparing') does NOT return spoiled stock, logs waste movement exactly once
      sqlite
        .prepare(
          `INSERT INTO orders (id, tenant_id, order_number, items, customer_name, customer_phone, payment_method, status, payment_status, subtotal, total, created_at, updated_at)
           VALUES ('ord_spoil_2', 'default', 'ORD-S2', '[]', 'Test Guest', '0900000002', 'cash', 'preparing', 'paid', 50000, 50000, ?, ?)`
        )
        .run(now, now);
      await deductInventoryForOrder(
        env,
        'ord_spoil_2',
        [{ product_id: 'prod_latte', quantity: 1, name: 'Latte' }],
        'default'
      );
      await restoreInventoryForOrder(env, 'ord_spoil_2', 'default', 'preparing');
      await restoreInventoryForOrder(env, 'ord_spoil_2', 'default', 'preparing');

      const beanAfterSpoil = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get('ing_bean_bom') as { current_stock: number };
      expect(beanAfterSpoil.current_stock).toBe(482);

      const wasteRows = sqlite
        .prepare(
          "SELECT ingredient_id, quantity FROM stock_movements WHERE reference_id = 'ord_spoil_2' AND type = 'waste' ORDER BY ingredient_id"
        )
        .all() as Array<{ ingredient_id: string; quantity: number }>;
      expect(wasteRows).toEqual([
        { ingredient_id: 'ing_bean_bom', quantity: -18 },
        { ingredient_id: 'ing_milk_bom', quantity: -150 },
      ]);
    } finally {
      sqlite.close();
    }
  });

  it('computes accurate VND P&L BOM COGS + waste and triggers tenant-scoped low-stock cron alerts', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const auth = await mintStaffAuthHeader(sqlite, {
        id: 'usr_pnl_owner',
        email: 'pnl@aura.local',
        role: 'owner',
        tenantId: 'default',
      });

      const ts = '2026-11-20T05:00:00.000Z'; // 12:00 ICT on 2026-11-20
      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES
             ('ing_pnl_coffee', 'default', 'PNL-COF', 'Coffee', 'coffee_beans', 'g', 100, 200, 320, 1, ?, ?),
             ('ing_pnl_milk',   'default', 'PNL-MLK', 'Milk',   'dairy',        'ml', 500, 100, 35,  1, ?, ?),
             ('ing_other_low',  'store_b', 'OTH-COF', 'Other',  'coffee_beans', 'g', 10,  200, 320, 1, ?, ?)`
        )
        .run(ts, ts, ts, ts, ts, ts);

      sqlite
        .prepare(
          `INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active, created_at, updated_at)
           VALUES ('rcp_pnl_1', 'default', 'tc004', 'tc004', 'Bạc Xỉu', 1, ?, ?)`
        )
        .run(ts, ts);
      sqlite
        .prepare(
          `INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES
             ('ri_pnl_1', 'default', 'rcp_pnl_1', 'ing_pnl_coffee', 20, 'g'),
             ('ri_pnl_2', 'default', 'rcp_pnl_1', 'ing_pnl_milk', 100, 'ml')`
        )
        .run();

      // Paid order for 2 cups of tc004 @ 45,000 VND = 90,000 VND revenue; BOM COGS = 2 * (20*320 + 100*35) = 2 * 9,900 = 19,800 VND
      sqlite
        .prepare(
          `INSERT INTO categories (id, tenant_id, name, slug, is_active)
           VALUES ('cat_coffee', 'default', 'Coffee', 'coffee', 1)`
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO products (id, tenant_id, slug, name, category_id, price, is_available, created_at, updated_at)
           VALUES ('tc004', 'default', 'bac-xiu-pnl', 'Bạc Xỉu', 'cat_coffee', 45000, 1, ?, ?)`
        )
        .run(ts, ts);
      sqlite
        .prepare(
          `INSERT INTO orders (id, tenant_id, order_number, items, customer_name, customer_phone, payment_method, status, payment_status, subtotal, discount, total, created_at, updated_at)
           VALUES ('ord_pnl_1', 'default', 'ORD-PNL-1', '[]', 'P&L Guest', '0900000003', 'cash', 'completed', 'paid', 90000, 0, 90000, ?, ?)`
        )
        .run(ts, ts);
      sqlite
        .prepare(
          `INSERT INTO order_items (id, tenant_id, order_id, product_id, quantity, subtotal, created_at, updated_at)
           VALUES ('oi_pnl_1', 'default', 'ord_pnl_1', 'tc004', 2, 90000, ?, ?)`
        )
        .run(ts, ts);
      // Run real BOM deduction for ord_pnl_1 and align its timestamp to the P&L date window
      await deductInventoryForOrder(
        env,
        'ord_pnl_1',
        [{ product_id: 'tc004', quantity: 2 }],
        'default'
      );
      sqlite
        .prepare("UPDATE stock_movements SET created_at = ? WHERE reference_id = 'ord_pnl_1'")
        .run(ts);
      sqlite
        .prepare("UPDATE inventory_transactions SET created_at = ? WHERE reference_id = 'ord_pnl_1'")
        .run(ts);
      // Waste movement: 10g coffee @ 320 = 3,200 VND
      sqlite
        .prepare(
          `INSERT INTO stock_movements (id, tenant_id, ingredient_id, type, quantity, unit_cost, reference_type, notes, created_at)
           VALUES ('sm_waste_pnl', 'default', 'ing_pnl_coffee', 'waste', -10, 320, 'waste', 'Spilled shot', ?)`
        )
        .run(ts);

      const pnlApp = new Hono<{ Bindings: Env }>();
      registerPnlHandlers(pnlApp);
      const pnlRes = await pnlApp.request(
        '/pnl?from=2026-11-20&to=2026-11-20',
        { headers: { Authorization: auth } },
        env
      );
      expect(pnlRes.status).toBe(200);
      const pnlBody = (await pnlRes.json()) as {
        data: { totals: { net_revenue: number; cogs: number; waste_cost: number; gross_profit: number } };
      };
      expect(pnlBody.data.totals.net_revenue).toBe(90000);
      expect(pnlBody.data.totals.cogs).toBe(19800);
      expect(pnlBody.data.totals.waste_cost).toBe(3200);
      expect(pnlBody.data.totals.gross_profit).toBe(90000 - 19800 - 3200);

      // Low-stock cron alert scoped strictly to 'default' flags ing_pnl_coffee (100 <= 200), ignoring store_b's ing_other_low
      const alertCountDefault = await checkInventoryAlerts(
        env as unknown as Record<string, unknown>,
        'default'
      );
      expect(alertCountDefault).toBe(1);

      const alertCountStoreB = await checkInventoryAlerts(
        env as unknown as Record<string, unknown>,
        'store_b'
      );
      expect(alertCountStoreB).toBe(1);
    } finally {
      sqlite.close();
    }
  });

  it('keeps inventory_mutation_guards zero-row on successful writes, handles idempotent retries on received POs, rejects duplicate SKUs with 409, and avoids double-counting cancelled order COGS/waste', async () => {
    const sqlite = createWorkerSchemaSqlite();
    try {
      const { env } = createSqliteEnv(sqlite);
      const auth = await mintStaffAuthHeader(sqlite, {
        id: 'usr_owner_audit',
        email: 'owner-audit@aura.local',
        role: 'owner',
        tenantId: 'default',
      });
      const app = new Hono<{ Bindings: Env }>();
      app.route('/', openApiInventoryRouter);

      // 1. Create ingredient + verify duplicate SKU returns 409
      const create1 = await app.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Robusta Roast',
            sku: 'SKU-ROBUSTA-01',
            unit: 'kg',
            currentStock: 10,
            minStock: 2,
            costPerUnit: 200000,
          }),
        },
        env
      );
      expect(create1.status).toBe(201);
      const ing1 = ((await create1.json()) as { data: { id: string } }).data;

      const dupSku = await app.request(
        '/api/inventory/ingredients',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Duplicate SKU Item',
            sku: 'SKU-ROBUSTA-01',
            unit: 'kg',
            currentStock: 5,
            minStock: 1,
            costPerUnit: 150000,
          }),
        },
        env
      );
      expect(dupSku.status).toBe(409);

      // 2. Create PO and perform two partial receipts -> SQL status transitions to 'received' with exact SQL WAC
      const now = '2026-11-21T08:00:00.000Z';
      sqlite
        .prepare(
          `INSERT INTO suppliers (id, tenant_id, name, is_active, created_at, updated_at)
           VALUES ('sup_viva_audit', 'default', 'Viva Star Coffee', 1, ?, ?)`
        )
        .run(now, now);

      const poCreate = await app.request(
        '/api/inventory/purchase-orders',
        {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            supplierId: 'sup_viva_audit',
            items: [{ ingredientId: ing1.id, quantity: 10, unitCost: 260000 }],
          }),
        },
        env
      );
      expect(poCreate.status).toBe(201);
      const poId = ((await poCreate.json()) as { data: { id: string } }).data.id;

      // Transition draft -> ordered
      const orderRes = await app.request(
        `/api/inventory/purchase-orders/${poId}`,
        {
          method: 'PATCH',
          headers: { Authorization: auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'ordered' }),
        },
        env
      );
      expect(orderRes.status).toBe(200);

      // Partial receipt 1: 5 kg @ 260,000 => stock 15, WAC = (10*200000 + 5*260000)/15 = 220,000
      const rcv1 = await app.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'grn-partial-1',
          },
          body: JSON.stringify({
            items: [{ ingredientId: ing1.id, receivedQuantity: 5, unitCost: 260000 }],
          }),
        },
        env
      );
      expect(rcv1.status).toBe(200);
      expect(((await rcv1.json()) as { data: { status: string } }).data.status).toBe('partially_received');

      // Partial receipt 2: remaining 5 kg @ 300,000 => stock 20, WAC = (15*220000 + 5*300000)/20 = 240,000, status = 'received'
      const rcv2 = await app.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'grn-partial-2',
          },
          body: JSON.stringify({
            items: [{ ingredientId: ing1.id, receivedQuantity: 5, unitCost: 300000 }],
          }),
        },
        env
      );
      expect(rcv2.status).toBe(200);
      expect(((await rcv2.json()) as { data: { status: string } }).data.status).toBe('received');

      const ingAfterRcv = sqlite
        .prepare('SELECT current_stock, cost_per_unit FROM ingredients WHERE id = ?')
        .get(ing1.id) as { current_stock: number; cost_per_unit: number };
      const invAfterRcv = sqlite
        .prepare('SELECT current_stock, cost_per_unit, unit_cost FROM inventory_items WHERE id = ?')
        .get(ing1.id) as { current_stock: number; cost_per_unit: number; unit_cost: number };
      expect(ingAfterRcv.current_stock).toBe(20);
      expect(ingAfterRcv.cost_per_unit).toBe(240000);
      expect(invAfterRcv.current_stock).toBe(20);
      expect(invAfterRcv.cost_per_unit).toBe(240000);
      expect(invAfterRcv.unit_cost).toBe(240000);

      // Idempotent retry on ALREADY RECEIVED PO with same Idempotency-Key returns 200 idempotent: true without double-stocking
      const rcv2Retry = await app.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'grn-partial-2',
          },
          body: JSON.stringify({
            items: [{ ingredientId: ing1.id, receivedQuantity: 5, unitCost: 300000 }],
          }),
        },
        env
      );
      expect(rcv2Retry.status).toBe(200);
      const rcv2RetryBody = (await rcv2Retry.json()) as { idempotent?: boolean; data?: { status?: string } };
      expect(rcv2RetryBody.idempotent).toBe(true);
      expect(rcv2RetryBody.data?.status).toBe('received');
      const ingAfterRetry = sqlite
        .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
        .get(ing1.id) as { current_stock: number };
      expect(ingAfterRetry.current_stock).toBe(20);

      // Different key on already received PO returns 409
      const rcvNewKey = await app.request(
        `/api/inventory/purchase-orders/${poId}/receive`,
        {
          method: 'POST',
          headers: {
            Authorization: auth,
            'Content-Type': 'application/json',
            'Idempotency-Key': 'grn-partial-3-extra',
          },
          body: JSON.stringify({
            items: [{ ingredientId: ing1.id, receivedQuantity: 1, unitCost: 300000 }],
          }),
        },
        env
      );
      expect(rcvNewKey.status).toBe(409);

      // Zero-bloat CAS guard table must hold 0 rows after all successful writes
      const guardRows = sqlite.prepare('SELECT COUNT(*) as cnt FROM inventory_mutation_guards').get() as { cnt: number };
      expect(guardRows.cnt).toBe(0);

      // 3. allowNegative parity between ingredients and inventory_items on order deduction
      sqlite
        .prepare(
          `INSERT INTO ingredients (id, tenant_id, name, sku, category, unit, current_stock, min_stock, cost_per_unit, is_active, created_at, updated_at)
           VALUES ('ing_neg', 'default', 'Oat Milk', 'SKU-OAT-NEG', 'milk', 'ml', 100, 200, 100, 1, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO inventory_items (id, tenant_id, name, sku, category, unit, current_stock, min_stock, cost_per_unit, unit_cost, created_at, updated_at)
           VALUES ('ing_neg', 'default', 'Oat Milk', 'SKU-OAT-NEG', 'milk', 'ml', 100, 200, 100, 100, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO categories (id, tenant_id, name, slug, is_active) VALUES ('cat_neg', 'default', 'Milk', 'milk', 1)`
        )
        .run();
      sqlite
        .prepare(
          `INSERT INTO products (id, tenant_id, slug, name, category_id, price, is_available, created_at, updated_at)
           VALUES ('prod_neg', 'default', 'oat-latte', 'Oat Latte', 'cat_neg', 50000, 1, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active, created_at, updated_at)
           VALUES ('rcp_neg', 'default', 'prod_neg', 'prod_neg', 'Oat Latte BOM', 1, ?, ?)`
        )
        .run(now, now);
      sqlite
        .prepare(
          `INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
           VALUES ('ri_neg', 'default', 'rcp_neg', 'ing_neg', 150, 'ml')`
        )
        .run();

      await deductInventoryForOrder(env, 'ord_neg_1', [{ product_id: 'prod_neg', quantity: 1 }], 'default');
      const ingNegAfter = sqlite.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get('ing_neg') as { current_stock: number };
      const invNegAfter = sqlite.prepare('SELECT current_stock FROM inventory_items WHERE id = ?').get('ing_neg') as { current_stock: number };
      expect(ingNegAfter.current_stock).toBe(-50);
      expect(invNegAfter.current_stock).toBe(-50);

      // 4. P&L cancel parity: pre-prep cancel zeroes out COGS (without falling back to inventory_transactions),
      //    and post-prep cancel spoilage is counted once in waste_cost (not double-counted in COGS + waste_cost)
      const dayTs = '2026-11-22T10:00:00.000Z';
      sqlite
        .prepare(
          `INSERT INTO orders (id, tenant_id, order_number, items, customer_name, customer_phone, payment_method, status, payment_status, subtotal, discount, total, created_at, updated_at)
           VALUES ('ord_cancel_pre', 'default', 'ORD-C-PRE', '[]', 'Guest', '0900000010', 'cash', 'pending', 'paid', 50000, 0, 50000, ?, ?),
                  ('ord_cancel_post', 'default', 'ORD-C-POST', '[]', 'Guest', '0900000011', 'cash', 'preparing', 'paid', 50000, 0, 50000, ?, ?)`
        )
        .run(dayTs, dayTs, dayTs, dayTs);
      await deductInventoryForOrder(env, 'ord_cancel_pre', [{ product_id: 'prod_neg', quantity: 1 }], 'default');
      sqlite.prepare("UPDATE orders SET status = 'cancelled', payment_status = 'refunded' WHERE id = 'ord_cancel_pre'").run();
      await restoreInventoryForOrder(env, 'ord_cancel_pre', 'default', 'pending');

      await deductInventoryForOrder(env, 'ord_cancel_post', [{ product_id: 'prod_neg', quantity: 1 }], 'default');
      sqlite.prepare("UPDATE orders SET status = 'cancelled', payment_status = 'refunded' WHERE id = 'ord_cancel_post'").run();
      await restoreInventoryForOrder(env, 'ord_cancel_post', 'default', 'preparing');
      sqlite
        .prepare("UPDATE stock_movements SET created_at = ? WHERE reference_id IN ('ord_cancel_pre', 'ord_cancel_post')")
        .run(dayTs);
      sqlite
        .prepare("UPDATE inventory_transactions SET created_at = ? WHERE reference_id IN ('ord_cancel_pre', 'ord_cancel_post')")
        .run(dayTs);

      const pnlApp = new Hono<{ Bindings: Env }>();
      registerPnlHandlers(pnlApp);
      const cancelPnlRes = await pnlApp.request(
        '/pnl?from=2026-11-22&to=2026-11-22',
        { headers: { Authorization: auth } },
        env
      );
      expect(cancelPnlRes.status).toBe(200);
      const cancelPnl = (await cancelPnlRes.json()) as {
        data: { totals: { cogs: number; waste_cost: number } };
      };
      // Pre-prep order restored (15,000 - 15,000 = 0); post-prep order moved from COGS to waste_cost (15,000)
      expect(cancelPnl.data.totals.cogs).toBe(0);
      expect(cancelPnl.data.totals.waste_cost).toBe(15000);
    } finally {
      sqlite.close();
    }
  });
});
