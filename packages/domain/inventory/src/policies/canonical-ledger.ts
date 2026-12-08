export interface CanonicalD1Statement {
  bind: (...args: unknown[]) => CanonicalD1Statement;
  all?: <T = Record<string, unknown>>() => Promise<{ results?: T[] }>;
  first?: <T = Record<string, unknown>>() => Promise<T | null>;
  run?: () => Promise<{ meta?: { changes?: number } }>;
}

export interface CanonicalD1Database {
  prepare: (sql: string) => CanonicalD1Statement;
  batch?: (stmts: CanonicalD1Statement[]) => Promise<Array<{ meta?: { changes?: number }; results?: unknown[] }>>;
}

export type InventoryTransactionType = 'in' | 'out' | 'adjust' | 'waste' | 'reserve' | 'release';
export type InventoryTransactionRefType = 'order' | 'purchase' | 'adjustment' | 'waste_report' | 'sync';

export interface MirrorItemSnapshot {
  id: string;
  sku: string;
  name: string;
  category?: string | null;
  unit: string;
  minStock?: number;
  maxStock?: number;
  costPerUnit?: number;
  supplierId?: string | null;
  supplierName?: string | null;
  isActive?: number;
}

export interface AtomicStockMutationInput {
  db: CanonicalD1Database;
  tenantId: string;
  ingredientId: string;
  delta: number;
  movementType: string;
  unitCost?: number;
  receiptKey?: string | null;
  referenceId?: string | null;
  referenceType?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  allowNegative?: boolean;
  newWeightedCost?: number;
  hasTenantCol?: boolean;
  mirrorItem?: MirrorItemSnapshot;
  now?: string;
  // Optimistic CAS preconditions for target-stock stocktakes. When supplied,
  // the authoritative UPDATE is guarded so zero matched rows returns CONFLICT
  // instead of silently applying a stale delta.
  expectedStock?: number | null;
  expectedUpdatedAt?: string | null;
}

export interface AtomicStockMutationResult {
  ok: boolean;
  idempotent?: boolean;
  code?: 'CONFLICT' | 'ERROR';
  movementId?: string;
  transactionId?: string;
  error?: string;
}

const VALID_TABLE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/**
 * Introspects existing columns for a SQLite/D1 table via `PRAGMA table_info`.
 * Returns `null` when the underlying mock DB does not implement `PRAGMA table_info`
 * (or the table does not exist), allowing callers to build exact-column batches
 * without relying on partial-batch retries.
 */
export async function getTableColumns(
  db: CanonicalD1Database,
  tableName: string
): Promise<Set<string> | null> {
  if (!VALID_TABLE_IDENT.test(tableName)) return null;
  try {
    const res = await db.prepare(`PRAGMA table_info(${tableName})`).all?.<{ name?: string }>();
    const names = (res?.results || [])
      .map((r) => String(r?.name || '').trim())
      .filter(Boolean);
    return names.length > 0 ? new Set(names) : null;
  } catch {
    return null;
  }
}

/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) so untrusted strings are matched literally
 * when paired with `ESCAPE '\'`.
 */
export function escapeLikePattern(input: string): string {
  return String(input ?? '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Weighted Average Cost (WAC) on purchase order receipt:
 *   newCost = ((max(0, currentStock) * currentUnitCost) + (receivedQty * receiptUnitPrice))
 *             / (max(0, currentStock) + receivedQty)
 */
export function calculateWeightedAverageCost(
  currentStock: number,
  currentUnitCost: number,
  receivedQty: number,
  receiptUnitPrice: number
): number {
  const safeCost = Number.isFinite(currentUnitCost) && currentUnitCost >= 0 ? currentUnitCost : 0;
  const safeReceiptPrice = Number.isFinite(receiptUnitPrice) && receiptUnitPrice >= 0 ? receiptUnitPrice : safeCost;
  if (!Number.isFinite(receivedQty) || receivedQty <= 0) {
    return Math.round(safeCost * 100) / 100;
  }
  const effectiveStock = Number.isFinite(currentStock) ? Math.max(0, currentStock) : 0;
  const totalQty = effectiveStock + receivedQty;
  if (totalQty <= 0) {
    return Math.round(safeReceiptPrice * 100) / 100;
  }
  const weighted = (effectiveStock * safeCost + receivedQty * safeReceiptPrice) / totalQty;
  return Math.round(weighted * 100) / 100;
}

export function mapMovementToTransactionType(movementType: string): InventoryTransactionType {
  const normalized = String(movementType || '').trim().toLowerCase();
  switch (normalized) {
    case 'in':
    case 'purchase':
    case 'purchase_receipt':
    case 'receive':
    case 'return':
    case 'restock':
    case 'transfer_in':
      return 'in';
    case 'out':
    case 'consumption':
    case 'order_deduction':
    case 'deduction':
    case 'usage':
    case 'sale':
    case 'transfer_out':
      return 'out';
    case 'waste':
    case 'spoilage':
    case 'damage':
    case 'expired':
      return 'waste';
    case 'reserve':
      return 'reserve';
    case 'release':
    case 'reversal':
    case 'in_reversal':
      return 'release';
    default:
      return 'adjust';
  }
}

export function mapMovementReferenceType(referenceType?: string | null): InventoryTransactionRefType | null {
  const normalized = String(referenceType || '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'order') return 'order';
  if (normalized === 'purchase' || normalized === 'purchase_order' || normalized === 'po') return 'purchase';
  if (normalized === 'adjustment' || normalized === 'manual' || normalized === 'stocktake') return 'adjustment';
  if (normalized === 'waste' || normalized === 'waste_report' || normalized === 'spoilage') return 'waste_report';
  if (normalized === 'sync' || normalized === 'erpnext') return 'sync';
  return null;
}

export function isSchemaCompatError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('no such table') ||
    msg.includes('no such column') ||
    msg.includes('has no column named')
  );
}

export function isCasConflictError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('inv_stock_cas_conflict') ||
    msg.includes('inv_po_state_conflict') ||
    msg.includes('check constraint failed')
  );
}

export function isUniqueConstraintError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
  return msg.includes('unique constraint failed') || msg.includes('sqlite_constraint_unique');
}

export function buildStockGuardStmt(db: CanonicalD1Database): CanonicalD1Statement {
  return db.prepare(
    'INSERT INTO inventory_mutation_guards (stock_ok) SELECT 0 WHERE changes() = 0'
  );
}

/**
 * Builds an optimistic-CAS WHERE clause and bind list from an optional
 * snapshot of column -> expected value. Only supplied (non-null/non-undefined)
 * columns generate predicates, so a partially-specified expectation never
 * silently coerces missing columns to SQL literals. All bindings are coerced
 * to number or string to preserve NULL semantics.
 *
 * Returns `{ where, binds }` where `where` is empty string when no predicates
 * apply.
 */
export function buildCasWhere(
  snapshot: Record<string, number | string | null | undefined>
): { where: string; binds: (string | number)[] } {
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  for (const [col, val] of Object.entries(snapshot)) {
    if (val === undefined || val === null) continue;
    parts.push(` ${col} = ?`);
    binds.push(typeof val === 'number' ? val : String(val));
  }
  return { where: parts.length > 0 ? ' AND' + parts.join(' AND ') : '', binds };
}

export function buildPoStateGuardStmt(db: CanonicalD1Database): CanonicalD1Statement {
  return db.prepare(
    'INSERT INTO inventory_mutation_guards (po_state_ok) SELECT 0 WHERE changes() = 0'
  );
}

export async function runAtomicBatch(
  db: CanonicalD1Database,
  stmts: CanonicalD1Statement[]
): Promise<Array<{ meta?: { changes?: number }; results?: unknown[] }>> {
  if (typeof db.batch === 'function') {
    const res = await db.batch(stmts);
    if (Array.isArray(res) && (res.length > 0 || stmts.length === 0)) {
      return res;
    }
  }
  const results: Array<{ meta?: { changes?: number }; results?: unknown[] }> = [];
  for (const stmt of stmts) {
    if (typeof stmt.run === 'function') {
      results.push(await stmt.run());
    } else {
      results.push({ meta: { changes: 0 } });
    }
  }
  return results;
}

/**
 * Executes a single canonical ingredient stock mutation atomically across:
 *   1. `ingredients` (with optional CAS floor guard + WAC cost update)
 *   2. `inventory_mutation_guards` (aborts entire D1 batch on 0-row CAS conflict)
 *   3. `stock_movements` (canonical ledger with `unit_cost` and `receipt_key`)
 *   4. `inventory_items` + `inventory_transactions` (synchronized mirror)
 */
export async function executeAtomicStockMutation(
  input: AtomicStockMutationInput
): Promise<AtomicStockMutationResult> {
  const {
    db,
    tenantId,
    ingredientId,
    delta,
    movementType,
    unitCost = 0,
    receiptKey = null,
    referenceId = null,
    referenceType = null,
    notes = null,
    createdBy = null,
    allowNegative = false,
    newWeightedCost,
    hasTenantCol = true,
    now = new Date().toISOString(),
    expectedStock,
    expectedUpdatedAt,
  } = input;

  const movementId = crypto.randomUUID();
  const txId = crypto.randomUUID();
  const txType = mapMovementToTransactionType(movementType);
  const txRefType = mapMovementReferenceType(referenceType);
  const safeCost = Number.isFinite(unitCost) && unitCost >= 0 ? unitCost : 0;
  const hasCostUpdate = typeof newWeightedCost === 'number' && Number.isFinite(newWeightedCost) && newWeightedCost >= 0;
  const needsFloorCheck = delta < 0 && !allowNegative;
  const stockExpr = allowNegative ? 'COALESCE(current_stock, 0) + ?' : 'MAX(0, COALESCE(current_stock, 0) + ?)';

  const buildStmts = (opts: {
    withGuard: boolean;
    withExtendedCols: boolean;
    withTenantCol: boolean;
    withMirror: boolean;
    mirrorHasUnitCost?: boolean;
  }): CanonicalD1Statement[] => {
    const stmts: CanonicalD1Statement[] = [];
    const tenantWhere = opts.withTenantCol
      ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      : '';
    const floorWhere = needsFloorCheck ? ' AND COALESCE(current_stock, 0) + ? >= 0' : '';

    // Optimistic CAS: guard the authoritative ingredient update against the
    // supplied snapshot so a stale delta is rejected with CONFLICT instead of
    // being silently applied on top of a concurrent mutation.
    const { where: casWhere, binds: casBinds } = buildCasWhere({
      ...(expectedStock !== undefined && expectedStock !== null ? { current_stock: expectedStock } : {}),
      ...(expectedUpdatedAt !== undefined && expectedUpdatedAt !== null ? { updated_at: expectedUpdatedAt } : {}),
    });

    const ingSet = hasCostUpdate
      ? `current_stock = ${stockExpr}, cost_per_unit = ?, updated_at = ?`
      : `current_stock = ${stockExpr}, updated_at = ?`;
    const ingBinds: unknown[] = [delta];
    if (hasCostUpdate) ingBinds.push(newWeightedCost);
    ingBinds.push(now, ingredientId);
    if (opts.withTenantCol) ingBinds.push(tenantId);
    ingBinds.push(...casBinds);
    if (needsFloorCheck) ingBinds.push(delta);

    stmts.push(
      db.prepare(`UPDATE ingredients SET ${ingSet} WHERE id = ?${tenantWhere}${casWhere}${floorWhere}`).bind(...ingBinds)
    );

    if (opts.withGuard) {
      stmts.push(buildStockGuardStmt(db));
    }

    if (opts.withExtendedCols && opts.withTenantCol) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO stock_movements (
               id, ingredient_id, type, quantity,
               reference_id, reference_type, notes, created_by, created_at, tenant_id,
               unit_cost, receipt_key
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            movementId,
            ingredientId,
            movementType,
            delta,
            referenceId,
            referenceType,
            notes,
            createdBy,
            now,
            tenantId,
            safeCost,
            receiptKey
          )
      );
    } else if (opts.withTenantCol) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO stock_movements (
               id, ingredient_id, type, quantity,
               reference_id, reference_type, notes, created_by, created_at, tenant_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            movementId,
            ingredientId,
            movementType,
            delta,
            referenceId,
            referenceType,
            notes,
            createdBy,
            now,
            tenantId
          )
      );
    } else {
      stmts.push(
        db
          .prepare(
            `INSERT INTO stock_movements (
               id, ingredient_id, type, quantity,
               reference_id, reference_type, notes, created_by, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(
            movementId,
            ingredientId,
            movementType,
            delta,
            referenceId,
            referenceType,
            notes,
            createdBy,
            now
          )
      );
    }

    if (opts.withMirror) {
      const mirrorSetParts = [`current_stock = ${stockExpr}`];
      const mirrorBinds: unknown[] = [delta];
      if (hasCostUpdate) {
        mirrorSetParts.push('cost_per_unit = ?');
        mirrorBinds.push(newWeightedCost);
        if (opts.mirrorHasUnitCost) {
          mirrorSetParts.push('unit_cost = ?');
          mirrorBinds.push(newWeightedCost);
        }
      }
      mirrorSetParts.push('updated_at = ?');
      mirrorBinds.push(now, ingredientId);
      if (opts.withTenantCol) mirrorBinds.push(tenantId);
      mirrorBinds.push(...casBinds);
      if (needsFloorCheck) mirrorBinds.push(delta);

      stmts.push(
        db
          .prepare(`UPDATE inventory_items SET ${mirrorSetParts.join(', ')} WHERE id = ?${tenantWhere}${casWhere}${floorWhere}`)
          .bind(...mirrorBinds)
      );

      if (opts.withTenantCol) {
        stmts.push(
          db
            .prepare(
              `INSERT INTO inventory_transactions (
                 id, item_id, type, quantity, reference_id, reference_type, notes, created_at, tenant_id
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM inventory_items WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
               )`
            )
            .bind(
              txId,
              ingredientId,
              txType,
              delta,
              referenceId,
              txRefType,
              notes,
              now,
              tenantId,
              ingredientId,
              tenantId
            )
        );
      } else {
        stmts.push(
          db
            .prepare(
              `INSERT INTO inventory_transactions (
                 id, item_id, type, quantity, reference_id, reference_type, notes, created_at
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
            )
            .bind(txId, ingredientId, txType, delta, referenceId, txRefType, notes, now, ingredientId)
        );
      }
    }

    return stmts;
  };

  const [ingCols, guardCols, smCols, invCols, itxCols] = await Promise.all([
    getTableColumns(db, 'ingredients'),
    getTableColumns(db, 'inventory_mutation_guards'),
    getTableColumns(db, 'stock_movements'),
    getTableColumns(db, 'inventory_items'),
    getTableColumns(db, 'inventory_transactions'),
  ]);

  let attempts: Array<{
    withGuard: boolean;
    withExtendedCols: boolean;
    withTenantCol: boolean;
    withMirror: boolean;
    mirrorHasUnitCost?: boolean;
  }>;

  if (ingCols) {
    const effectiveTenantCol = hasTenantCol && ingCols.has('tenant_id') && (!smCols || smCols.has('tenant_id'));
    const effectiveMirror = Boolean(
      invCols &&
      itxCols &&
      (!effectiveTenantCol || (invCols.has('tenant_id') && itxCols.has('tenant_id')))
    );
    attempts = [
      {
        withGuard: Boolean(guardCols),
        withExtendedCols: Boolean(smCols && smCols.has('unit_cost') && smCols.has('receipt_key')),
        withTenantCol: effectiveTenantCol,
        withMirror: effectiveMirror,
        mirrorHasUnitCost: Boolean(invCols?.has('unit_cost')),
      },
    ];
  } else {
    attempts = [
      { withGuard: true, withExtendedCols: true, withTenantCol: hasTenantCol, withMirror: true },
      { withGuard: true, withExtendedCols: true, withTenantCol: hasTenantCol, withMirror: false },
      { withGuard: false, withExtendedCols: false, withTenantCol: hasTenantCol, withMirror: true },
      { withGuard: false, withExtendedCols: false, withTenantCol: hasTenantCol, withMirror: false },
    ];
    if (hasTenantCol && tenantId === 'default') {
      attempts.push({ withGuard: false, withExtendedCols: false, withTenantCol: false, withMirror: false });
    }
  }

  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      const results = await runAtomicBatch(db, buildStmts(attempt));
      const updateChanges = results[0]?.meta?.changes;
      if (typeof updateChanges === 'number' && updateChanges === 0) {
        return { ok: false, code: 'CONFLICT', error: 'Concurrent stock modification or insufficient stock' };
      }
      return { ok: true, movementId, transactionId: txId };
    } catch (err) {
      if (isCasConflictError(err)) {
        return { ok: false, code: 'CONFLICT', error: 'Concurrent stock modification or insufficient stock' };
      }
      if (isUniqueConstraintError(err)) {
        return { ok: true, idempotent: true, movementId, transactionId: txId };
      }
      if (isSchemaCompatError(err) && i < attempts.length - 1) {
        continue;
      }
      return {
        ok: false,
        code: 'ERROR',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: false, code: 'ERROR', error: 'Failed to execute stock mutation' };
}
