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

interface RawRecipeRow {
  id: string;
  product_id: string;
  name?: string | null;
  instructions?: string | null;
  tenant_id?: string | null;
  ingredient_id?: string | null;
  quantity?: number | null;
  unit?: string | null;
}

interface RawRecipeItemRow {
  recipe_id?: string;
  ingredient_id: string;
  quantity: number | null;
  unit?: string | null;
  ing_name?: string | null;
  stock_unit?: string | null;
  cost_per_unit?: number | null;
}

async function queryRows<T>(stmt: { all?: <R = T>() => Promise<{ results?: R[] }>; first?: <R = T>() => Promise<R | null> }): Promise<T[]> {
  if (typeof stmt.all === 'function') {
    const res = await stmt.all<T>();
    if (Array.isArray(res?.results)) return res.results;
  }
  if (typeof stmt.first === 'function') {
    const row = await stmt.first<T>();
    return row ? [row] : [];
  }
  return [];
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
      recipeRows = await queryRows<RawRecipeRow>(
        db.prepare(
          "SELECT id, product_id, name, instructions, tenant_id, ingredient_id, quantity, unit FROM recipes WHERE product_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        ).bind(productId, effectiveTenant)
      );
    } catch {
      try {
        recipeRows = await queryRows<RawRecipeRow>(
          db.prepare(
            "SELECT id, product_id, name, instructions, tenant_id, ingredient_id, quantity FROM recipes WHERE product_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(productId, effectiveTenant)
        );
      } catch {
        if (effectiveTenant === 'default' || isWildcard) {
          try {
            recipeRows = await queryRows<RawRecipeRow>(
              db.prepare(
                'SELECT id, product_id, name, instructions, tenant_id, ingredient_id, quantity, unit FROM recipes WHERE product_id = ?'
              ).bind(productId)
            );
          } catch {
            try {
              recipeRows = await queryRows<RawRecipeRow>(
                db.prepare(
                  'SELECT id, product_id, name, instructions, tenant_id, ingredient_id, quantity FROM recipes WHERE product_id = ?'
                ).bind(productId)
              );
            } catch {
              try {
                recipeRows = await queryRows<RawRecipeRow>(
                  db.prepare(
                    'SELECT id, product_id, name, instructions, tenant_id FROM recipes WHERE product_id = ?'
                  ).bind(productId)
                );
              } catch {
                recipeRows = await queryRows<RawRecipeRow>(
                  db.prepare(
                    'SELECT id, product_id, name, instructions FROM recipes WHERE product_id = ?'
                  ).bind(productId)
                );
              }
            }
          }
        }
      }
    }
  }

  if (recipeRows.length === 0) return null;
  const scopedRecipesRaw = recipeRows.filter((r) => {
    if ('tenant_id' in r && r.tenant_id !== undefined) {
      const rawRecTenant = r.tenant_id && String(r.tenant_id).trim() ? String(r.tenant_id).trim() : 'default';
      const recTenant = rawRecTenant === '*' || rawRecTenant.toLowerCase() === 'hq' ? 'default' : rawRecTenant;
      if (!isWildcard && recTenant !== effectiveTenant) return false;
    }
    return true;
  });
  if (scopedRecipesRaw.length === 0) return null;

  const recipe = scopedRecipesRaw[0]!;
  if ('tenant_id' in recipe && recipe.tenant_id !== undefined) {
    const rawRecTenant = recipe.tenant_id && String(recipe.tenant_id).trim() ? String(recipe.tenant_id).trim() : 'default';
    const recTenant = rawRecTenant === '*' || rawRecTenant.toLowerCase() === 'hq' ? 'default' : rawRecTenant;
    effectiveTenant = recTenant;
  }
  const scopedRecipes = isWildcard
    ? scopedRecipesRaw.filter((r) => {
        if (!('tenant_id' in r) || r.tenant_id === undefined) return true;
        const rawRecTenant = r.tenant_id && String(r.tenant_id).trim() ? String(r.tenant_id).trim() : 'default';
        const recTenant = rawRecTenant === '*' || rawRecTenant.toLowerCase() === 'hq' ? 'default' : rawRecTenant;
        return recTenant === effectiveTenant;
      })
    : scopedRecipesRaw;

  const recipeIds = scopedRecipes.map((r) => r.id).filter(Boolean);
  const chunkArray = <T,>(items: readonly T[], size = 80): T[][] => {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  };
  let itemRows: RawRecipeItemRow[] = [];
  if (recipeIds.length > 0) {
    try {
      for (const idChunk of chunkArray(recipeIds, 80)) {
        const chunkPlaceholders = idChunk.map(() => '?').join(',');
        const res = await db.prepare(
          `SELECT ri.recipe_id, ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
           FROM recipe_items ri
           LEFT JOIN ingredients i ON ri.ingredient_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?
           WHERE ri.recipe_id IN (${chunkPlaceholders})`
        ).bind(effectiveTenant, ...idChunk).all<RawRecipeItemRow>();
        itemRows.push(...(res.results || []));
      }
      if (itemRows.length === 0 && effectiveTenant === 'default') {
        for (const idChunk of chunkArray(recipeIds, 80)) {
          const chunkPlaceholders = idChunk.map(() => '?').join(',');
          const fallbackRes = await db.prepare(
            `SELECT ri.recipe_id, ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
             FROM recipe_items ri
             LEFT JOIN ingredients i ON ri.ingredient_id = i.id
             WHERE ri.recipe_id IN (${chunkPlaceholders})`
          ).bind(...idChunk).all<RawRecipeItemRow>();
          itemRows.push(...(fallbackRes.results || []));
        }
      }
    } catch {
      itemRows = [];
      if (effectiveTenant === 'default') {
        for (const idChunk of chunkArray(recipeIds, 80)) {
          const chunkPlaceholders = idChunk.map(() => '?').join(',');
          const fallbackRes = await db.prepare(
            `SELECT ri.recipe_id, ri.ingredient_id, ri.quantity, ri.unit, i.name as ing_name, i.unit as stock_unit, COALESCE(i.cost_per_unit, 0) as cost_per_unit
             FROM recipe_items ri
             LEFT JOIN ingredients i ON ri.ingredient_id = i.id
             WHERE ri.recipe_id IN (${chunkPlaceholders})`
          ).bind(...idChunk).all<RawRecipeItemRow>();
          itemRows.push(...(fallbackRes.results || []));
        }
      }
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

  // Also include inline ingredient_id/quantity rows on recipes not already represented in recipe_items
  for (const r of scopedRecipes) {
    if (recipesWithItems.has(r.id)) continue;
    const inlineIngId = r.ingredient_id ? String(r.ingredient_id).trim() : '';
    const inlineQty = Number(r.quantity || 0);
    if (!inlineIngId || coveredIngredientIds.has(inlineIngId) || !Number.isFinite(inlineQty) || inlineQty <= 0) continue;
    let ingRow: { name?: string | null; unit?: string | null; cost_per_unit?: number | null } | null = null;
    try {
      ingRow = await db.prepare(
        "SELECT name, unit, COALESCE(cost_per_unit, 0) as cost_per_unit FROM ingredients WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      ).bind(inlineIngId, effectiveTenant).first();
      if (!ingRow && effectiveTenant === 'default') {
        ingRow = await db.prepare(
          'SELECT name, unit, COALESCE(cost_per_unit, 0) as cost_per_unit FROM ingredients WHERE id = ? LIMIT 1'
        ).bind(inlineIngId).first();
      }
    } catch {
      if (effectiveTenant === 'default') {
        ingRow = await db.prepare(
          'SELECT name, unit, COALESCE(cost_per_unit, 0) as cost_per_unit FROM ingredients WHERE id = ? LIMIT 1'
        ).bind(inlineIngId).first().catch(() => null);
      }
    }
    const inlineUnit = r.unit && String(r.unit).trim() ? String(r.unit).trim() : null;
    const stockUnit = ingRow?.unit ? String(ingRow.unit) : undefined;
    components.push({
      ingredientId: inlineIngId,
      ingredientName: ingRow?.name || undefined,
      quantity: inlineQty,
      unit: inlineUnit || stockUnit || 'g',
      stockUnit,
      costPerUnit: Number(ingRow?.cost_per_unit || 0),
    });
  }

  const unitCost = components.reduce((sum, c) => {
    const stockQuantity = tryConvertRecipeQuantity(c.quantity, c.unit, c.stockUnit);
    return stockQuantity === null ? sum : sum + stockQuantity * c.costPerUnit;
  }, 0);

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
      const needed = tryConvertRecipeQuantity(comp.quantity * item.quantity, comp.unit, comp.stockUnit);
      if (needed === null) continue;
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

function changesOf(res: unknown): number | null {
  const changes = (res as { meta?: { changes?: unknown } } | null | undefined)?.meta?.changes;
  return typeof changes === 'number' ? changes : null;
}

async function hasOrderConsumption(
  db: D1Database,
  orderId: string,
  ingredientId: string,
  tenantId: string
): Promise<boolean> {
  const base =
    "SELECT 1 AS found FROM stock_movements WHERE reference_id = ? AND reference_type = 'order' AND type IN ('order_consumption', 'consumption', 'sale', 'out') AND ingredient_id = ?";
  let row: { found?: number } | null = null;
  try {
    row = await db
      .prepare(`${base} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1`)
      .bind(orderId, ingredientId, tenantId)
      .first<{ found?: number }>();
  } catch {
    if (tenantId === 'default') {
      row = await db
        .prepare(`${base} LIMIT 1`)
        .bind(orderId, ingredientId)
        .first<{ found?: number }>()
        .catch(() => null);
    }
  }
  return Boolean(row?.found);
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
  // 1. Calculate Server-Side BOM Consumption first so idempotency is per-ingredient (resumable after partial failure)
  const { depletions: allDepletions, coveredProductIds = [] } = await calculateOrderConsumption(
    db,
    orderItems,
    effectiveTenant
  );
  if (allDepletions.length === 0) {
    return { ok: true, alreadyDeducted: false, depletions: [], coveredProductIds };
  }

  // 2. Per-ingredient Idempotency Guard
  const alreadyDeductedIds = new Set<string>();
  try {
    let existingRows: Array<{ ingredient_id?: string }> = [];
    try {
      const res = await db.prepare(
        "SELECT DISTINCT ingredient_id FROM stock_movements WHERE reference_id = ? AND reference_type = 'order' AND type IN ('order_consumption', 'consumption', 'sale', 'out') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(orderId, effectiveTenant).all<{ ingredient_id?: string }>();
      existingRows = res?.results || [];
    } catch {
      if (effectiveTenant === 'default') {
        const res = await db.prepare(
          "SELECT DISTINCT ingredient_id FROM stock_movements WHERE reference_id = ? AND reference_type = 'order' AND type IN ('order_consumption', 'consumption', 'sale', 'out')"
        ).bind(orderId).all<{ ingredient_id?: string }>();
        existingRows = res?.results || [];
      }
    }
    for (const row of existingRows) {
      if (row?.ingredient_id) {
        alreadyDeductedIds.add(String(row.ingredient_id));
      }
    }
  } catch {
    // Optional stock_movements lookup in minimal test mocks
  }

  const depletions = allDepletions.filter((d) => !alreadyDeductedIds.has(d.ingredientId));
  if (depletions.length === 0) {
    return { ok: true, alreadyDeducted: true, depletions: [], coveredProductIds };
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
      if (ingTenant !== effectiveTenant) continue;
    }
    entries.push({ ingredientId: d.ingredientId, quantity: d.quantity, unitCost: safeCost, movId });

    const floorClause = enforceStock ? ' AND COALESCE(current_stock, 0) - ? >= 0' : '';
    const scopedIngUpdate = enforceStock
      ? db.prepare(
          `UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)${floorClause}`
        ).bind(d.quantity, now, d.ingredientId, effectiveTenant, d.quantity)
      : db.prepare(
          "UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)"
        ).bind(d.quantity, now, d.ingredientId, effectiveTenant);
    const unscopedIngUpdate = enforceStock
      ? db.prepare(`UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?${floorClause}`)
          .bind(d.quantity, now, d.ingredientId, d.quantity)
      : db.prepare('UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?')
          .bind(d.quantity, now, d.ingredientId);
    const mirrorStockExpr = enforceStock ? 'MAX(0, COALESCE(current_stock, 0) - ?)' : 'COALESCE(current_stock, 0) - ?';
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
      if (ingCols.has('tenant_id')) exactBatchOps.push(scopedIngUpdate);
      else if (effectiveTenant === 'default') exactBatchOps.push(unscopedIngUpdate);
      if (guardCols && enforceStock) exactBatchOps.push(buildStockGuardStmt(db as any) as unknown as ReturnType<D1Database['prepare']>);
      if (smCols) {
        if (smCols.has('tenant_id') && smCols.has('unit_cost')) exactBatchOps.push(costMovInsert);
        else if (smCols.has('tenant_id')) exactBatchOps.push(legacyMovInsert);
        else if (effectiveTenant === 'default') exactBatchOps.push(unscopedMovInsert);
      }
      if (invCols) {
        if (invCols.has('tenant_id')) exactBatchOps.push(mirrorInvUpdate);
        else if (effectiveTenant === 'default') exactBatchOps.push(unscopedMirrorInvUpdate);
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
      if (!executedOps) throw new Error('inventory deduction batch failed');
      if (
        Array.isArray(batchRes) &&
        batchRes.length === 0 &&
        executedOps.every((op) => op && typeof op === 'object' && 'sql' in (op as object) && 'args' in (op as object) && typeof (op as { run?: unknown }).run === 'function')
      ) {
        for (const op of legacyScopedBatchOps) await (op as { run: () => Promise<unknown> }).run();
      }
      for (const e of entries) appliedIngredientIds.add(e.ingredientId);
    } else {
      let tenantId: string | null = effectiveTenant;
      for (const e of entries) {
        const floorClause = enforceStock ? ' AND COALESCE(current_stock, 0) - ? >= 0' : '';
        const binds = enforceStock ? [e.quantity] : [];
        const buildUpdate = (withTenant: boolean) => withTenant
          ? db.prepare(`UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?${floorClause}`)
              .bind(e.quantity, now, e.ingredientId, effectiveTenant, ...binds)
          : db.prepare(`UPDATE ingredients SET current_stock = current_stock - ?, updated_at = ? WHERE id = ?${floorClause}`)
              .bind(e.quantity, now, e.ingredientId, ...binds);
        let updateStmt = buildUpdate(tenantId !== null);
        let updRes: unknown;
        try {
          updRes = await updateStmt.run();
        } catch (updErr) {
          if (tenantId === null || effectiveTenant !== 'default') throw updErr;
          tenantId = null;
          updateStmt = buildUpdate(false);
          updRes = await updateStmt.run();
        }
        if (enforceStock && changesOf(updRes) === 0) continue;

        const buildInsert = (withTenant: boolean, withCost: boolean) => withTenant
          ? withCost
            ? db.prepare(`INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id, unit_cost)
                          VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?, ?)`)
                .bind(e.movId, e.ingredientId, -e.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant, e.unitCost)
            : db.prepare(`INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id)
                          VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?, ?)`)
                .bind(e.movId, e.ingredientId, -e.quantity, orderId, `BOM deduction for order ${orderId}`, now, effectiveTenant)
          : db.prepare(`INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_at)
                        VALUES (?, ?, 'consumption', ?, ?, 'order', ?, ?)`)
              .bind(e.movId, e.ingredientId, -e.quantity, orderId, `BOM deduction for order ${orderId}`, now);
        const withCost = Boolean(smCols && smCols.has('tenant_id') && smCols.has('unit_cost'));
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
        appliedIngredientIds.add(e.ingredientId);
      }
    }

    const appliedDepletions = depletions.filter((d) => appliedIngredientIds.has(d.ingredientId));
    if (enforceStock) {
      const insufficient: Array<{ ingredientId: string; needed: number; available: number }> = [];
      for (const e of entries) {
        if (appliedIngredientIds.has(e.ingredientId)) continue;
        if (await hasOrderConsumption(db, orderId, e.ingredientId, effectiveTenant)) continue;
        const row = await db
          .prepare('SELECT current_stock FROM ingredients WHERE id = ?')
          .bind(e.ingredientId)
          .first<{ current_stock?: number }>()
          .catch(() => null);
        insufficient.push({ ingredientId: e.ingredientId, needed: e.quantity, available: Number(row?.current_stock ?? 0) });
      }
      if (insufficient.length > 0) {
        return {
          ok: false,
          alreadyDeducted: false,
          depletions: appliedDepletions,
          coveredProductIds,
          error: 'insufficient_stock',
          insufficientIngredients: insufficient,
        };
      }
    }
    return {
      ok: true,
      alreadyDeducted: appliedDepletions.length === 0,
      depletions: appliedDepletions,
      coveredProductIds,
    };
  }
  return { ok: true, alreadyDeducted: false, depletions, coveredProductIds };
}
export function calculateProductMargin(sellingPrice: number, recipeCost: number) {
  const margin = sellingPrice - recipeCost;
  const marginPercent = sellingPrice > 0 ? (margin / sellingPrice) * 100 : 0;
  return { margin, marginPercent };
}
