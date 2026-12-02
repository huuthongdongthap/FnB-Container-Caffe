/**
 * Canonical Purchasing & Receiving Policy
 * Flow: Supplier → Purchase Order → Receiving → Stock → Recipe Consumption → Cost
 * Invariants: Receiving is the only gateway that increases stock;
 * Cancelled POs cannot increase stock; Receiving is idempotent; Never trust client totals.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { matchesTenantRow } from 'worker/src/lib/db';
import {
  buildPoStateGuardStmt,
  calculateWeightedAverageCost,
  escapeLikePattern,
  getTableColumns,
  isCasConflictError,
  isSchemaCompatError,
  isUniqueConstraintError,
  runAtomicBatch,
  type CanonicalD1Database,
  type CanonicalD1Statement,
} from './canonical-ledger';

export interface ReceiveItemInput {
  ingredientId: string;
  receivedQuantity: number;
  unitPrice?: number;
}

export interface ReceivePurchaseOrderResult {
  ok: boolean;
  alreadyReceived?: boolean;
  status?: 'partially_received' | 'received';
  receivedItems?: Array<{
    ingredientId: string;
    quantity: number;
    unitPrice: number;
    newTotalReceived: number;
  }>;
  error?: string;
}

export async function createCanonicalPurchaseOrder(
  db: D1Database,
  input: {
    supplierId: string;
    items: Array<{ ingredientId: string; quantity: number; unitPrice?: number }>;
    notes?: string;
    expectedDate?: string;
    createdBy?: string;
    tenantId?: string;
  },
  tenantId?: string
) {
  const rawEffectiveTenant = (tenantId ?? input.tenantId)?.trim() || 'default';
  const effectiveTenant = rawEffectiveTenant.toLowerCase() === 'hq' ? '*' : rawEffectiveTenant;
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('Purchase order requires at least one item');
  }

  let supplier: { id: string; name: string; tenant_id?: string | null } | null = null;
  if (effectiveTenant !== '*') {
    try {
      supplier = await db.prepare(
        "SELECT * FROM suppliers WHERE id = ? AND is_active = 1 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(input.supplierId, effectiveTenant).first<{ id: string; name: string; tenant_id?: string | null }>();
    } catch {
      supplier = null;
    }
  }
  if (!supplier && (effectiveTenant === 'default' || effectiveTenant === '*')) {
    supplier = await db.prepare(
      'SELECT * FROM suppliers WHERE id = ? AND is_active = 1'
    ).bind(input.supplierId).first<{ id: string; name: string; tenant_id?: string | null }>();
  }

  if (!supplier || (effectiveTenant && !matchesTenantRow(supplier, effectiveTenant))) {
    throw new Error('Supplier not found or inactive');
  }
  const rawSupplierTenant = 'tenant_id' in supplier && supplier.tenant_id !== undefined
    ? ((typeof supplier.tenant_id === 'string' && supplier.tenant_id.trim()) || 'default')
    : 'default';
  const supplierTenant = rawSupplierTenant === '*' || rawSupplierTenant.toLowerCase() === 'hq' ? 'default' : rawSupplierTenant;
  const poTenant = effectiveTenant && effectiveTenant !== '*' ? effectiveTenant : supplierTenant;

  const now = new Date().toISOString();
  const poId = `po_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const yyyymmdd = now.slice(0, 10).replace(/-/g, '');
  const randBytes = new Uint8Array(4);
  crypto.getRandomValues(randBytes);
  const randHex = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const poNumber = `PO-${yyyymmdd}-${randHex}`;

  let subtotal = 0;
  const processedItems: Array<{
    id: string;
    purchaseOrderId: string;
    ingredientId: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    receivedQuantity: number;
  }> = [];
  const seenIngredientIds = new Set<string>();

  for (const item of input.items) {
    const normalizedIngredientId = typeof item.ingredientId === 'string' ? item.ingredientId.trim() : '';
    if (!normalizedIngredientId) {
      throw new Error('Ingredient ID is required');
    }
    if (seenIngredientIds.has(normalizedIngredientId)) {
      throw new Error(`Duplicate ingredient ${normalizedIngredientId} in purchase order`);
    }
    seenIngredientIds.add(normalizedIngredientId);

    if (typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new Error(`Invalid item quantity for ingredient ${item.ingredientId}`);
    }
    if (item.unitPrice !== undefined && (typeof item.unitPrice !== 'number' || !Number.isFinite(item.unitPrice) || item.unitPrice < 0)) {
      throw new Error(`Invalid unit price for ingredient ${item.ingredientId}`);
    }
    let ing: { id: string; cost_per_unit: number; tenant_id?: string | null } | null = null;
    if (poTenant && poTenant !== '*') {
      try {
        ing = await db.prepare(
          "SELECT * FROM ingredients WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        ).bind(normalizedIngredientId, poTenant).first<{ id: string; cost_per_unit: number; tenant_id?: string | null }>();
      } catch {
        ing = null;
      }
    }
    if (!ing && (poTenant === 'default' || poTenant === '*')) {
      ing = await db.prepare(
        'SELECT * FROM ingredients WHERE id = ?'
      ).bind(normalizedIngredientId).first<{ id: string; cost_per_unit: number; tenant_id?: string | null }>();
    }
    if (!ing || (poTenant && !matchesTenantRow(ing, poTenant))) {
      throw new Error(`Ingredient ${item.ingredientId} not found`);
    }

    const unitPrice = typeof item.unitPrice === 'number' ? item.unitPrice : Number(ing.cost_per_unit || 0);
    const totalPrice = item.quantity * unitPrice;
    subtotal += totalPrice;

    processedItems.push({
      id: `poi_${crypto.randomUUID()}`,
      purchaseOrderId: poId,
      ingredientId: normalizedIngredientId,
      quantity: item.quantity,
      unitPrice,
      totalPrice,
      receivedQuantity: 0,
    });
  }

  // Pure document creation — NEVER touches ingredients.current_stock; header + items commit atomically
  const buildCreateBatch = (withTenantCol: boolean): CanonicalD1Statement[] => {
    const stmts: CanonicalD1Statement[] = [];
    if (withTenantCol) {
      stmts.push(
        db.prepare(
          `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_delivery_date, status, subtotal, total, notes, created_by, created_at, updated_at, tenant_id)
           VALUES (?, ?, ?, ?, ?, 'ordered', ?, ?, ?, ?, ?, ?, ?)`
        ).bind(poId, poNumber, input.supplierId, now.slice(0, 10), input.expectedDate || null, subtotal, subtotal, input.notes || null, input.createdBy || 'system', now, now, poTenant) as unknown as CanonicalD1Statement
      );
      for (const item of processedItems) {
        stmts.push(
          db.prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price, received_quantity, tenant_id)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          ).bind(item.id, poId, item.ingredientId, item.quantity, item.unitPrice, item.totalPrice, poTenant) as unknown as CanonicalD1Statement
        );
      }
    } else {
      stmts.push(
        db.prepare(
          `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_delivery_date, status, subtotal, total, notes, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'ordered', ?, ?, ?, ?, ?, ?)`
        ).bind(poId, poNumber, input.supplierId, now.slice(0, 10), input.expectedDate || null, subtotal, subtotal, input.notes || null, input.createdBy || 'system', now, now) as unknown as CanonicalD1Statement
      );
      for (const item of processedItems) {
        stmts.push(
          db.prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price, received_quantity)
             VALUES (?, ?, ?, ?, ?, ?, 0)`
          ).bind(item.id, poId, item.ingredientId, item.quantity, item.unitPrice, item.totalPrice) as unknown as CanonicalD1Statement
        );
      }
    }
    return stmts;
  };

  const useTenantCol = Boolean(poTenant && poTenant !== '*');
  try {
    await runAtomicBatch(db as unknown as CanonicalD1Database, buildCreateBatch(useTenantCol));
  } catch (err) {
    if (!useTenantCol || poTenant !== 'default' || !isSchemaCompatError(err)) {
      throw err;
    }
    await runAtomicBatch(db as unknown as CanonicalD1Database, buildCreateBatch(false));
  }

  return { id: poId, poNumber, po_number: poNumber, supplierId: input.supplierId, status: 'ordered', total: subtotal, items: processedItems };
}

export async function receivePurchaseOrder(
  db: D1Database,
  poId: string,
  items: ReceiveItemInput[],
  options?: { receiptId?: string; receivedBy?: string; tenantId?: string }
): Promise<ReceivePurchaseOrderResult> {
  const rawNormTenant = options?.tenantId && options.tenantId.trim() ? options.tenantId.trim() : 'default';
  const normTenant = rawNormTenant.toLowerCase() === 'hq' ? '*' : rawNormTenant;
  const po = await db.prepare(
    'SELECT * FROM purchase_orders WHERE id = ?'
  ).bind(poId).first<{ id: string; status: string; supplier_id: string; tenant_id?: string | null }>();

  if (!po || !matchesTenantRow(po, normTenant)) {
    return { ok: false, error: 'purchase_order_not_found' };
  }
  if (po.status === 'cancelled') return { ok: false, error: 'cancelled_purchase_order' };
  if (po.status === 'draft') return { ok: false, error: 'draft_purchase_order' };
  if (!Array.isArray(items) || items.length === 0) return { ok: false, error: 'invalid_received_items' };

  const rawPoTenant = po.tenant_id && String(po.tenant_id).trim() ? String(po.tenant_id).trim() : '';
  const effectiveTenant =
    normTenant !== '*'
      ? normTenant
      : rawPoTenant && rawPoTenant !== '*' && rawPoTenant.toLowerCase() !== 'hq'
        ? rawPoTenant
        : 'default';

  // 1. Idempotency Guard (checks exact/prefixed receipt_key and reference_id)
  if (options?.receiptId) {
    const likePrefix = `${escapeLikePattern(options.receiptId)}:%`;
    let existing: Record<string, unknown> | null = null;
    if (effectiveTenant) {
      try {
        existing = await db.prepare(
          "SELECT id, tenant_id FROM stock_movements WHERE (receipt_key = ? OR receipt_key LIKE ? ESCAPE '\\' OR reference_id = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
        ).bind(options.receiptId, likePrefix, options.receiptId, effectiveTenant).first<Record<string, unknown>>();
      } catch (err) {
        if (isSchemaCompatError(err)) {
          try {
            existing = await db.prepare(
              "SELECT id, tenant_id FROM stock_movements WHERE reference_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
            ).bind(options.receiptId, effectiveTenant).first<Record<string, unknown>>();
          } catch (innerErr) {
            if (effectiveTenant !== 'default') throw innerErr;
            const unscoped = await db.prepare(
              'SELECT id FROM stock_movements WHERE reference_id = ? LIMIT 1'
            ).bind(options.receiptId).first<Record<string, unknown>>();
            if (unscoped && matchesTenantRow(unscoped, effectiveTenant)) {
              existing = unscoped;
            }
          }
        } else if (effectiveTenant !== 'default') {
          throw err;
        }
      }
      if (!existing) {
        try {
          existing = await db.prepare(
            "SELECT id, tenant_id FROM stock_movements WHERE reference_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          ).bind(options.receiptId, effectiveTenant).first<Record<string, unknown>>();
        } catch {
          // Ignore optional fallback error
        }
      }
    } else {
      existing = await db.prepare(
        'SELECT id FROM stock_movements WHERE reference_id = ? LIMIT 1'
      ).bind(options.receiptId).first<Record<string, unknown>>();
    }
    if (existing) {
      return { ok: true, alreadyReceived: true, status: po.status as any, receivedItems: [] };
    }
  }

  if (po.status === 'received') {
    return { ok: false, error: 'already_fully_received' };
  }

  let poiRows: { results?: any[] } = { results: [] };
  if (effectiveTenant && effectiveTenant !== '*') {
    try {
      poiRows = await db.prepare(
        "SELECT id, ingredient_id, quantity, COALESCE(unit_price, 0) as unit_price, COALESCE(received_quantity, 0) as received_quantity, tenant_id FROM purchase_order_items WHERE purchase_order_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(poId, effectiveTenant).all<any>();
    } catch {
      poiRows = { results: [] };
    }
  }
  if ((!poiRows.results || poiRows.results.length === 0) && (effectiveTenant === 'default' || effectiveTenant === '*')) {
    poiRows = await db.prepare(
      'SELECT id, ingredient_id, quantity, COALESCE(unit_price, 0) as unit_price, COALESCE(received_quantity, 0) as received_quantity FROM purchase_order_items WHERE purchase_order_id = ?'
    ).bind(poId).all<any>();
  }

  const poItems = (poiRows.results || []).filter(item =>
    matchesTenantRow(item as Record<string, unknown>, effectiveTenant || 'default')
  );
  if (poItems.length === 0) return { ok: false, error: 'empty_purchase_order' };

  // 2. Validate Items & Guard Against Supplier Mismatch and Over-Receiving
  // Aggregate duplicate ingredientId entries into one receipt line per item so
  // each purchase_order_items row is updated once atomically.
  const mergedItemsMap = new Map<string, { qty: number; explicitTotalValue: number; explicitQty: number }>();
  for (const rcv of items) {
    const matching = poItems.find(p => p.ingredient_id === rcv.ingredientId);
    if (!matching) return { ok: false, error: 'supplier_item_mismatch' };
    if (typeof rcv.receivedQuantity !== 'number' || !Number.isFinite(rcv.receivedQuantity) || rcv.receivedQuantity <= 0) {
      return { ok: false, error: 'invalid_received_quantity' };
    }
    const prev = mergedItemsMap.get(rcv.ingredientId) ?? { qty: 0, explicitTotalValue: 0, explicitQty: 0 };
    const aggregatedQty = prev.qty + rcv.receivedQuantity;
    const nextTotal = Number(matching.received_quantity || 0) + aggregatedQty;
    if (nextTotal > Number(matching.quantity)) {
      return { ok: false, error: 'Cannot receive more than ordered quantity' };
    }
    const hasExplicitPrice =
      rcv.unitPrice !== undefined && Number.isFinite(Number(rcv.unitPrice)) && Number(rcv.unitPrice) >= 0;
    mergedItemsMap.set(rcv.ingredientId, {
      qty: aggregatedQty,
      explicitTotalValue: prev.explicitTotalValue + (hasExplicitPrice ? rcv.receivedQuantity * Number(rcv.unitPrice) : 0),
      explicitQty: prev.explicitQty + (hasExplicitPrice ? rcv.receivedQuantity : 0),
    });
  }
  const mergedItems = Array.from(mergedItemsMap.entries()).map(([ingredientId, entry]) => ({
    ingredientId,
    receivedQuantity: entry.qty,
    unitPrice: entry.explicitQty > 0 ? Math.round((entry.explicitTotalValue / entry.explicitQty) * 100) / 100 : undefined,
  }));

  // 3. Increment Stock with WAC & Record Immutable Movement Atomically
  const now = new Date().toISOString();
  const receiptKey = options?.receiptId || `grn_${crypto.randomUUID()}`;
  const receivedSummaries: Array<{
    ingredientId: string;
    quantity: number;
    unitPrice: number;
    newTotalReceived: number;
  }> = [];

  const linePlans: Array<{
    poi: any;
    ingredientId: string;
    receivedQuantity: number;
    unitPrice: number;
    nextCost: number;
    movId: string;
    txId: string;
    lineReceiptKey: string;
  }> = [];

  for (const rcv of mergedItems) {
    const poi = poItems.find(p => p.ingredient_id === rcv.ingredientId)!;
    const prevReceivedQuantity = Number(poi.received_quantity || 0);
    let ingRow: { current_stock?: number; cost_per_unit?: number } | null = null;
    try {
      ingRow = await db.prepare(
        "SELECT current_stock, cost_per_unit FROM ingredients WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(rcv.ingredientId, effectiveTenant).first<{ current_stock?: number; cost_per_unit?: number }>();
    } catch {
      ingRow = null;
    }
    if (!ingRow && effectiveTenant === 'default') {
      ingRow = await db.prepare(
        'SELECT current_stock, cost_per_unit FROM ingredients WHERE id = ?'
      ).bind(rcv.ingredientId).first<{ current_stock?: number; cost_per_unit?: number }>().catch(() => null);
    }
    const currentStock = Number(ingRow?.current_stock ?? 0);
    const currentCost = Number(ingRow?.cost_per_unit ?? 0);
    const explicitPrice =
      rcv.unitPrice !== undefined && Number.isFinite(Number(rcv.unitPrice)) && Number(rcv.unitPrice) >= 0
        ? Number(rcv.unitPrice)
        : null;
    const receiptUnitPrice = explicitPrice !== null ? explicitPrice : Number(poi.unit_price || 0);
    const hasReceiptCost = explicitPrice !== null || receiptUnitPrice > 0;
    const nextCost = hasReceiptCost
      ? calculateWeightedAverageCost(currentStock, currentCost, rcv.receivedQuantity, receiptUnitPrice)
      : currentCost;

    const newTotalReceived = prevReceivedQuantity + rcv.receivedQuantity;
    linePlans.push({
      poi,
      ingredientId: rcv.ingredientId,
      receivedQuantity: rcv.receivedQuantity,
      unitPrice: hasReceiptCost ? receiptUnitPrice : currentCost,
      nextCost,
      movId: `mov_${crypto.randomUUID()}`,
      txId: crypto.randomUUID(),
      lineReceiptKey: `${receiptKey}:${rcv.ingredientId}`,
    });
    receivedSummaries.push({
      ingredientId: rcv.ingredientId,
      quantity: rcv.receivedQuantity,
      unitPrice: poi.unit_price,
      newTotalReceived,
    });
    poi.received_quantity = newTotalReceived;
  }

  // 4. Determine Terminal vs Partial Status
  const allFullyReceived = poItems.every(p => Number(p.received_quantity || 0) >= Number(p.quantity));
  const nextStatus = allFullyReceived ? 'received' : 'partially_received';

  const hasRealBatch = typeof (db as unknown as CanonicalD1Database).batch === 'function';
  const buildReceiptBatch = (opts: {
    withGuard: boolean;
    withSqlAtomic: boolean;
    withExtendedCols: boolean;
    withTenantCol: boolean;
    withMirror: boolean;
  }): { stmts: CanonicalD1Statement[]; poiIndices: number[]; poStatusIndex: number } => {
    const stmts: CanonicalD1Statement[] = [];
    const poiIndices: number[] = [];
    const tenantWhere = opts.withTenantCol
      ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      : '';

    for (const plan of linePlans) {
      poiIndices.push(stmts.length);
      if (opts.withTenantCol) {
        stmts.push(
          db.prepare(
            "UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND COALESCE(received_quantity, 0) + ? <= quantity AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(plan.receivedQuantity, plan.poi.id, plan.receivedQuantity, effectiveTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(
            'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND COALESCE(received_quantity, 0) + ? <= quantity'
          ).bind(plan.receivedQuantity, plan.poi.id, plan.receivedQuantity) as unknown as CanonicalD1Statement
        );
      }
      if (opts.withGuard) {
        stmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
      } else if (hasRealBatch) {
        stmts.push(
          db.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END AS po_state_guard') as unknown as CanonicalD1Statement
        );
      }

      if (opts.withSqlAtomic) {
        const sqlWac =
          'ROUND((1.0 * ((MAX(0, COALESCE(current_stock, 0)) * MAX(0, COALESCE(cost_per_unit, 0))) + (? * ?))) / (MAX(0, COALESCE(current_stock, 0)) + ?), 2)';
        const ingBinds: unknown[] = [plan.receivedQuantity, plan.unitPrice, plan.receivedQuantity, plan.receivedQuantity, now, plan.ingredientId];
        if (opts.withTenantCol) ingBinds.push(effectiveTenant);
        stmts.push(
          db.prepare(
            `UPDATE ingredients SET cost_per_unit = ${sqlWac}, current_stock = COALESCE(current_stock, 0) + ?, updated_at = ? WHERE id = ?${tenantWhere}`
          ).bind(...ingBinds) as unknown as CanonicalD1Statement
        );
      } else if (opts.withTenantCol) {
        stmts.push(
          db.prepare(
            "UPDATE ingredients SET current_stock = current_stock + ?, cost_per_unit = ?, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(plan.receivedQuantity, plan.nextCost, now, plan.ingredientId, effectiveTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(
            'UPDATE ingredients SET current_stock = current_stock + ?, cost_per_unit = ?, updated_at = ? WHERE id = ?'
          ).bind(plan.receivedQuantity, plan.nextCost, now, plan.ingredientId) as unknown as CanonicalD1Statement
        );
      }

      if (opts.withExtendedCols && opts.withTenantCol) {
        stmts.push(
          db.prepare(
            `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_by, created_at, tenant_id, unit_cost, receipt_key)
             VALUES (?, ?, 'purchase_receipt', ?, ?, 'purchase_order', ?, ?, ?, ?, ?, ?)`
          ).bind(
            plan.movId,
            plan.ingredientId,
            plan.receivedQuantity,
            receiptKey,
            `Received from PO ${poId}`,
            options?.receivedBy || 'system',
            now,
            effectiveTenant,
            plan.unitPrice,
            plan.lineReceiptKey
          ) as unknown as CanonicalD1Statement
        );
      } else if (opts.withTenantCol) {
        stmts.push(
          db.prepare(
            `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_by, created_at, tenant_id)
             VALUES (?, ?, 'purchase_receipt', ?, ?, 'purchase_order', ?, ?, ?, ?)`
          ).bind(
            plan.movId,
            plan.ingredientId,
            plan.receivedQuantity,
            receiptKey,
            `Received from PO ${poId}`,
            options?.receivedBy || 'system',
            now,
            effectiveTenant
          ) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(
            `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_by, created_at)
             VALUES (?, ?, 'purchase_receipt', ?, ?, 'purchase_order', ?, ?, ?)`
          ).bind(
            plan.movId,
            plan.ingredientId,
            plan.receivedQuantity,
            receiptKey,
            `Received from PO ${poId}`,
            options?.receivedBy || 'system',
            now
          ) as unknown as CanonicalD1Statement
        );
      }

      if (opts.withMirror) {
        const hasInvUnitCost = Boolean(invCols?.has('unit_cost'));
        if (opts.withSqlAtomic) {
          const priorCostExpr = hasInvUnitCost
            ? 'MAX(0, COALESCE(cost_per_unit, unit_cost, 0))'
            : 'MAX(0, COALESCE(cost_per_unit, 0))';
          const invSqlWac = `ROUND((1.0 * ((MAX(0, COALESCE(current_stock, 0)) * ${priorCostExpr}) + (? * ?))) / (MAX(0, COALESCE(current_stock, 0)) + ?), 2)`;
          const invSetParts = [`cost_per_unit = ${invSqlWac}`];
          const invBinds: unknown[] = [plan.receivedQuantity, plan.unitPrice, plan.receivedQuantity];
          if (hasInvUnitCost) {
            invSetParts.push(`unit_cost = ${invSqlWac}`);
            invBinds.push(plan.receivedQuantity, plan.unitPrice, plan.receivedQuantity);
          }
          invSetParts.push('current_stock = COALESCE(current_stock, 0) + ?', 'updated_at = ?');
          invBinds.push(plan.receivedQuantity, now, plan.ingredientId);
          if (opts.withTenantCol) invBinds.push(effectiveTenant);
          stmts.push(
            db.prepare(
              `UPDATE inventory_items SET ${invSetParts.join(', ')} WHERE id = ?${tenantWhere}`
            ).bind(...invBinds) as unknown as CanonicalD1Statement
          );
        } else {
          const invSetParts = ['current_stock = COALESCE(current_stock, 0) + ?', 'cost_per_unit = ?'];
          const invBinds: unknown[] = [plan.receivedQuantity, plan.nextCost];
          if (hasInvUnitCost) {
            invSetParts.push('unit_cost = ?');
            invBinds.push(plan.nextCost);
          }
          invSetParts.push('updated_at = ?');
          invBinds.push(now, plan.ingredientId);
          if (opts.withTenantCol) invBinds.push(effectiveTenant);
          stmts.push(
            db.prepare(
              `UPDATE inventory_items SET ${invSetParts.join(', ')} WHERE id = ?${tenantWhere}`
            ).bind(...invBinds) as unknown as CanonicalD1Statement
          );
        }
        if (opts.withTenantCol) {
          stmts.push(
            db.prepare(
              `INSERT INTO inventory_transactions (id, item_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id)
               SELECT ?, ?, 'in', ?, ?, 'purchase', ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
            ).bind(plan.txId, plan.ingredientId, plan.receivedQuantity, poId, `Received from PO ${poId}`, now, effectiveTenant, plan.ingredientId, effectiveTenant) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db.prepare(
              `INSERT INTO inventory_transactions (id, item_id, type, quantity, reference_id, reference_type, notes, created_at)
               SELECT ?, ?, 'in', ?, ?, 'purchase', ?, ?
               WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
            ).bind(plan.txId, plan.ingredientId, plan.receivedQuantity, poId, `Received from PO ${poId}`, now, plan.ingredientId) as unknown as CanonicalD1Statement
          );
        }
      }
    }

    const poStatusIndex = stmts.length;
    if (opts.withSqlAtomic) {
      const statusSql = `CASE WHEN NOT EXISTS (
        SELECT 1 FROM purchase_order_items
        WHERE purchase_order_id = ?
          AND quantity IS NOT NULL
          AND quantity > 0
          AND COALESCE(received_quantity, 0) < quantity
      ) THEN 'received' ELSE 'partially_received' END`;
      if (opts.withTenantCol) {
        stmts.push(
          db.prepare(
            `UPDATE purchase_orders SET status = ${statusSql}, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          ).bind(poId, now, poId, effectiveTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(
            `UPDATE purchase_orders SET status = ${statusSql}, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled')`
          ).bind(poId, now, poId) as unknown as CanonicalD1Statement
        );
      }
      if (opts.withGuard) {
        stmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
      } else if (hasRealBatch) {
        stmts.push(
          db.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END AS po_state_guard') as unknown as CanonicalD1Statement
        );
      }
    } else if (opts.withTenantCol) {
      stmts.push(
        db.prepare(
          "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        ).bind(nextStatus, now, poId, effectiveTenant) as unknown as CanonicalD1Statement
      );
      if (opts.withGuard) {
        stmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
      } else if (hasRealBatch) {
        stmts.push(
          db.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END AS po_state_guard') as unknown as CanonicalD1Statement
        );
      }
    } else {
      stmts.push(
        db.prepare(
          "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled')"
        ).bind(nextStatus, now, poId) as unknown as CanonicalD1Statement
      );
      if (opts.withGuard) {
        stmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
      } else if (hasRealBatch) {
        stmts.push(
          db.prepare('SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END AS po_state_guard') as unknown as CanonicalD1Statement
        );
      }
    }

    return { stmts, poiIndices, poStatusIndex };
  };

  const rollbackPartialReceipt = async (appliedCount: number) => {
    for (let j = 0; j < appliedCount; j++) {
      const plan = linePlans[j];
      await db.prepare(
        "UPDATE ingredients SET current_stock = MAX(0, current_stock - ?), updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(plan.receivedQuantity, now, plan.ingredientId, effectiveTenant).run().catch(async () => {
        if (effectiveTenant === 'default') {
          await db.prepare(
            'UPDATE ingredients SET current_stock = MAX(0, current_stock - ?), updated_at = ? WHERE id = ?'
          ).bind(plan.receivedQuantity, now, plan.ingredientId).run().catch(() => {});
        }
      });
      await db.prepare(
        "UPDATE purchase_order_items SET received_quantity = MAX(0, COALESCE(received_quantity, 0) - ?) WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(plan.receivedQuantity, plan.poi.id, effectiveTenant).run().catch(async () => {
        if (effectiveTenant === 'default') {
          await db.prepare(
            'UPDATE purchase_order_items SET received_quantity = MAX(0, COALESCE(received_quantity, 0) - ?) WHERE id = ?'
          ).bind(plan.receivedQuantity, plan.poi.id).run().catch(() => {});
        }
      });
      await db.prepare('DELETE FROM stock_movements WHERE id = ?').bind(plan.movId).run().catch(() => {});
    }
  };

  const canonicalDb = db as unknown as CanonicalD1Database;
  const [poCols, poiCols, ingCols, guardCols, smCols, invCols, itxCols] = await Promise.all([
    getTableColumns(canonicalDb, 'purchase_orders'),
    getTableColumns(canonicalDb, 'purchase_order_items'),
    getTableColumns(canonicalDb, 'ingredients'),
    getTableColumns(canonicalDb, 'inventory_mutation_guards'),
    getTableColumns(canonicalDb, 'stock_movements'),
    getTableColumns(canonicalDb, 'inventory_items'),
    getTableColumns(canonicalDb, 'inventory_transactions'),
  ]);

  let attempts: Array<{ withGuard: boolean; withSqlAtomic: boolean; withExtendedCols: boolean; withTenantCol: boolean; withMirror: boolean }>;
  if (ingCols) {
    const effectiveTenantCol =
      Boolean(effectiveTenant) &&
      ingCols.has('tenant_id') &&
      (!poCols || poCols.has('tenant_id')) &&
      (!poiCols || poiCols.has('tenant_id')) &&
      (!smCols || smCols.has('tenant_id'));
    const effectiveMirror = Boolean(
      invCols &&
      itxCols &&
      (!effectiveTenantCol || (invCols.has('tenant_id') && itxCols.has('tenant_id')))
    );
    attempts = [
      {
        withGuard: Boolean(guardCols),
        withSqlAtomic: Boolean(guardCols),
        withExtendedCols: Boolean(smCols && smCols.has('unit_cost') && smCols.has('receipt_key')),
        withTenantCol: effectiveTenantCol,
        withMirror: effectiveMirror,
      },
    ];
  } else {
    attempts = [
      { withGuard: true, withSqlAtomic: false, withExtendedCols: true, withTenantCol: Boolean(effectiveTenant), withMirror: true },
      { withGuard: true, withSqlAtomic: false, withExtendedCols: true, withTenantCol: Boolean(effectiveTenant), withMirror: false },
      { withGuard: false, withSqlAtomic: false, withExtendedCols: false, withTenantCol: Boolean(effectiveTenant), withMirror: true },
      { withGuard: false, withSqlAtomic: false, withExtendedCols: false, withTenantCol: Boolean(effectiveTenant), withMirror: false },
    ];
    if (effectiveTenant === 'default') {
      attempts.push({ withGuard: false, withSqlAtomic: false, withExtendedCols: false, withTenantCol: false, withMirror: false });
    }
  }

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    const { stmts, poiIndices, poStatusIndex } = buildReceiptBatch(attempt);
    try {
      let results: Array<{ meta?: { changes?: number }; results?: unknown[] }> | null = null;
      if (hasRealBatch) {
        const batchRes = await (db as unknown as CanonicalD1Database).batch!(stmts);
        if (Array.isArray(batchRes) && batchRes.length > 0) {
          results = batchRes;
        }
      }
      if (!results) {
        // Sequential execution for test doubles without real batch transactions
        results = [];
        let appliedLines = 0;
        for (let s = 0; s < stmts.length; s++) {
          const stmt = stmts[s];
          const res = typeof stmt.run === 'function' ? await stmt.run() : { meta: { changes: 1 } };
          results.push(res);
          if (poiIndices.includes(s)) {
            if (res?.meta && typeof res.meta.changes === 'number' && res.meta.changes === 0) {
              await rollbackPartialReceipt(appliedLines);
              return { ok: false, error: 'Cannot receive more than ordered quantity' };
            }
            appliedLines += 1;
          }
        }
      }

      for (let lineIdx = 0; lineIdx < poiIndices.length; lineIdx++) {
        const idx = poiIndices[lineIdx];
        const changes = results[idx]?.meta?.changes;
        if (typeof changes === 'number' && changes === 0) {
          await rollbackPartialReceipt(lineIdx);
          return { ok: false, error: 'Cannot receive more than ordered quantity' };
        }
      }
      const poChanges = results[poStatusIndex]?.meta?.changes;
      if (typeof poChanges === 'number' && poChanges === 0) {
        await rollbackPartialReceipt(linePlans.length);
        return { ok: false, error: 'already_fully_received' };
      }

      let committedStatus: 'partially_received' | 'received' = nextStatus;
      if (attempt.withSqlAtomic) {
        const refreshedPo = await db
          .prepare('SELECT status FROM purchase_orders WHERE id = ?')
          .bind(poId)
          .first<{ status?: string }>()
          .catch(() => null);
        if (refreshedPo?.status === 'received' || refreshedPo?.status === 'partially_received') {
          committedStatus = refreshedPo.status;
        }
      }

      return { ok: true, alreadyReceived: false, status: committedStatus, receivedItems: receivedSummaries };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { ok: true, alreadyReceived: true, status: po.status as any, receivedItems: [] };
      }
      if (isCasConflictError(err)) {
        return { ok: false, error: 'Cannot receive more than ordered quantity' };
      }
      if (isSchemaCompatError(err) && i < attempts.length - 1) {
        continue;
      }
      throw err;
    }
  }

  return { ok: false, error: 'Failed to receive purchase order' };
}

export async function cancelPurchaseOrder(db: D1Database, poId: string, tenantId?: string) {
  const rawNormTenant = tenantId && tenantId.trim() ? tenantId.trim() : 'default';
  const normTenant = rawNormTenant.toLowerCase() === 'hq' ? '*' : rawNormTenant;
  const po = await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(poId).first<{ id: string; status: string; tenant_id?: string | null }>();
  if (!po || !matchesTenantRow(po, normTenant)) return { ok: false, error: 'purchase_order_not_found' };
  if (po.status === 'received') return { ok: false, error: 'cannot_cancel_received_order' };
  if (po.status === 'partially_received') return { ok: false, error: 'cannot_cancel_partially_received_order' };

  const rawPoTenant = po.tenant_id && String(po.tenant_id).trim() ? String(po.tenant_id).trim() : '';
  const effectiveTenant = normTenant !== '*'
    ? normTenant
    : rawPoTenant && rawPoTenant !== '*' && rawPoTenant.toLowerCase() !== 'hq'
      ? rawPoTenant
      : 'default';
  const now = new Date().toISOString();
  if (effectiveTenant && effectiveTenant !== '*') {
    try {
      await db.prepare(
        "UPDATE purchase_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(now, poId, effectiveTenant).run();
    } catch (err) {
      if (effectiveTenant !== 'default') throw err;
      await db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now, poId).run();
    }
  } else {
    await db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = ? WHERE id = ?")
      .bind(now, poId).run();
  }
  return { ok: true };
}

export function mapSupplierToErpnext(supplier: { id: string; name: string; taxId?: string; address?: string; phone?: string }) {
  return {
    supplier_name: supplier.name,
    supplier_type: 'Company',
    tax_id: supplier.taxId || '',
    address_line1: supplier.address || '',
    mobile_no: supplier.phone || '',
  };
}
