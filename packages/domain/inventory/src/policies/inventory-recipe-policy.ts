/**
 * Canonical Inventory / Recipe (BOM) Policy
 * Single Authoritative Policy for Recipe resolution, BOM consumption, deterministic stock deduction, and cost/margin computation.
 * Invariants: Products remain Catalog master; Never trust client quantities/costs; Stock deduction is idempotent.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { convertRecipeQuantity } from './unit-conversion';
import {
  buildStockGuardStmt,
  getTableColumns,
  isCasConflictError,
  isSchemaCompatError,
  isUniqueConstraintError,
  type CanonicalD1Database,
} from './canonical-ledger';

export { convertRecipeQuantity, convertUnit, normalizeUnit, UnitConversionError } from './unit-conversion';

export interface CanonicalRecipeComponent {
  ingredientId: string;
  ingredientName?: string;
  quantity: number;
  unit: string;
  /** Unit the ingredient's stock is counted in; absent when the ingredient row has none. */
  stockUnit?: string;
  costPerUnit: number;
}

export interface CanonicalRecipe {
  id: string;
  productId: string;
  name?: string | null;
  instructions?: string | null;
  components: CanonicalRecipeComponent[];
  unitCost: number;
}

export interface OrderConsumptionCalculation {
  depletions: Array<{
    productId?: string;
    productIds?: string[];
    ingredientId: string;
    ingredientName?: string;
    unit: string;
    quantity: number;
    unitCost: number;
    totalCost: number;
  }>;
  coveredProductIds?: string[];
  totalCost: number;
  realizedRevenue: number;
  grossMargin: number;
  grossMarginPercent: number;
}

export interface StockDeductionResult {
  ok: boolean;
  alreadyDeducted: boolean;
  depletions: OrderConsumptionCalculation['depletions'];
  coveredProductIds?: string[];
  error?: string;
  insufficientIngredients?: Array<{ ingredientId: string; needed: number; available: number }>;
}

export async function getCanonicalRecipe(
  db: D1Database,
  productId: string,
  tenantId?: string
): Promise<CanonicalRecipe | null> {
  const rawTenant = tenantId && tenantId.trim() ? tenantId.trim() : '';
  const isWildcard = rawTenant === '*' || rawTenant.toLowerCase() === 'hq';
  let effectiveTenant = rawTenant && !isWildcard ? rawTenant : 'default';
  let recipe: any = null;
  let isActiveColumnMissing = false;
  if (isWildcard) {
    try {
      recipe = await db.prepare(
        'SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ? AND is_active = 1 LIMIT 1'
      ).bind(productId).first<any>();
    } catch (err) {
      if (isSchemaCompatError(err)) isActiveColumnMissing = true;
      recipe = await db.prepare(
        'SELECT id, product_id, name, instructions FROM recipes WHERE product_id = ? AND is_active = 1 LIMIT 1'
      ).bind(productId).first<any>().catch(() => null);
    }
  } else {
    try {
      recipe = await db.prepare(
        "SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ? AND is_active = 1 AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) LIMIT 1"
      ).bind(productId, effectiveTenant).first<any>();
    } catch (err) {
      if (isSchemaCompatError(err)) isActiveColumnMissing = true;
    }
    if (!recipe && effectiveTenant === 'default') {
      try {
        recipe = await db.prepare(
          'SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ? AND is_active = 1 LIMIT 1'
        ).bind(productId).first<any>();
      } catch (err) {
        if (isSchemaCompatError(err)) isActiveColumnMissing = true;
        try {
          recipe = await db.prepare(
            'SELECT id, product_id, name, instructions FROM recipes WHERE product_id = ? AND is_active = 1 LIMIT 1'
          ).bind(productId).first<any>();
        } catch (err2) {
          if (isSchemaCompatError(err2)) isActiveColumnMissing = true;
        }
      }
    }
  }
  if (!recipe && isActiveColumnMissing) {
    try {
      const inactiveRecipe = await db.prepare(
        "SELECT COUNT(*) as cnt FROM recipes WHERE product_id = ? AND is_active = 0 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(productId, effectiveTenant).first<{ cnt?: number }>();
      if (Number(inactiveRecipe?.cnt || 0) > 0) return null;
    } catch {
      // is_active column absent in legacy minimal schema
    }
    try {
      recipe = await db.prepare(
        "SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      ).bind(productId, effectiveTenant).first<any>();
    } catch {
      if (effectiveTenant === 'default' || isWildcard) {
        try {
          recipe = await db.prepare(
            'SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ? LIMIT 1'
          ).bind(productId).first<any>();
        } catch {
          recipe = await db.prepare(
            'SELECT id, product_id, name, instructions FROM recipes WHERE product_id = ? LIMIT 1'
          ).bind(productId).first<any>();
        }
      }
    }
  }

  if (!recipe) return null;
  if ('tenant_id' in recipe && recipe.tenant_id !== undefined) {
    const rawRecTenant = recipe.tenant_id && String(recipe.tenant_id).trim() ? String(recipe.tenant_id).trim() : 'default';
    const recTenant = rawRecTenant === '*' || rawRecTenant.toLowerCase() === 'hq' ? 'default' : rawRecTenant;
    if (!isWildcard && recTenant !== effectiveTenant) return null;
    effectiveTenant = recTenant;
  }

  let rows: { results: any[] };
  try {
    rows = await db.prepare(
      `SELECT ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
       FROM recipe_items ri
       LEFT JOIN ingredients i ON ri.ingredient_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?2
       WHERE ri.recipe_id = ?1`
    ).bind(recipe.id, effectiveTenant).all<any>();
    if ((!rows.results || rows.results.length === 0) && effectiveTenant === 'default') {
      rows = await db.prepare(
        `SELECT ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
         FROM recipe_items ri
         LEFT JOIN ingredients i ON ri.ingredient_id = i.id
         WHERE ri.recipe_id = ?`
      ).bind(recipe.id).all<any>();
    }
  } catch {
    if (effectiveTenant === 'default') {
      rows = await db.prepare(
        `SELECT ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
         FROM recipe_items ri
         LEFT JOIN ingredients i ON ri.ingredient_id = i.id
         WHERE ri.recipe_id = ?`
      ).bind(recipe.id).all<any>();
    } else {
      rows = { results: [] };
    }
  }

  // Fallback to recipe_ingredients for tenants seeded via self-serve provisioning
  if (!rows.results || rows.results.length === 0) {
    try {
      const riRows = await db.prepare(
        `SELECT ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
         FROM recipe_ingredients ri
         LEFT JOIN ingredients i ON ri.ingredient_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?2
         WHERE (ri.recipe_id = ?1 OR ri.product_id = ?3)
           AND COALESCE(NULLIF(TRIM(ri.tenant_id), ''), 'default') = ?2`
      ).bind(recipe.id, effectiveTenant, recipe.product_id).all<any>();
      if (riRows.results && riRows.results.length > 0) {
        rows = riRows;
      }
    } catch {
      // recipe_ingredients table or columns absent in minimal schemas
    }
  }

  const components: CanonicalRecipeComponent[] = (rows.results || []).map((r: any) => ({
    ingredientId: r.ingredient_id,
    ingredientName: r.ing_name || undefined,
    quantity: Number(r.quantity || 0),
    unit: r.unit || 'g',
    stockUnit: r.stock_unit ? String(r.stock_unit) : undefined,
    costPerUnit: Number(r.cost_per_unit || 0),
  }));

  const unitCost = components.reduce(
    (sum, c) => sum + (convertRecipeQuantity(c.quantity, c.unit, c.stockUnit) * c.costPerUnit),
    0
  );

  return {
    id: recipe.id,
    productId: recipe.product_id,
    name: recipe.name ?? null,
    instructions: recipe.instructions ?? null,
    components,
    unitCost,
  };
}

export async function calculateOrderConsumption(
  db: D1Database,
  orderItems: Array<{ productId: string; quantity: number; sellingPrice?: number }>,
  tenantId?: string
): Promise<OrderConsumptionCalculation> {
  const depletionsMap = new Map<string, {
    productId?: string;
    productIds: string[];
    ingredientId: string;
    ingredientName?: string;
    unit: string;
    quantity: number;
    unitCost: number;
    totalCost: number;
  }>();
  const coveredProductIdSet = new Set<string>();

  let realizedRevenue = 0;

  for (const item of orderItems) {
    if (!item || typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      continue;
    }
    if (typeof item.sellingPrice === 'number' && Number.isFinite(item.sellingPrice) && item.sellingPrice >= 0) {
      realizedRevenue += item.sellingPrice * item.quantity;
    }
    const recipe = await getCanonicalRecipe(db, item.productId, tenantId);
    if (!recipe || recipe.components.length === 0) continue; // No BOM -> 0 consumption
    if (item.productId) {
      coveredProductIdSet.add(item.productId);
    }

    for (const comp of recipe.components) {
      // Recipes are written in kitchen units (g, ml) while stock is counted in purchase units (kg, l).
      const needed = convertRecipeQuantity(comp.quantity * item.quantity, comp.unit, comp.stockUnit);
      const depletionUnit = comp.stockUnit || comp.unit;
      const existing = depletionsMap.get(comp.ingredientId);
      if (existing) {
        existing.quantity += needed;
        existing.totalCost = existing.quantity * existing.unitCost;
        if (item.productId && !existing.productIds.includes(item.productId)) {
          existing.productIds.push(item.productId);
        }
      } else {
        depletionsMap.set(comp.ingredientId, {
          productId: item.productId,
          productIds: item.productId ? [item.productId] : [],
          ingredientId: comp.ingredientId,
          ingredientName: comp.ingredientName,
          unit: depletionUnit,
          quantity: needed,
          unitCost: comp.costPerUnit,
          totalCost: needed * comp.costPerUnit,
        });
      }
    }
  }

  const depletions = Array.from(depletionsMap.values());
  const coveredProductIds = Array.from(coveredProductIdSet);
  const totalCost = depletions.reduce((sum, d) => sum + d.totalCost, 0);
  const grossMargin = realizedRevenue - totalCost;
  const grossMarginPercent = realizedRevenue > 0 ? (grossMargin / realizedRevenue) * 100 : 0;

  return { depletions, coveredProductIds, totalCost, realizedRevenue, grossMargin, grossMarginPercent };
}

export async function deductOrderStock(
  db: D1Database,
  orderId: string,
  orderItems: Array<{ productId: string; quantity: number }>,
  options?: { allowNegative?: boolean; tenantId?: string }
): Promise<StockDeductionResult> {
  if (!orderId || typeof orderId !== 'string' || !orderId.trim()) {
    return { ok: false, alreadyDeducted: false, depletions: [], coveredProductIds: [], error: 'invalid_order_id' };
  }
  if (!Array.isArray(orderItems) || orderItems.some(i => !i || typeof i.quantity !== 'number' || !Number.isFinite(i.quantity) || i.quantity <= 0)) {
    return { ok: false, alreadyDeducted: false, depletions: [], coveredProductIds: [], error: 'invalid_order_items' };
  }
  const rawTenant = options?.tenantId && options.tenantId.trim() ? options.tenantId.trim() : '';
  const isWildcard = rawTenant === '*' || rawTenant.toLowerCase() === 'hq';
  let effectiveTenant = rawTenant && !isWildcard ? rawTenant : 'default';
  if (!rawTenant || isWildcard) {
    try {
      const ordRow = await db
        .prepare('SELECT tenant_id FROM orders WHERE id = ?')
        .bind(orderId)
        .first<{ tenant_id?: string | null }>()
        .catch(() => null);
      if (ordRow && 'tenant_id' in ordRow && ordRow.tenant_id !== undefined) {
        const ordTenant = typeof ordRow.tenant_id === 'string' && ordRow.tenant_id.trim() ? ordRow.tenant_id.trim() : '';
        if (ordTenant && ordTenant !== '*' && ordTenant.toLowerCase() !== 'hq') {
          effectiveTenant = ordTenant;
        }
      }
    } catch {
      // Optional orders lookup in minimal test mocks
    }
  }
  // 1. Idempotency Guard
  let existing: { id: string } | null = null;
  try {
    existing = await db.prepare(
      "SELECT id FROM stock_movements WHERE reference_id = ? AND reference_type = 'order' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
    ).bind(orderId, effectiveTenant).first<{ id: string }>();
  } catch {
    if (effectiveTenant === 'default') {
      existing = await db.prepare(
        `SELECT id FROM stock_movements WHERE reference_id = ? AND reference_type = 'order' LIMIT 1`
      ).bind(orderId).first<{ id: string }>();
    }
  }

  if (existing) {
    return { ok: true, alreadyDeducted: true, depletions: [], coveredProductIds: [] };
  }

  // 2. Calculate Server-Side BOM Consumption
  const { depletions, coveredProductIds = [] } = await calculateOrderConsumption(
    db,
    orderItems,
    effectiveTenant
  );
  if (depletions.length === 0) {
    return { ok: true, alreadyDeducted: false, depletions: [], coveredProductIds };
  }

  // 3. Stock Level Verification
  if (!options?.allowNegative) {
    const insufficient: Array<{ ingredientId: string; needed: number; available: number }> = [];
    for (const d of depletions) {
      let ing: any = null;
      try {
        ing = await db.prepare('SELECT id, current_stock, tenant_id FROM ingredients WHERE id = ?').bind(d.ingredientId).first<any>();
      } catch {
        if (effectiveTenant === 'default') {
          ing = await db.prepare('SELECT id, current_stock FROM ingredients WHERE id = ?').bind(d.ingredientId).first<any>();
        }
      }
      if (ing && 'tenant_id' in ing && ing.tenant_id !== undefined) {
        const ingTenant = ing.tenant_id && String(ing.tenant_id).trim() ? String(ing.tenant_id).trim() : 'default';
        if (ingTenant !== effectiveTenant) {
          ing = null;
        }
      }
      const current = Number(ing?.current_stock ?? 0);
      if (current < d.quantity) {
        insufficient.push({ ingredientId: d.ingredientId, needed: d.quantity, available: current });
      }
    }
    if (insufficient.length > 0) {
      return {
        ok: false,
        alreadyDeducted: false,
        depletions,
        coveredProductIds,
        error: 'insufficient_stock',
        insufficientIngredients: insufficient,
      };
    }
  }

  // 4. Atomic Deductions, Mirror Sync & Stock Movement Logging
  const now = new Date().toISOString();
  const strictFloor = !options?.allowNegative;
  const canonicalDb = db as unknown as CanonicalD1Database;
  const [ingCols, invCols, smCols, guardCols] = await Promise.all([
    getTableColumns(canonicalDb, 'ingredients'),
    getTableColumns(canonicalDb, 'inventory_items'),
    getTableColumns(canonicalDb, 'stock_movements'),
    getTableColumns(canonicalDb, 'inventory_mutation_guards'),
  ]);
  const fullBatchOps: ReturnType<D1Database['prepare']>[] = [];
  const scopedMirrorBatchOps: ReturnType<D1Database['prepare']>[] = [];
  const legacyScopedBatchOps: ReturnType<D1Database['prepare']>[] = [];
  const fallbackBatchOps: ReturnType<D1Database['prepare']>[] = [];
  const exactBatchOps: ReturnType<D1Database['prepare']>[] = [];
  const sequentialEntries: Array<{ ingredientId: string; quantity: number; unitCost: number; movId: string }> = [];

  for (const d of depletions) {
    const movId = `mov_${crypto.randomUUID()}`;
    const safeCost = Number.isFinite(d.unitCost) && d.unitCost >= 0 ? d.unitCost : 0;
    let ingRow: any = null;
    try {
      ingRow = await db.prepare('SELECT id, tenant_id FROM ingredients WHERE id = ?').bind(d.ingredientId).first<any>();
    } catch {
      // Optional tenant_id column
    }
    if (ingRow && 'tenant_id' in ingRow && ingRow.tenant_id !== undefined) {
      const ingTenant = ingRow.tenant_id && String(ingRow.tenant_id).trim() ? String(ingRow.tenant_id).trim() : 'default';
      if (ingTenant !== effectiveTenant) {
        continue;
      }
    }
    sequentialEntries.push({ ingredientId: d.ingredientId, quantity: d.quantity, unitCost: safeCost, movId });

    const floorClause = strictFloor ? ' AND COALESCE(current_stock, 0) - ? >= 0' : '';
    const scopedIngUpdate = strictFloor
      ? db.prepare(
          `UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)${floorClause}`
        ).bind(d.quantity, now, d.ingredientId, effectiveTenant, d.quantity)
      : db.prepare(
          "UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)"
        ).bind(d.quantity, now, d.ingredientId, effectiveTenant);

    const unscopedIngUpdate = strictFloor
      ? db.prepare(
          `UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?${floorClause}`
        ).bind(d.quantity, now, d.ingredientId, d.quantity)
      : db.prepare(
          'UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?'
        ).bind(d.quantity, now, d.ingredientId);

    const mirrorStockExpr = strictFloor ? 'MAX(0, COALESCE(current_stock, 0) - ?)' : 'COALESCE(current_stock, 0) - ?';
    const mirrorInvUpdate = db.prepare(
      `UPDATE inventory_items SET current_stock = ${mirrorStockExpr}, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)`
    ).bind(d.quantity, now, d.ingredientId, effectiveTenant);

    const unscopedMirrorInvUpdate = db.prepare(
      `UPDATE inventory_items SET current_stock = ${mirrorStockExpr}, updated_at = ? WHERE id = ?`
    ).bind(d.quantity, now, d.ingredientId);

    const legacyMovInsert = db.prepare(
      `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id)
       VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?)`
    ).bind(movId, d.ingredientId, -d.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant);

    const costMovInsert = db.prepare(
      `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id, unit_cost)
       VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?, ?)`
    ).bind(movId, d.ingredientId, -d.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant, safeCost);

    const unscopedMovInsert = db.prepare(
      `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at)
       VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?)`
    ).bind(movId, d.ingredientId, -d.quantity, orderId, `BOM deduction for order ${orderId}`, now);

    if (ingCols) {
      if (ingCols.has('tenant_id')) {
        exactBatchOps.push(scopedIngUpdate);
      } else if (effectiveTenant === 'default') {
        exactBatchOps.push(unscopedIngUpdate);
      }
      if (guardCols && strictFloor) {
        exactBatchOps.push(buildStockGuardStmt(db as any) as unknown as ReturnType<D1Database['prepare']>);
      }
      if (smCols) {
        if (smCols.has('tenant_id') && smCols.has('unit_cost')) {
          exactBatchOps.push(costMovInsert);
        } else if (smCols.has('tenant_id')) {
          exactBatchOps.push(legacyMovInsert);
        } else if (effectiveTenant === 'default') {
          exactBatchOps.push(unscopedMovInsert);
        }
      }
      if (invCols) {
        if (invCols.has('tenant_id')) {
          exactBatchOps.push(mirrorInvUpdate);
        } else if (effectiveTenant === 'default') {
          exactBatchOps.push(unscopedMirrorInvUpdate);
        }
      }
    }

    fullBatchOps.push(
      scopedIngUpdate,
      buildStockGuardStmt(db as any) as unknown as ReturnType<D1Database['prepare']>,
      costMovInsert,
      mirrorInvUpdate,
    );

    scopedMirrorBatchOps.push(scopedIngUpdate, legacyMovInsert, mirrorInvUpdate);

    legacyScopedBatchOps.push(scopedIngUpdate, legacyMovInsert);

    fallbackBatchOps.push(unscopedIngUpdate, unscopedMovInsert);
  }

  if (legacyScopedBatchOps.length > 0) {
    if (typeof (db as { batch?: unknown }).batch === 'function') {
      const attemptBatches =
        ingCols && exactBatchOps.length > 0
          ? [exactBatchOps]
          : effectiveTenant === 'default'
            ? [fullBatchOps, scopedMirrorBatchOps, legacyScopedBatchOps, fallbackBatchOps]
            : [fullBatchOps, scopedMirrorBatchOps, legacyScopedBatchOps];
      let executedOps: ReturnType<D1Database['prepare']>[] | null = null;
      let batchRes: unknown = null;

      for (let idx = 0; idx < attemptBatches.length; idx++) {
        const ops = attemptBatches[idx];
        try {
          batchRes = await db.batch(ops);
          executedOps = ops;
          break;
        } catch (batchErr) {
          if (isUniqueConstraintError(batchErr)) {
            return { ok: true, alreadyDeducted: true, depletions: [], coveredProductIds: [] };
          }
          if (isCasConflictError(batchErr)) {
            return {
              ok: false,
              alreadyDeducted: false,
              depletions,
              coveredProductIds,
              error: 'insufficient_stock',
            };
          }
          if (isSchemaCompatError(batchErr) && idx < attemptBatches.length - 1) {
            continue;
          }
          if (idx < attemptBatches.length - 1 && effectiveTenant === 'default') {
            continue;
          }
          throw batchErr;
        }
      }

      if (
        executedOps &&
        Array.isArray(batchRes) &&
        batchRes.length === 0 &&
        executedOps.every(
          (op) =>
            op &&
            typeof op === 'object' &&
            'sql' in (op as object) &&
            'args' in (op as object) &&
            typeof (op as { run?: unknown }).run === 'function'
        )
      ) {
        for (const op of legacyScopedBatchOps) {
          await (op as { run: () => Promise<unknown> }).run();
        }
      }
    } else {
      for (const entry of sequentialEntries) {
        try {
          await db.prepare(
            "UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)"
          ).bind(entry.quantity, now, entry.ingredientId, effectiveTenant).run();
        } catch (updErr) {
          if (effectiveTenant !== 'default') throw updErr;
          await db.prepare(
            'UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?'
          ).bind(entry.quantity, now, entry.ingredientId).run();
        }
        try {
          await db.prepare(
            `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id, unit_cost)
             VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?, ?)`
          ).bind(entry.movId, entry.ingredientId, -entry.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant, entry.unitCost).run();
        } catch (insErr) {
          if (isUniqueConstraintError(insErr)) {
            return { ok: true, alreadyDeducted: true, depletions: [], coveredProductIds: [] };
          }
          if (isSchemaCompatError(insErr)) {
            try {
              await db.prepare(
                `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id)
                 VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?)`
              ).bind(entry.movId, entry.ingredientId, -entry.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant).run();
            } catch (insErr2) {
              if (effectiveTenant !== 'default') throw insErr2;
              await db.prepare(
                `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at)
                 VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?)`
              ).bind(entry.movId, entry.ingredientId, -entry.quantity, orderId, `BOM deduction for order ${orderId}`, now).run();
            }
          } else {
            throw insErr;
          }
        }
      }
    }
  }

  return { ok: true, alreadyDeducted: false, depletions, coveredProductIds };
}

export function calculateProductMargin(sellingPrice: number, recipeCost: number) {
  const margin = sellingPrice - recipeCost;
  const marginPercent = sellingPrice > 0 ? (margin / sellingPrice) * 100 : 0;
  return { margin, marginPercent };
}
