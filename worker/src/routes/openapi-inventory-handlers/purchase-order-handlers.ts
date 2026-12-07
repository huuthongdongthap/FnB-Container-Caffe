import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from '../../types/env';
import { InventoryRoutes } from '../../schemas/inventory';
import { getDatabase, matchesTenantRow } from '../../lib/db';
import { checkSupplierTenant } from './supplier-handlers';
import {
  FORBIDDEN_TENANT_SENTINEL,
  INVENTORY_PO_RECEIVE_ROLES,
  INVENTORY_READ_ROLES,
  resolveInventoryTenant,
  verifyInventoryAccess,
} from './inventory-auth';
import {
  buildPoStateGuardStmt,
  calculateWeightedAverageCost,
  escapeLikePattern,
  isCasConflictError,
  isSchemaCompatError,
  isUniqueConstraintError,
  runAtomicBatch,
  type CanonicalD1Database,
  type CanonicalD1Statement,
} from '@aura/domain-inventory';

const PO_READ_ROLES = [...INVENTORY_READ_ROLES];
const PO_MUTATION_ROLES = ['owner', 'manager', 'admin'];
const PO_RECEIVE_ROLES = [...INVENTORY_PO_RECEIVE_ROLES];

async function getTableColumns(db: any, tableName: string): Promise<Set<string>> {
  try {
    const res = await db.prepare(`PRAGMA table_info(${tableName})`).all();
    const cols = new Set<string>();
    for (const row of (res?.results || []) as Array<{ name?: string }>) {
      if (row?.name) cols.add(String(row.name));
    }
    return cols;
  } catch {
    return new Set<string>();
  }
}

async function hasMutationGuardsTable(db: any): Promise<boolean> {
  try {
    const row = (await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_mutation_guards'")
      .first()) as { name?: string } | null;
    return row?.name === 'inventory_mutation_guards';
  } catch {
    return false;
  }
}

export { FORBIDDEN_TENANT_SENTINEL };

export function resolveOpenApiIngredientTenant(c: any): string {
  return resolveInventoryTenant(c);
}

async function verifyPurchaseOrderAccess(
  c: any,
  allowedRoles: readonly string[],
): Promise<{ user: { id: string; role: string; tenantId?: string }; errorResponse: null } | { user: null; errorResponse: Response }> {
  const res = await verifyInventoryAccess(c, allowedRoles);
  if (res.errorResponse) return { user: null, errorResponse: res.errorResponse };
  return { user: res.user, errorResponse: null };
}

async function checkIngredientTenant(
  db: any,
  id: string,
  row: Record<string, unknown>,
  tenantId: string
): Promise<boolean> {
  const normTenant = (tenantId || '').trim() || 'default';
  if (normTenant === '*') return true;
  if ('tenant_id' in row && row.tenant_id !== undefined) {
    return matchesTenantRow(row, normTenant);
  }
  const invRow = (await db
    .prepare('SELECT id, tenant_id FROM inventory_items WHERE id = ?')
    .bind(id)
    .first()
    .catch(() => null)) as Record<string, unknown> | null;
  if (invRow && 'tenant_id' in invRow && invRow.tenant_id !== undefined) {
    return matchesTenantRow(invRow, normTenant);
  }
  return normTenant === 'default';
}

async function checkPurchaseOrderTenant(
  db: any,
  po: Record<string, unknown>,
  tenantId: string
): Promise<boolean> {
  const normTenant = (tenantId || '').trim() || 'default';
  if (normTenant === '*') return true;
  if ('tenant_id' in po && po.tenant_id !== undefined) {
    return matchesTenantRow(po, normTenant);
  }
  const poId = String(po.id || '');
  if (poId) {
    const itemRow = (await db
      .prepare('SELECT ingredient_id FROM purchase_order_items WHERE purchase_order_id = ? LIMIT 1')
      .bind(poId)
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    if (itemRow && itemRow.ingredient_id) {
      return checkIngredientTenant(db, String(itemRow.ingredient_id), itemRow, normTenant);
    }
  }
  if (po.supplier_id) {
    const supRow = (await db
      .prepare('SELECT * FROM suppliers WHERE id = ?')
      .bind(String(po.supplier_id))
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    if (supRow && 'tenant_id' in supRow && supRow.tenant_id !== undefined) {
      return matchesTenantRow(supRow, normTenant);
    }
  }
  if (po.created_by) {
    const userRow = (await db
      .prepare('SELECT id, tenant_id FROM users WHERE id = ?')
      .bind(String(po.created_by))
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    if (userRow && 'tenant_id' in userRow && userRow.tenant_id !== undefined) {
      return matchesTenantRow(userRow, normTenant);
    }
  }
  return normTenant === 'default';
}

function normalizeConcreteTenant(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'hq') return undefined;
  return trimmed;
}

async function resolvePurchaseOrderConcreteTenant(
  db: any,
  po: Record<string, unknown>,
  tenantId: string
): Promise<string> {
  const fromPo = normalizeConcreteTenant(po.tenant_id);
  if (fromPo) return fromPo;
  if (tenantId !== '*' && tenantId.toLowerCase() !== 'hq') {
    return normalizeConcreteTenant(tenantId) || 'default';
  }
  const poId = String(po.id || '');
  if (poId) {
    const itemRow = (await db
      .prepare('SELECT ingredient_id, tenant_id FROM purchase_order_items WHERE purchase_order_id = ? LIMIT 1')
      .bind(poId)
      .first()
      .catch(() =>
        db
          .prepare('SELECT ingredient_id FROM purchase_order_items WHERE purchase_order_id = ? LIMIT 1')
          .bind(poId)
          .first()
          .catch(() => null)
      )) as Record<string, unknown> | null;
    const fromItem = normalizeConcreteTenant(itemRow?.tenant_id);
    if (fromItem) return fromItem;
    if (itemRow?.ingredient_id) {
      const ingRow = (await db
        .prepare('SELECT tenant_id FROM ingredients WHERE id = ?')
        .bind(String(itemRow.ingredient_id))
        .first()
        .catch(() => null)) as Record<string, unknown> | null;
      const fromIng = normalizeConcreteTenant(ingRow?.tenant_id);
      if (fromIng) return fromIng;
      const invRow = (await db
        .prepare('SELECT tenant_id FROM inventory_items WHERE id = ?')
        .bind(String(itemRow.ingredient_id))
        .first()
        .catch(() => null)) as Record<string, unknown> | null;
      const fromInv = normalizeConcreteTenant(invRow?.tenant_id);
      if (fromInv) return fromInv;
    }
  }
  if (po.supplier_id) {
    const supRow = (await db
      .prepare('SELECT tenant_id FROM suppliers WHERE id = ?')
      .bind(String(po.supplier_id))
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    const fromSup = normalizeConcreteTenant(supRow?.tenant_id);
    if (fromSup) return fromSup;
  }
  if (poId) {
    const auditRow = (await db
      .prepare(
        "SELECT tenant_id FROM audit_logs WHERE (entity_id = ? OR resource_id = ?) AND tenant_id IS NOT NULL AND TRIM(tenant_id) != '' AND TRIM(tenant_id) != '*' ORDER BY created_at DESC LIMIT 1"
      )
      .bind(poId, poId)
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    const fromAudit = normalizeConcreteTenant(auditRow?.tenant_id);
    if (fromAudit) return fromAudit;
  }
  return 'default';
}

async function fetchTenantScopedPoItems(db: any, poId: string, effectiveTenant: string): Promise<any[]> {
  let items: any[] = [];
  try {
    const res = await db
      .prepare(
        'SELECT * FROM purchase_order_items WHERE purchase_order_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), ?) = ?'
      )
      .bind(poId, effectiveTenant, effectiveTenant)
      .all();
    items = res.results || [];
  } catch {
    try {
      const res = await db
        .prepare('SELECT * FROM purchase_order_items WHERE po_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), ?) = ?')
        .bind(poId, effectiveTenant, effectiveTenant)
        .all();
      items = res.results || [];
    } catch {
      try {
        const res = await db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?').bind(poId).all();
        items = res.results || [];
      } catch {
        try {
          const res = await db.prepare('SELECT * FROM purchase_order_items WHERE po_id = ?').bind(poId).all();
          items = res.results || [];
        } catch {
          items = [];
        }
      }
    }
  }
  return items.filter((it: any) => {
    if (it && typeof it === 'object' && 'tenant_id' in it && it.tenant_id !== undefined && it.tenant_id !== null && String(it.tenant_id).trim() !== '') {
      return matchesTenantRow(it, effectiveTenant);
    }
    return true;
  });
}

async function writePoAuditLog(
  db: any,
  userId: string,
  action: string,
  entityId: string,
  metadata: string,
  now: string,
  tenantId?: string
): Promise<void> {
  const auditTenant = tenantId && tenantId.trim() && tenantId.trim() !== '*' ? tenantId.trim() : 'default';
  try {
    await db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, entity_type, entity_id, details, metadata, tenant_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(userId, userId, userId, action, 'purchase_order', entityId, 'purchase_order', entityId, metadata, metadata, auditTenant, now).run();
  } catch {
    try {
      await db.prepare(
        `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, tenant_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'purchase_order', entityId, metadata, auditTenant, now).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, tenant_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(userId, userId, action, 'purchase_order', entityId, metadata, auditTenant, now).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, entity_type, entity_id, details, metadata, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(userId, userId, userId, action, 'purchase_order', entityId, 'purchase_order', entityId, metadata, metadata, now).run();
        } catch {
          try {
            await db.prepare(
              `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'purchase_order', entityId, metadata, now).run();
          } catch {
            try {
              await db.prepare(
                `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).bind(userId, userId, action, 'purchase_order', entityId, metadata, now).run().catch(() => {});
            } catch {
              // Ignore audit log error
            }
          }
        }
      }
    }
  }
}

// SQLite integer overflow aborts the entire D1 batch when the preceding statement
// changed 0 rows, ensuring concurrent receives or stale state fail atomically.
const RECEIVE_GUARD_SQL =
  'SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END AS receive_guard';
const _RECEIVE_CONFLICT_ERROR = /integer overflow|Concurrent receive conflict/i;
const TENANT_MATCH = "COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";

interface ReceiveTableShape {
  known: boolean;
  columns: Set<string>;
}

async function detectTableShape(db: any, table: string): Promise<ReceiveTableShape> {
  try {
    const res = await db.prepare(`PRAGMA table_info(${table})`).all();
    const rows = Array.isArray(res?.results) ? (res.results as Array<{ name?: unknown }>) : [];
    const cols = new Set<string>();
    for (const r of rows) {
      if (typeof r?.name === 'string' && r.name.trim()) {
        cols.add(r.name.trim());
      }
    }
    return { known: cols.size > 0, columns: cols };
  } catch {
    return { known: false, columns: new Set<string>() };
  }
}

interface ReceiveLineSpec {
  ingredientId: string;
  receiveQty: number;
  unitCost: number | null;
  receiptKey: string | null;
  orderedItem?: Record<string, unknown>;
  ingredient: any;
  usingCanonical: boolean;
}

interface BuildReceiveStatementsInput {
  db: any;
  poId: string;
  po: Record<string, unknown>;
  tenant: string;
  nextPoStatus: string;
  now: string;
  userId: string;
  poItems: Array<Record<string, unknown>>;
  lines: ReceiveLineSpec[];
}

function buildMirrorUpdateStatement(
  db: any,
  opts: {
    ingredientId: string;
    receiveQty: number;
    effectiveUnitCost: number | null;
    now: string;
    tenant: string;
    scopeTenant: boolean;
    invHasCost: boolean;
    invHasUnitCost: boolean;
    invHasLastRestocked: boolean;
    invHasUpdatedAt: boolean;
  }
) {
  const setParts: string[] = [];
  const bindVals: unknown[] = [];
  if (opts.effectiveUnitCost !== null && (opts.invHasCost || opts.invHasUnitCost)) {
    const existingCostExpr =
      opts.invHasCost && opts.invHasUnitCost
        ? 'COALESCE(cost_per_unit, unit_cost, 0)'
        : opts.invHasCost
          ? 'COALESCE(cost_per_unit, 0)'
          : 'COALESCE(unit_cost, 0)';
    const wacExpr = `CASE
               WHEN (MAX(0, COALESCE(current_stock, 0)) + ?) > 0
               THEN ((MAX(0, COALESCE(current_stock, 0)) * ${existingCostExpr}) + (? * ?)) / (MAX(0, COALESCE(current_stock, 0)) + ?)
               ELSE ?
             END`;
    if (opts.invHasCost) {
      setParts.push(`cost_per_unit = ${wacExpr}`);
      bindVals.push(opts.receiveQty, opts.receiveQty, opts.effectiveUnitCost, opts.receiveQty, opts.effectiveUnitCost);
    }
    if (opts.invHasUnitCost) {
      setParts.push(`unit_cost = ${wacExpr}`);
      bindVals.push(opts.receiveQty, opts.receiveQty, opts.effectiveUnitCost, opts.receiveQty, opts.effectiveUnitCost);
    }
  }
  setParts.push('current_stock = COALESCE(current_stock, 0) + ?');
  bindVals.push(opts.receiveQty);
  if (opts.invHasLastRestocked) {
    setParts.push('last_restocked_at = ?');
    bindVals.push(opts.now);
  }
  if (opts.invHasUpdatedAt) {
    setParts.push('updated_at = ?');
    bindVals.push(opts.now);
  }
  const whereClause = opts.scopeTenant ? `id = ? AND ${TENANT_MATCH}` : 'id = ?';
  const whereBinds = opts.scopeTenant ? [opts.ingredientId, opts.tenant] : [opts.ingredientId];
  return db.prepare(`UPDATE inventory_items SET ${setParts.join(', ')} WHERE ${whereClause}`).bind(...bindVals, ...whereBinds);
}

/**
 * Builds one atomic D1 batch for a purchase order receipt.
 *
 * Concurrency & atomicity design:
 * 1. Pre-batch capability detection (`PRAGMA table_info`) determines table/column presence
 *    (legacy no-tenant_id fallbacks are only permitted for tenant `'default'`).
 * 2. Every optimistic CAS statement (`purchase_order_items.received_quantity` per line,
 *    followed by `purchase_orders.status NOT IN ('received','cancelled')`) runs FIRST and
 *    is immediately followed by `SELECT CASE WHEN changes() = 1 THEN 1 ELSE abs(-9223372036854775808) END`.
 *    When receiving multiple lines on a known schema, a single preflight assertion checks all
 *    line capacities together before line 1 is mutated.
 * 3. Under concurrent double-receive on the same line or PO, the losing batch's CAS updates
 *    0 rows and the guard triggers SQLite `integer overflow`, aborting the D1 batch transaction
 *    with zero partial writes; the handler inspects the error via `RECEIVE_CONFLICT_ERROR` and
 *    returns HTTP 409.
 * 4. All dependent writes (`ingredients` WAC + stock, `inventory_items` mirror, `stock_movements`,
 *    `inventory_transactions`) run in the same batch without `.catch(() => {})` swallowing, so
 *    any failure rolls back every earlier item, stock update, ledger entry, and PO status change.
 */
async function _buildReceiveStatements(input: BuildReceiveStatementsInput): Promise<any[]> {
  const { db, poId, po, tenant, nextPoStatus, now, userId, lines } = input;
  const [poShape, poiShape, ingShape, invShape, movShape, txShape] = await Promise.all([
    detectTableShape(db, 'purchase_orders'),
    detectTableShape(db, 'purchase_order_items'),
    detectTableShape(db, 'ingredients'),
    detectTableShape(db, 'inventory_items'),
    detectTableShape(db, 'stock_movements'),
    detectTableShape(db, 'inventory_transactions'),
  ]);
  const pragmaSupported =
    poShape.known || poiShape.known || ingShape.known || invShape.known || movShape.known || txShape.known;

  const isConcreteTenant = Boolean(tenant && tenant !== '*');
  const isDefaultTenant = !tenant || tenant === 'default';
  const hasColumn = (shape: ReceiveTableShape, col: string, rowHint?: Record<string, unknown>): boolean => {
    if (shape.known) return shape.columns.has(col);
    if (rowHint && typeof rowHint === 'object' && col in rowHint) return true;
    return true;
  };
  const requireTenantColumn = (shape: ReceiveTableShape, tableName: string, rowHint?: Record<string, unknown>): boolean => {
    const present = hasColumn(shape, 'tenant_id', rowHint);
    if (!present && !isDefaultTenant) {
      throw new Error(`Multi-tenant isolation requires ${tableName}.tenant_id for tenant ${tenant}`);
    }
    return present;
  };

  const poHasTenant = requireTenantColumn(poShape, 'purchase_orders', po);
  const poiPresent = !pragmaSupported || poiShape.known;
  const poiHasPurchaseOrderId = hasColumn(poiShape, 'purchase_order_id');
  const poiHasQuantity = hasColumn(poiShape, 'quantity');
  // Ledger rows are addressed by primary key and linked to a tenant-verified PO + ingredient,
  // matching movement-stock-write.ts when a legacy ledger schema omits tenant_id.
  const movHasTenant = hasColumn(movShape, 'tenant_id');
  const movHasUnitCost = movShape.known ? movShape.columns.has('unit_cost') : false;
  const movHasReceiptKey = movShape.known ? movShape.columns.has('receipt_key') : false;
  const txTableExists = !pragmaSupported || txShape.known;
  const txHasTenant = hasColumn(txShape, 'tenant_id');
  const invTableExists = !pragmaSupported || invShape.known;
  const invHasTenant = hasColumn(invShape, 'tenant_id');
  const invHasCost = hasColumn(invShape, 'cost_per_unit');
  const invHasUnitCost = invShape.known ? invShape.columns.has('unit_cost') : false;
  const invHasLastRestocked = hasColumn(invShape, 'last_restocked_at');
  const invHasUpdatedAt = hasColumn(invShape, 'updated_at');

  const guard = () => db.prepare(RECEIVE_GUARD_SQL);
  const statements: any[] = [];

  // Step 1: Per-line received_quantity CAS gates (before any stock/cost/ledger mutation).
  const lineCasOps: Array<{ updateStmt: any; checkClause: string; checkArgs: unknown[] }> = [];
  for (const line of lines) {
    if (!line.orderedItem || !poiPresent) continue;
    const poItemId = line.orderedItem.id !== undefined && line.orderedItem.id !== null ? String(line.orderedItem.id) : '';
    if (poItemId) {
      if (poiHasPurchaseOrderId && poiHasQuantity) {
        lineCasOps.push({
          updateStmt: db
            .prepare(
              'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND purchase_order_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)'
            )
            .bind(line.receiveQty, poItemId, poId, line.receiveQty),
          checkClause: '(id = ? AND purchase_order_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity))',
          checkArgs: [poItemId, poId, line.receiveQty],
        });
      } else if (poiHasQuantity) {
        lineCasOps.push({
          updateStmt: db
            .prepare(
              'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)'
            )
            .bind(line.receiveQty, poItemId, line.receiveQty),
          checkClause: '(id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity))',
          checkArgs: [poItemId, line.receiveQty],
        });
      } else {
        lineCasOps.push({
          updateStmt: db
            .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ?')
            .bind(line.receiveQty, poItemId),
          checkClause: '(id = ?)',
          checkArgs: [poItemId],
        });
      }
    } else if (poiHasPurchaseOrderId) {
      lineCasOps.push({
        updateStmt: db
          .prepare(
            'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE purchase_order_id = ? AND ingredient_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)'
          )
          .bind(line.receiveQty, poId, line.ingredientId, line.receiveQty),
        checkClause:
          '(purchase_order_id = ? AND ingredient_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity))',
        checkArgs: [poId, line.ingredientId, line.receiveQty],
      });
    }
  }

  if (lineCasOps.length > 1 && poiShape.known) {
    const preflightClauses = lineCasOps.map((op) => op.checkClause).join(' OR ');
    const preflightArgs = lineCasOps.flatMap((op) => op.checkArgs);
    statements.push(
      db
        .prepare(
          `SELECT CASE WHEN (SELECT COUNT(*) FROM purchase_order_items WHERE ${preflightClauses}) = ? THEN 1 ELSE abs(-9223372036854775808) END AS receive_preflight_guard`
        )
        .bind(...preflightArgs, lineCasOps.length)
    );
  }
  for (const op of lineCasOps) {
    statements.push(op.updateStmt);
    statements.push(guard());
  }

  // Step 2: Purchase-order status CAS gate (derived inside the transaction after line updates
  // so two concurrent partial receives that together complete all lines land on 'received').
  const poWhere =
    isConcreteTenant && poHasTenant
      ? `id = ? AND status NOT IN ('received', 'cancelled') AND ${TENANT_MATCH}`
      : "id = ? AND status NOT IN ('received', 'cancelled')";
  if (poiShape.known && poiHasPurchaseOrderId && poiHasQuantity && input.poItems.length > 0) {
    const statusExpr =
      "CASE WHEN NOT EXISTS (SELECT 1 FROM purchase_order_items WHERE purchase_order_id = ? AND quantity IS NOT NULL AND quantity > 0 AND COALESCE(received_quantity, 0) < quantity) THEN 'received' ELSE 'partially_received' END";
    const poBinds = isConcreteTenant && poHasTenant ? [poId, now, poId, tenant] : [poId, now, poId];
    statements.push(
      db.prepare(`UPDATE purchase_orders SET status = ${statusExpr}, updated_at = ? WHERE ${poWhere}`).bind(...poBinds)
    );
  } else {
    const poBinds = isConcreteTenant && poHasTenant ? [nextPoStatus, now, poId, tenant] : [nextPoStatus, now, poId];
    statements.push(db.prepare(`UPDATE purchase_orders SET status = ?, updated_at = ? WHERE ${poWhere}`).bind(...poBinds));
  }
  statements.push(guard());

  // Step 3: Dependent ingredient WAC/stock, inventory_items mirror, and ledger inserts.
  for (const line of lines) {
    const movId = `mov_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const { ingredientId, receiveQty, unitCost: effectiveUnitCost, receiptKey, ingredient, usingCanonical } = line;

    if (!usingCanonical) {
      const ingHasTenant = requireTenantColumn(ingShape, 'ingredients', ingredient);
      const ingScopeTenant = isConcreteTenant && ingHasTenant;
      const ingWhere = ingScopeTenant ? `id = ? AND ${TENANT_MATCH}` : 'id = ?';
      const ingWhereBinds = ingScopeTenant ? [ingredientId, tenant] : [ingredientId];
      if (effectiveUnitCost !== null) {
        statements.push(
          db
            .prepare(
              `UPDATE ingredients SET current_stock = COALESCE(current_stock, 0) + ?,
                   cost_per_unit = CASE
                     WHEN (MAX(0, COALESCE(current_stock, 0)) + ?) > 0
                     THEN ((MAX(0, COALESCE(current_stock, 0)) * COALESCE(cost_per_unit, 0)) + (? * ?)) / (MAX(0, COALESCE(current_stock, 0)) + ?)
                     ELSE ?
                   END,
                   updated_at = ?
               WHERE ${ingWhere}`
            )
            .bind(receiveQty, receiveQty, receiveQty, effectiveUnitCost, receiveQty, effectiveUnitCost, now, ...ingWhereBinds)
        );
      } else {
        statements.push(
          db
            .prepare(`UPDATE ingredients SET current_stock = COALESCE(current_stock, 0) + ?, updated_at = ? WHERE ${ingWhere}`)
            .bind(receiveQty, now, ...ingWhereBinds)
        );
      }
      statements.push(guard());

      const movementColumns = ['id', 'ingredient_id', 'type', 'quantity', 'reference_id', 'reference_type', 'notes', 'created_by'];
      const movementValues: unknown[] = [movId, ingredientId, 'purchase_receipt', receiveQty, poId, 'purchase_order', `Received from PO ${poId}`, userId];
      if (movHasTenant) {
        movementColumns.push('tenant_id');
        movementValues.push(tenant || 'default');
      }
      if (movHasUnitCost) {
        movementColumns.push('unit_cost');
        movementValues.push(effectiveUnitCost ?? 0);
      }
      if (movHasReceiptKey) {
        movementColumns.push('receipt_key');
        movementValues.push(receiptKey);
      }
      movementColumns.push('created_at');
      movementValues.push(now);
      statements.push(
        db
          .prepare(`INSERT INTO stock_movements (${movementColumns.join(', ')}) VALUES (${movementColumns.map(() => '?').join(', ')})`)
          .bind(...movementValues)
      );
      if (movHasTenant && isConcreteTenant) {
        statements.push(db.prepare('UPDATE stock_movements SET tenant_id = ? WHERE id = ?').bind(tenant, movId));
      }

      if (invTableExists) {
        if (!invHasTenant && !isDefaultTenant) {
          throw new Error(`Multi-tenant isolation requires inventory_items.tenant_id for tenant ${tenant}`);
        }
        statements.push(
          buildMirrorUpdateStatement(db, {
            ingredientId,
            receiveQty,
            effectiveUnitCost,
            now,
            tenant,
            scopeTenant: isConcreteTenant && invHasTenant,
            invHasCost,
            invHasUnitCost,
            invHasLastRestocked,
            invHasUpdatedAt,
          })
        );
      }

      if (txTableExists && invTableExists) {
        if (txHasTenant) {
          statements.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, tenant_id, created_at
                )
                SELECT ?, ?, 'in', ?, 'purchase', ?, ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
              )
              .bind(movId, ingredientId, receiveQty, poId, `Received from PO ${poId}`, tenant || 'default', now, ingredientId)
          );
          if (isConcreteTenant) {
            statements.push(db.prepare('UPDATE inventory_transactions SET tenant_id = ? WHERE id = ?').bind(tenant, movId));
          }
        } else {
          statements.push(
            db
              .prepare(
                `INSERT OR IGNORE INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, created_at
                )
                SELECT ?, ?, 'in', ?, 'purchase', ?, ?, ?
                WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
              )
              .bind(movId, ingredientId, receiveQty, poId, `Received from PO ${poId}`, now, ingredientId)
          );
        }
      }
    } else {
      const canInvHasTenant = requireTenantColumn(invShape, 'inventory_items', ingredient);
      statements.push(
        buildMirrorUpdateStatement(db, {
          ingredientId,
          receiveQty,
          effectiveUnitCost,
          now,
          tenant,
          scopeTenant: isConcreteTenant && canInvHasTenant,
          invHasCost,
          invHasUnitCost,
          invHasLastRestocked,
          invHasUpdatedAt,
        })
      );
      statements.push(guard());

      if (txTableExists) {
        if (txHasTenant) {
          statements.push(
            db
              .prepare(
                `INSERT INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, tenant_id, created_at
                ) VALUES (?, ?, 'in', ?, 'purchase', ?, ?, ?, ?)`
              )
              .bind(movId, ingredientId, receiveQty, poId, `Received from PO ${poId}`, tenant || 'default', now)
          );
          if (isConcreteTenant) {
            statements.push(db.prepare('UPDATE inventory_transactions SET tenant_id = ? WHERE id = ?').bind(tenant, movId));
          }
        } else {
          statements.push(
            db
              .prepare(
                `INSERT INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, created_at
                ) VALUES (?, ?, 'in', ?, 'purchase', ?, ?, ?)`
              )
              .bind(movId, ingredientId, receiveQty, poId, `Received from PO ${poId}`, now)
          );
        }
      }
    }
  }

  return statements;
}

export function registerPurchaseOrderHandlers(app: OpenAPIHono<{ Bindings: Env }>) {
  // GET /api/inventory/purchase-orders - List purchase orders
  app.openapi(InventoryRoutes.purchaseOrders.list as any, async (c: any) => {
    const auth = await verifyPurchaseOrderAccess(c, PO_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const query = c.req.valid('query');

    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;

    let whereClause = '';
    const params: (string | number)[] = [];

    if (query.status) {
      if (query.status === 'partial' || query.status === 'partially_received') {
        whereClause += "WHERE status IN ('partial', 'partially_received') ";
      } else {
        whereClause += 'WHERE status = ? ';
        params.push(query.status);
      }
    }

    const supplierFilter = query.supplierId || query.supplier_id;
    if (supplierFilter) {
      whereClause += whereClause ? 'AND supplier_id = ? ' : 'WHERE supplier_id = ? ';
      params.push(supplierFilter);
    }

    if (query.dateFrom) {
      whereClause += whereClause ? 'AND order_date >= ? ' : 'WHERE order_date >= ? ';
      params.push(query.dateFrom);
    }

    if (query.dateTo) {
      whereClause += whereClause ? 'AND order_date <= ? ' : 'WHERE order_date <= ? ';
      params.push(query.dateTo);
    }

    let total = 0;
    try {
      if (tenantId !== '*') {
        try {
          const tenantWhere = whereClause
            ? `${whereClause}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? `
            : "WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? ";
          const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM purchase_orders ${tenantWhere}`).bind(...params, tenantId).first()) as { total: number } | null;
          total = countResult?.total || 0;
        } catch {
          const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM purchase_orders ${whereClause}`).bind(...params).first()) as { total: number } | null;
          total = countResult?.total || 0;
        }
      } else {
        const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM purchase_orders ${whereClause}`).bind(...params).first()) as { total: number } | null;
        total = countResult?.total || 0;
      }
    } catch {
      total = 0;
    }

    let itemsResults: any[] = [];
    const aliasWhere = whereClause
      ? whereClause.replace(/supplier_id/g, 'po.supplier_id').replace(/status/g, 'po.status')
      : '';
    let fetchedItems = false;
    if (tenantId !== '*') {
      try {
        const tenantAliasWhere = aliasWhere
          ? `${aliasWhere}AND COALESCE(NULLIF(TRIM(po.tenant_id), ''), 'default') = ? `
          : "WHERE COALESCE(NULLIF(TRIM(po.tenant_id), ''), 'default') = ? ";
        let items: { results: any[] };
        try {
          items = (await db.prepare(
            `SELECT po.*, s.name as supplier_name
             FROM purchase_orders po
             LEFT JOIN suppliers s ON po.supplier_id = s.id AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?)
             ${tenantAliasWhere}
             ORDER BY po.created_at DESC LIMIT ? OFFSET ?`
          ).bind(tenantId, tenantId, ...params, tenantId, limit, offset).all()) as { results: any[] };
        } catch {
          items = (await db.prepare(
            `SELECT po.*, s.name as supplier_name
             FROM purchase_orders po
             LEFT JOIN suppliers s ON po.supplier_id = s.id
             ${tenantAliasWhere}
             ORDER BY po.created_at DESC LIMIT ? OFFSET ?`
          ).bind(...params, tenantId, limit, offset).all()) as { results: any[] };
        }
        itemsResults = items.results || [];
        fetchedItems = true;
      } catch {
        try {
          const tenantWhere = whereClause
            ? `${whereClause}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? `
            : "WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? ";
          const items = (await db.prepare(
            `SELECT * FROM purchase_orders ${tenantWhere} ORDER BY created_at DESC LIMIT ? OFFSET ?`
          ).bind(...params, tenantId, limit, offset).all()) as { results: any[] };
          itemsResults = items.results || [];
          fetchedItems = true;
        } catch {
          fetchedItems = false;
        }
      }
    }
    const usedUnscopedFallback = !fetchedItems && tenantId !== '*';
    if (!fetchedItems) {
      const fetchLimit = usedUnscopedFallback ? 500 : limit;
      const fetchOffset = usedUnscopedFallback ? 0 : offset;
      try {
        const items = (await db.prepare(
          `SELECT po.*, s.name as supplier_name
           FROM purchase_orders po
           LEFT JOIN suppliers s ON po.supplier_id = s.id
           ${aliasWhere}
           ORDER BY po.created_at DESC LIMIT ? OFFSET ?`
        ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
        itemsResults = items.results || [];
      } catch {
        try {
          const items = (await db.prepare(
            `SELECT * FROM purchase_orders ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`
          ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
          itemsResults = items.results || [];
        } catch {
          itemsResults = [];
        }
      }
    }

    if (tenantId !== '*' && itemsResults.length > 0) {
      const checked: any[] = [];
      for (const row of itemsResults) {
        if (await checkPurchaseOrderTenant(db, row, tenantId)) {
          checked.push(row);
        }
      }
      if (usedUnscopedFallback) {
        total = checked.length;
        itemsResults = checked.slice(offset, offset + limit);
      } else {
        if (checked.length !== itemsResults.length) {
          total = Math.max(0, total - (itemsResults.length - checked.length));
        }
        itemsResults = checked;
      }
    }

    return c.json({
      success: true,
      data: itemsResults,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  });

  // GET /api/inventory/purchase-orders/{id} - Get purchase order by ID
  app.openapi(InventoryRoutes.purchaseOrders.get as any, async (c: any) => {
    const auth = await verifyPurchaseOrderAccess(c, PO_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const { id } = c.req.valid('param');

    let po: any = null;
    try {
      po = await db.prepare(
        `SELECT po.*, s.name as supplier_name
         FROM purchase_orders po
         LEFT JOIN suppliers s ON po.supplier_id = s.id AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?)
         WHERE po.id = ?`
      ).bind(tenantId, tenantId, id).first();
    } catch {
      try {
        po = await db.prepare(
          `SELECT po.*, s.name as supplier_name
           FROM purchase_orders po
           LEFT JOIN suppliers s ON po.supplier_id = s.id
           WHERE po.id = ?`
        ).bind(id).first();
      } catch {
        po = await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first().catch(() => null);
      }
    }

    if (!po || !(await checkPurchaseOrderTenant(db, po, tenantId))) {
      return c.json({ success: false, error: 'Purchase order not found' }, 404);
    }

    const effectivePoTenant = await resolvePurchaseOrderConcreteTenant(db, po, tenantId);
    const items = await fetchTenantScopedPoItems(db, id, effectivePoTenant);
    po.items = items.map((it: any) => ({
      ...it,
      unitCost: it.unit_cost ?? it.unit_price ?? 0,
      unit_cost: it.unit_cost ?? it.unit_price ?? 0,
    }));

    return c.json({ success: true, data: po });
  });

  // POST /api/inventory/purchase-orders - Create purchase order
  app.openapi(InventoryRoutes.purchaseOrders.create as any, async (c: any) => {
    const auth = await verifyPurchaseOrderAccess(c, PO_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const rawCreateBody = await c.req.json().catch(() => ({}));
    const validCreateBody = c.req.valid('json');
    const body = { ...(rawCreateBody && typeof rawCreateBody === 'object' ? rawCreateBody : {}), ...validCreateBody };
    if (!body.supplierId && body.supplier_id) {
      body.supplierId = body.supplier_id;
    }
    const now = new Date().toISOString();

    const rawCreateShipping = body.shippingCost !== undefined ? body.shippingCost : (body.shipping_cost !== undefined ? body.shipping_cost : body.shipping);
    const shippingCost = rawCreateShipping !== undefined && rawCreateShipping !== null ? Number(rawCreateShipping) : 0;
    if (!Number.isFinite(shippingCost) || shippingCost < 0) {
      return c.json({ success: false, error: 'Invalid shippingCost: must be a non-negative finite number' }, 400);
    }
    const rawCreateTax = body.taxAmount !== undefined ? body.taxAmount : (body.tax_amount !== undefined ? body.tax_amount : body.tax);
    const taxAmount = rawCreateTax !== undefined && rawCreateTax !== null ? Number(rawCreateTax) : 0;
    if (!Number.isFinite(taxAmount) || taxAmount < 0) {
      return c.json({ success: false, error: 'Invalid taxAmount: must be a non-negative finite number' }, 400);
    }

    let supplier: any = null;
    try {
      supplier = await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(body.supplierId).first();
      if (supplier && !(await checkSupplierTenant(db, supplier, tenantId))) {
        supplier = null;
      }
    } catch {
      supplier = null;
    }
    if (!supplier) {
      return c.json({ success: false, error: 'Supplier not found' }, 404);
    }

    const rawSupplierTenant = supplier.tenant_id && String(supplier.tenant_id).trim() ? String(supplier.tenant_id).trim() : undefined;
    const effectiveTenant = tenantId && tenantId !== '*' ? tenantId : (rawSupplierTenant || 'default');

    const seenIngredientIds = new Set<string>();
    const resolvedItemsToInsert: Array<{
      ingredientId: string;
      quantity: number;
      unitCost: number;
      totalCost: number;
    }> = [];
    let totalAmount = 0;

    for (const rawItem of body.items) {
      const item = {
        ...rawItem,
        ingredientId: rawItem.ingredientId ?? rawItem.ingredient_id,
        unitCost: rawItem.unitCost !== undefined ? rawItem.unitCost : rawItem.unit_cost,
      };
      const ingKey = String(item.ingredientId || '').trim();
      if (!ingKey || seenIngredientIds.has(ingKey)) {
        return c.json({ success: false, error: `Duplicate or invalid ingredient ${item.ingredientId} in purchase order items` }, 400);
      }
      seenIngredientIds.add(ingKey);

      let ingredient: any = null;
      try {
        ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(item.ingredientId).first();
      } catch {
        ingredient = null;
      }
      if (!ingredient) {
        ingredient = await db.prepare('SELECT *, COALESCE(cost_per_unit, unit_cost, 0) as cost_per_unit FROM inventory_items WHERE id = ?').bind(item.ingredientId).first().catch(() => null);
      }
      if (!ingredient || !(await checkIngredientTenant(db, item.ingredientId, ingredient, effectiveTenant))) {
        return c.json({ success: false, error: `Ingredient ${item.ingredientId} not found` }, 400);
      }

      const unitCost =
        item.unitCost !== undefined && item.unitCost !== null
          ? Number(item.unitCost)
          : Number(ingredient.cost_per_unit ?? ingredient.unit_price ?? ingredient.unit_cost ?? ingredient.costPerUnit ?? 0);
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        return c.json({ success: false, error: `Invalid unitCost for ingredient ${item.ingredientId}` }, 400);
      }
      const quantity = Number(item.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return c.json({ success: false, error: `Invalid quantity for ingredient ${item.ingredientId}` }, 400);
      }
      const itemTotal = quantity * unitCost;
      totalAmount += itemTotal;
      resolvedItemsToInsert.push({
        ingredientId: item.ingredientId,
        quantity,
        unitCost,
        totalCost: itemTotal,
      });
    }

    const subtotalAmount = totalAmount;
    const grandTotalAmount = subtotalAmount + shippingCost + taxAmount;
    const id = `po_${crypto.randomUUID()}`;
    const poNumber = `PO-${Date.now()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const expectedDate = body.expectedDate ?? body.expectedDeliveryDate ?? body.expected_delivery_date ?? null;
    const orderDate = body.orderDate || body.order_date || now.split('T')[0];

    const poCols = await getTableColumns(db, 'purchase_orders');
    const poiCols = await getTableColumns(db, 'purchase_order_items');

    const buildPoInsertFromCols = (cols: Set<string>): CanonicalD1Statement | null => {
      if (cols.size === 0) return null;
      if (effectiveTenant !== 'default' && !cols.has('tenant_id')) {
        throw new Error('Failed to insert tenant-scoped purchase order');
      }
      const fieldVals: Array<[string, unknown]> = [
        ['id', id],
        ['po_number', poNumber],
        ['supplier_id', body.supplierId],
        ['order_date', orderDate],
        ['expected_date', expectedDate],
        ['expected_delivery_date', expectedDate],
        ['status', 'draft'],
        ['subtotal', subtotalAmount],
        ['tax', taxAmount],
        ['tax_amount', taxAmount],
        ['shipping', shippingCost],
        ['shipping_cost', shippingCost],
        ['total', grandTotalAmount],
        ['total_amount', grandTotalAmount],
        ['notes', body.notes || null],
        ['created_by', user.id],
        ['tenant_id', effectiveTenant],
        ['created_at', now],
        ['updated_at', now],
      ].filter(([col]) => cols.has(String(col))) as Array<[string, unknown]>;
      const colNames = fieldVals.map(([col]) => col);
      const placeholders = colNames.map(() => '?').join(', ');
      const values = fieldVals.map(([, v]) => v);
      return db
        .prepare(`INSERT INTO purchase_orders (${colNames.join(', ')}) VALUES (${placeholders})`)
        .bind(...values) as unknown as CanonicalD1Statement;
    };

    const buildPoiInsertFromCols = (
      cols: Set<string>,
      resolvedItem: { ingredientId: string; quantity: number; unitCost: number; totalCost: number }
    ): CanonicalD1Statement | null => {
      if (cols.size === 0) return null;
      const itemId = `poi_${crypto.randomUUID()}`;
      const fieldVals: Array<[string, unknown]> = [
        ['id', itemId],
        ['purchase_order_id', id],
        ['po_id', id],
        ['ingredient_id', resolvedItem.ingredientId],
        ['quantity', resolvedItem.quantity],
        ['unit_cost', resolvedItem.unitCost],
        ['unit_price', resolvedItem.unitCost],
        ['total_cost', resolvedItem.totalCost],
        ['total_price', resolvedItem.totalCost],
        ['received_quantity', 0],
        ['created_at', now],
        ['tenant_id', effectiveTenant],
      ].filter(([col]) => cols.has(String(col))) as Array<[string, unknown]>;
      const colNames = fieldVals.map(([col]) => col);
      const placeholders = colNames.map(() => '?').join(', ');
      const values = fieldVals.map(([, v]) => v);
      return db
        .prepare(`INSERT INTO purchase_order_items (${colNames.join(', ')}) VALUES (${placeholders})`)
        .bind(...values) as unknown as CanonicalD1Statement;
    };

    const introspectedPoStmt = buildPoInsertFromCols(poCols);
    const introspectedPoiStmts =
      poiCols.size > 0
        ? resolvedItemsToInsert
            .map((it) => buildPoiInsertFromCols(poiCols, it))
            .filter((s): s is CanonicalD1Statement => Boolean(s))
        : [];

    if (introspectedPoStmt && introspectedPoiStmts.length === resolvedItemsToInsert.length) {
      await runAtomicBatch(db as unknown as CanonicalD1Database, [introspectedPoStmt, ...introspectedPoiStmts]);
    } else {
      const poVariants: Array<{ requireDefault?: boolean; build: () => CanonicalD1Statement }> = [
        {
          build: () =>
            db
              .prepare(
                `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_delivery_date, status, subtotal, tax, shipping, total, notes, created_by, tenant_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(id, poNumber, body.supplierId, orderDate, expectedDate, 'draft', subtotalAmount, taxAmount, shippingCost, grandTotalAmount, body.notes || null, user.id, effectiveTenant, now, now) as unknown as CanonicalD1Statement,
        },
        {
          build: () =>
            db
              .prepare(
                `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_date, expected_delivery_date, status, total_amount, notes, created_by, tenant_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(id, poNumber, body.supplierId, orderDate, expectedDate, expectedDate, 'draft', grandTotalAmount, body.notes || null, user.id, effectiveTenant, now, now) as unknown as CanonicalD1Statement,
        },
        {
          build: () =>
            db
              .prepare(
                `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_date, status, total_amount, notes, created_by, tenant_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(id, poNumber, body.supplierId, orderDate, expectedDate, 'draft', grandTotalAmount, body.notes || null, user.id, effectiveTenant, now, now) as unknown as CanonicalD1Statement,
        },
        {
          requireDefault: true,
          build: () =>
            db
              .prepare(
                `INSERT INTO purchase_orders (id, po_number, supplier_id, order_date, expected_date, expected_delivery_date, status, total_amount, notes, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(id, poNumber, body.supplierId, orderDate, expectedDate, expectedDate, 'draft', grandTotalAmount, body.notes || null, user.id, now, now) as unknown as CanonicalD1Statement,
        },
        {
          requireDefault: true,
          build: () =>
            db
              .prepare(
                `INSERT INTO purchase_orders (id, supplier_id, order_date, expected_date, status, notes, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(id, body.supplierId, orderDate, expectedDate, 'draft', body.notes || null, user.id, now, now) as unknown as CanonicalD1Statement,
        },
      ].filter((v) => !v.requireDefault || effectiveTenant === 'default');

      type PoiLineInput = { ingredientId: string; quantity: number; unitCost: number; totalCost: number };
      const allPoiVariants: Array<{
        requireDefault?: boolean;
        build: (it: PoiLineInput) => CanonicalD1Statement;
      }> = [
        {
          build: (it: PoiLineInput) =>
            db
              .prepare(
                `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price, tenant_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(`poi_${crypto.randomUUID()}`, id, it.ingredientId, it.quantity, it.unitCost, it.totalCost, effectiveTenant) as unknown as CanonicalD1Statement,
        },
        {
          build: (it: PoiLineInput) =>
            db
              .prepare(
                `INSERT INTO purchase_order_items (id, purchase_order_id, po_id, ingredient_id, quantity, unit_cost, unit_price, total_cost, total_price, created_at, tenant_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(`poi_${crypto.randomUUID()}`, id, id, it.ingredientId, it.quantity, it.unitCost, it.unitCost, it.totalCost, it.totalCost, now, effectiveTenant) as unknown as CanonicalD1Statement,
        },
        {
          build: (it: PoiLineInput) =>
            db
              .prepare(
                `INSERT INTO purchase_order_items (id, purchase_order_id, po_id, ingredient_id, quantity, unit_cost, unit_price, total_cost, total_price, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(`poi_${crypto.randomUUID()}`, id, id, it.ingredientId, it.quantity, it.unitCost, it.unitCost, it.totalCost, it.totalCost, now) as unknown as CanonicalD1Statement,
        },
        {
          build: (it: PoiLineInput) =>
            db
              .prepare(
                `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price)
                 VALUES (?, ?, ?, ?, ?, ?)`
              )
              .bind(`poi_${crypto.randomUUID()}`, id, it.ingredientId, it.quantity, it.unitCost, it.totalCost) as unknown as CanonicalD1Statement,
        },
        {
          requireDefault: true,
          build: (it: PoiLineInput) =>
            db
              .prepare(
                `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_cost, created_at)
                 VALUES (?, ?, ?, ?, ?, ?)`
              )
              .bind(`poi_${crypto.randomUUID()}`, id, it.ingredientId, it.quantity, it.unitCost, now) as unknown as CanonicalD1Statement,
        },
      ];
      const poiVariants = allPoiVariants.filter((v) => !v.requireDefault || effectiveTenant === 'default');

      let poIdx = 0;
      let poiIdx = 0;
      let created = false;
      let lastErr: unknown = null;
      while (poIdx < poVariants.length && poiIdx < poiVariants.length) {
        try {
          const stmts: CanonicalD1Statement[] = [
            poVariants[poIdx].build(),
            ...resolvedItemsToInsert.map((it) => poiVariants[poiIdx].build(it)),
          ];
          await runAtomicBatch(db as unknown as CanonicalD1Database, stmts);
          created = true;
          break;
        } catch (err) {
          lastErr = err;
          if (!isSchemaCompatError(err)) {
            throw err;
          }
          const msg = String((err as Error)?.message ?? err ?? '').toLowerCase();
          if (msg.includes('purchase_order_items')) {
            poiIdx++;
          } else if (msg.includes('purchase_orders')) {
            poIdx++;
          } else if (poiIdx + 1 < poiVariants.length) {
            poiIdx++;
          } else {
            poIdx++;
            poiIdx = 0;
          }
        }
      }
      if (!created) {
        throw lastErr instanceof Error ? lastErr : new Error('Failed to create purchase order');
      }
    }

    await writePoAuditLog(db, user.id, 'purchase_order_create', id, JSON.stringify({ ...body, tenant_id: effectiveTenant }), now, effectiveTenant);

    let po: any = null;
    try {
      po = await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first();
      const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
      if (po) po.items = items;
    } catch {
      po = {
        id,
        po_number: poNumber,
        supplier_id: body.supplierId,
        order_date: orderDate,
        expected_date: expectedDate,
        expected_delivery_date: expectedDate,
        status: 'draft',
        subtotal: subtotalAmount,
        tax: taxAmount,
        shipping: shippingCost,
        total: grandTotalAmount,
        total_amount: grandTotalAmount,
        notes: body.notes || null,
        items: body.items,
        created_at: now,
        updated_at: now,
      };
    }

    return c.json({ success: true, data: po }, 201);
  });

  // PATCH /api/inventory/purchase-orders/{id} - Update purchase order
  app.openapi(InventoryRoutes.purchaseOrders.update as any, async (c: any) => {
    const auth = await verifyPurchaseOrderAccess(c, PO_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const { id } = c.req.valid('param');
    const rawBody = await c.req.json().catch(() => ({}));
    const validBody = c.req.valid('json');
    const body = { ...(rawBody && typeof rawBody === 'object' ? rawBody : {}), ...validBody };
    const now = new Date().toISOString();

    const existing = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first().catch(() => null)) as any;
    if (!existing || !(await checkPurchaseOrderTenant(db, existing, tenantId))) {
      return c.json({ success: false, error: 'Purchase order not found' }, 404);
    }

    if (existing.status === 'received' || existing.status === 'cancelled') {
      return c.json(
        {
          success: false,
          error: `Cannot modify a ${existing.status} purchase order`,
          code: 'INVALID_OPERATION',
        },
        400
      );
    }

    const currentStatus = String(existing.status || 'draft');
    if (body.items !== undefined) {
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return c.json({ success: false, error: 'Purchase order items cannot be empty' }, 400);
      }
    }
    const rawShippingCost =
      body.shippingCost !== undefined
        ? body.shippingCost
        : body.shipping_cost !== undefined
          ? body.shipping_cost
          : body.shipping;
    if (
      rawShippingCost !== undefined &&
      (typeof rawShippingCost !== 'number' || !Number.isFinite(rawShippingCost) || rawShippingCost < 0)
    ) {
      return c.json({ success: false, error: 'Invalid shippingCost: must be a non-negative finite number' }, 400);
    }
    const rawTaxAmount =
      body.taxAmount !== undefined
        ? body.taxAmount
        : body.tax_amount !== undefined
          ? body.tax_amount
          : body.tax;
    if (
      rawTaxAmount !== undefined &&
      (typeof rawTaxAmount !== 'number' || !Number.isFinite(rawTaxAmount) || rawTaxAmount < 0)
    ) {
      return c.json({ success: false, error: 'Invalid taxAmount: must be a non-negative finite number' }, 400);
    }

    if ((currentStatus === 'partially_received' || currentStatus === 'partial') && body.items !== undefined) {
      return c.json(
        {
          success: false,
          error: 'Cannot replace items on a partially_received purchase order',
          code: 'INVALID_OPERATION',
        },
        400
      );
    }

    const effectiveTenant = await resolvePurchaseOrderConcreteTenant(db, existing, tenantId);
    const poCols = await getTableColumns(db, 'purchase_orders');
    const poiCols = await getTableColumns(db, 'purchase_order_items');

    const updates: string[] = [];
    const params: (string | number | null)[] = [];

    if (body.supplierId !== undefined) {
      let supplier: any = null;
      try {
        supplier = await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(body.supplierId).first();
        if (supplier && !(await checkSupplierTenant(db, supplier, effectiveTenant))) {
          supplier = null;
        }
      } catch {
        supplier = null;
      }
      if (!supplier) {
        return c.json({ success: false, error: 'Supplier not found' }, 404);
      }
      updates.push('supplier_id = ?');
      params.push(body.supplierId);
    }
    const expectedDateVal =
      body.expectedDate !== undefined
        ? body.expectedDate
        : body.expectedDeliveryDate !== undefined
          ? body.expectedDeliveryDate
          : body.expected_delivery_date;
    if (expectedDateVal !== undefined) {
      if (poCols.size > 0) {
        if (poCols.has('expected_delivery_date')) {
          updates.push('expected_delivery_date = ?');
          params.push(expectedDateVal);
        }
        if (poCols.has('expected_date')) {
          updates.push('expected_date = ?');
          params.push(expectedDateVal);
        }
      } else {
        updates.push('expected_date = ?');
        params.push(expectedDateVal);
      }
    }
    if (body.status !== undefined) {
      if (body.status === 'received' || (body.status === 'partially_received' && currentStatus !== 'partially_received')) {
        return c.json({ success: false, error: 'Use the receive endpoint to mark a purchase order as received' }, 400);
      }
      const allowedTransitions: Record<string, Set<string>> = {
        draft: new Set(['draft', 'pending', 'ordered', 'approved', 'cancelled']),
        pending: new Set(['pending', 'ordered', 'approved', 'cancelled']),
        ordered: new Set(['ordered', 'approved', 'cancelled']),
        approved: new Set(['approved', 'ordered', 'cancelled']),
        partially_received: new Set(['partially_received']),
      };
      const allowedNext = allowedTransitions[currentStatus];
      if (!allowedNext || !allowedNext.has(String(body.status))) {
        return c.json(
          {
            success: false,
            error: `Invalid status transition from ${currentStatus} to ${body.status}`,
            code: 'INVALID_OPERATION',
          },
          400
        );
      }
      updates.push('status = ?');
      params.push(body.status);
    }
    if (body.notes !== undefined) {
      updates.push('notes = ?');
      params.push(body.notes);
    }

    let resolvedPatchItems: Array<{
      ingredientId: string;
      quantity: number;
      unitCost: number;
      totalCost: number;
    }> | null = null;
    let recalculatedSubtotal: number | null = null;

    if (body.items) {
      const seenPatchIngredients = new Set<string>();
      resolvedPatchItems = [];
      let itemsTotal = 0;

      for (const item of body.items) {
        const ingKey = String(item.ingredientId || '').trim();
        if (!ingKey || seenPatchIngredients.has(ingKey)) {
          return c.json({ success: false, error: `Duplicate or invalid ingredient ${item.ingredientId} in purchase order items` }, 400);
        }
        seenPatchIngredients.add(ingKey);

        let ingredient: any = null;
        try {
          ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(item.ingredientId).first();
        } catch {
          ingredient = null;
        }
        if (!ingredient) {
          ingredient = await db.prepare('SELECT *, COALESCE(cost_per_unit, unit_cost, 0) as cost_per_unit FROM inventory_items WHERE id = ?').bind(item.ingredientId).first().catch(() => null);
        }
        if (!ingredient || !(await checkIngredientTenant(db, item.ingredientId, ingredient, effectiveTenant))) {
          return c.json({ success: false, error: `Ingredient ${item.ingredientId} not found` }, 400);
        }

        const unitCost =
          item.unitCost !== undefined && item.unitCost !== null
            ? Number(item.unitCost)
            : Number(ingredient.cost_per_unit ?? ingredient.unit_price ?? ingredient.unit_cost ?? ingredient.costPerUnit ?? 0);
        if (!Number.isFinite(unitCost) || unitCost < 0) {
          return c.json({ success: false, error: `Invalid unitCost for ingredient ${item.ingredientId}` }, 400);
        }
        const quantity = Number(item.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
          return c.json({ success: false, error: `Invalid quantity for ingredient ${item.ingredientId}` }, 400);
        }
        const itemTotal = quantity * unitCost;
        itemsTotal += itemTotal;
        resolvedPatchItems.push({
          ingredientId: item.ingredientId,
          quantity,
          unitCost,
          totalCost: itemTotal,
        });
      }
      recalculatedSubtotal = itemsTotal;
    }

    const existingShipping = Number(existing.shipping ?? existing.shipping_cost ?? 0);
    const existingTax = Number(existing.tax ?? existing.tax_amount ?? 0);
    const nextShipping = rawShippingCost !== undefined ? Number(rawShippingCost) : existingShipping;
    const nextTax = rawTaxAmount !== undefined ? Number(rawTaxAmount) : existingTax;

    if (rawShippingCost !== undefined) {
      if (poCols.size > 0) {
        if (poCols.has('shipping')) {
          updates.push('shipping = ?');
          params.push(nextShipping);
        }
        if (poCols.has('shipping_cost')) {
          updates.push('shipping_cost = ?');
          params.push(nextShipping);
        }
      } else {
        updates.push('shipping = ?');
        params.push(nextShipping);
      }
    }
    if (rawTaxAmount !== undefined) {
      if (poCols.size > 0) {
        if (poCols.has('tax')) {
          updates.push('tax = ?');
          params.push(nextTax);
        }
        if (poCols.has('tax_amount')) {
          updates.push('tax_amount = ?');
          params.push(nextTax);
        }
      } else {
        updates.push('tax = ?');
        params.push(nextTax);
      }
    }

    const totalChanged = recalculatedSubtotal !== null || rawShippingCost !== undefined || rawTaxAmount !== undefined;
    if (totalChanged) {
      const effectiveSubtotal =
        recalculatedSubtotal !== null
          ? recalculatedSubtotal
          : existing.subtotal !== undefined && existing.subtotal !== null
            ? Number(existing.subtotal)
            : Math.max(0, Number(existing.total ?? existing.total_amount ?? 0) - existingShipping - existingTax);
      const nextGrandTotal = Math.max(0, effectiveSubtotal + nextShipping + nextTax);

      if (poCols.size > 0) {
        if (poCols.has('subtotal')) {
          updates.push('subtotal = ?');
          params.push(effectiveSubtotal);
        }
        if (poCols.has('total')) {
          updates.push('total = ?');
          params.push(nextGrandTotal);
        }
        if (poCols.has('total_amount')) {
          updates.push('total_amount = ?');
          params.push(nextGrandTotal);
        }
      } else {
        updates.push('total_amount = ?');
        params.push(nextGrandTotal);
      }
    }

    // Build atomic PATCH statements (header update + optional delete/re-insert of items)
    const buildPatchPoiStmt = (
      resolvedItem: { ingredientId: string; quantity: number; unitCost: number; totalCost: number },
      variant: 'cols' | 'canonical_tenant' | 'dual_tenant' | 'dual' | 'canonical' | 'minimal'
    ): CanonicalD1Statement => {
      const itemId = `poi_${crypto.randomUUID()}`;
      if (variant === 'cols' && poiCols.size > 0) {
        const fieldVals: Array<[string, unknown]> = [
          ['id', itemId],
          ['purchase_order_id', id],
          ['po_id', id],
          ['ingredient_id', resolvedItem.ingredientId],
          ['quantity', resolvedItem.quantity],
          ['unit_cost', resolvedItem.unitCost],
          ['unit_price', resolvedItem.unitCost],
          ['total_cost', resolvedItem.totalCost],
          ['total_price', resolvedItem.totalCost],
          ['received_quantity', 0],
          ['created_at', now],
          ['tenant_id', effectiveTenant],
        ].filter(([col]) => poiCols.has(String(col))) as Array<[string, unknown]>;
        return db
          .prepare(`INSERT INTO purchase_order_items (${fieldVals.map(([c]) => c).join(', ')}) VALUES (${fieldVals.map(() => '?').join(', ')})`)
          .bind(...fieldVals.map(([, v]) => v)) as unknown as CanonicalD1Statement;
      }
      if (variant === 'canonical_tenant') {
        return db
          .prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price, tenant_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(itemId, id, resolvedItem.ingredientId, resolvedItem.quantity, resolvedItem.unitCost, resolvedItem.totalCost, effectiveTenant) as unknown as CanonicalD1Statement;
      }
      if (variant === 'dual_tenant') {
        return db
          .prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, po_id, ingredient_id, quantity, unit_cost, unit_price, total_cost, total_price, created_at, tenant_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(itemId, id, id, resolvedItem.ingredientId, resolvedItem.quantity, resolvedItem.unitCost, resolvedItem.unitCost, resolvedItem.totalCost, resolvedItem.totalCost, now, effectiveTenant) as unknown as CanonicalD1Statement;
      }
      if (variant === 'dual') {
        return db
          .prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, po_id, ingredient_id, quantity, unit_cost, unit_price, total_cost, total_price, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(itemId, id, id, resolvedItem.ingredientId, resolvedItem.quantity, resolvedItem.unitCost, resolvedItem.unitCost, resolvedItem.totalCost, resolvedItem.totalCost, now) as unknown as CanonicalD1Statement;
      }
      if (variant === 'canonical') {
        return db
          .prepare(
            `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_price, total_price)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .bind(itemId, id, resolvedItem.ingredientId, resolvedItem.quantity, resolvedItem.unitCost, resolvedItem.totalCost) as unknown as CanonicalD1Statement;
      }
      return db
        .prepare(
          `INSERT INTO purchase_order_items (id, purchase_order_id, ingredient_id, quantity, unit_cost, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .bind(itemId, id, resolvedItem.ingredientId, resolvedItem.quantity, resolvedItem.unitCost, now) as unknown as CanonicalD1Statement;
    };

    const hasHeaderUpdates = updates.length > 0;
    const hasItemUpdates = Boolean(resolvedPatchItems && resolvedPatchItems.length > 0);
    if (hasHeaderUpdates || hasItemUpdates) {
      const headerSetSql = hasHeaderUpdates ? `${updates.join(', ')}, updated_at = ?` : '';
      const headerParams = hasHeaderUpdates ? [...params, now, id] : [];
      const poiVariantsToTry: Array<'cols' | 'canonical_tenant' | 'dual_tenant' | 'dual' | 'canonical' | 'minimal'> =
        poiCols.size > 0
          ? ['cols']
          : effectiveTenant === 'default'
            ? ['canonical_tenant', 'dual_tenant', 'dual', 'canonical', 'minimal']
            : ['canonical_tenant', 'dual_tenant', 'dual', 'canonical'];

      const scopedOptions = poCols.size > 0
        ? [poCols.has('tenant_id')]
        : effectiveTenant === 'default'
          ? [true, false]
          : [true];

      let patched = false;
      let lastPatchErr: unknown = null;
      for (const scoped of scopedOptions) {
        if (!scoped && effectiveTenant !== 'default') continue;
        for (const poiVariant of poiVariantsToTry) {
          const stmts: CanonicalD1Statement[] = [];
          if (hasHeaderUpdates) {
            if (scoped) {
              stmts.push(
                db
                  .prepare(
                    `UPDATE purchase_orders SET ${headerSetSql} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
                  )
                  .bind(...headerParams, effectiveTenant) as unknown as CanonicalD1Statement
              );
            } else {
              stmts.push(
                db
                  .prepare(`UPDATE purchase_orders SET ${headerSetSql} WHERE id = ?`)
                  .bind(...headerParams) as unknown as CanonicalD1Statement
              );
            }
          }
          if (hasItemUpdates && resolvedPatchItems) {
            const deleteHasTenant = poiCols.size > 0 ? poiCols.has('tenant_id') : scoped;
            if (deleteHasTenant) {
              stmts.push(
                db
                  .prepare(
                    "DELETE FROM purchase_order_items WHERE purchase_order_id = ? AND (tenant_id = ? OR tenant_id IS NULL OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
                  )
                  .bind(id, effectiveTenant, effectiveTenant) as unknown as CanonicalD1Statement
              );
            } else {
              stmts.push(
                db
                  .prepare('DELETE FROM purchase_order_items WHERE purchase_order_id = ?')
                  .bind(id) as unknown as CanonicalD1Statement
              );
            }
            for (const item of resolvedPatchItems) {
              stmts.push(buildPatchPoiStmt(item, poiVariant));
            }
          }

          try {
            await runAtomicBatch(db as unknown as CanonicalD1Database, stmts);
            patched = true;
            break;
          } catch (err) {
            lastPatchErr = err;
            if (!isSchemaCompatError(err)) {
              throw err;
            }
          }
        }
        if (patched) break;
      }
      if (!patched && lastPatchErr) {
        throw lastPatchErr;
      }
    }

    await writePoAuditLog(db, user.id, 'purchase_order_update', id, JSON.stringify({ ...body, tenant_id: effectiveTenant }), now, effectiveTenant);

    const po = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first()) as any;
    const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
    if (po) po.items = items;

    return c.json({ success: true, data: po });
  });

  // POST /api/inventory/purchase-orders/{id}/receive - Receive purchase order items
  app.openapi(InventoryRoutes.purchaseOrders.receive as any, async (c: any) => {
    const auth = await verifyPurchaseOrderAccess(c, PO_RECEIVE_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const { id } = c.req.valid('param');
    const rawReceiveBody = await c.req.json().catch(() => ({}));
    const validReceiveBody = c.req.valid('json');
    const body = { ...(rawReceiveBody && typeof rawReceiveBody === 'object' ? rawReceiveBody : {}), ...validReceiveBody };
    const now = new Date().toISOString();

    const existing = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first().catch(() => null)) as any;
    if (!existing || !(await checkPurchaseOrderTenant(db, existing, tenantId))) {
      return c.json({ success: false, error: 'Purchase order not found' }, 404);
    }
    const effectiveTenant = await resolvePurchaseOrderConcreteTenant(db, existing, tenantId);

    if (existing.status === 'draft') {
      return c.json(
        {
          success: false,
          error: 'Cannot receive draft purchase order. Submit or order the purchase order before receiving.',
          code: 'DRAFT_PURCHASE_ORDER',
        },
        409
      );
    }
    if (existing.status === 'cancelled') {
      return c.json({ success: false, error: 'Cannot receive cancelled purchase order' }, 409);
    }

    const rawReceiptKey = String(
      c.req.header('Idempotency-Key') ||
        c.req.header('idempotency-key') ||
        body.idempotencyKey ||
        body.idempotency_key ||
        body.receiptKey ||
        body.receipt_key ||
        ''
    ).trim();

    // Early idempotency check must run before terminal-status and over-receive guards
    // so retrying a completed or partial receipt with the same key returns 200 idempotently.
    if (rawReceiptKey) {
      const exactPrefix = `${id}:${rawReceiptKey}`;
      const likePrefix = `${escapeLikePattern(exactPrefix)}:%`;
      let existingReceipt: Record<string, unknown> | null = null;
      try {
        existingReceipt = await db
          .prepare(
            "SELECT id FROM stock_movements WHERE (receipt_key = ? OR receipt_key LIKE ? ESCAPE '\\') AND reference_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          )
          .bind(exactPrefix, likePrefix, id, effectiveTenant)
          .first<Record<string, unknown>>();
      } catch {
        existingReceipt = null;
      }
      if (existingReceipt) {
        const po = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first()) as any;
        const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
        if (po) po.items = items;
        return c.json({ success: true, data: po, idempotent: true });
      }
    }

    if (existing.status === 'received') {
      return c.json({ success: false, error: 'Purchase order already received' }, 409);
    }

    let poItems: Array<Record<string, unknown>> = [];
    try {
      const poItemsRes = await db
        .prepare(
          'SELECT id, ingredient_id, quantity, unit_price, received_quantity, tenant_id FROM purchase_order_items WHERE purchase_order_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), ?) = ?'
        )
        .bind(id, effectiveTenant, effectiveTenant)
        .all();
      poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
    } catch {
      try {
        const poItemsRes = await db
          .prepare(
            'SELECT id, ingredient_id, quantity, unit_cost, received_quantity, tenant_id FROM purchase_order_items WHERE purchase_order_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), ?) = ?'
          )
          .bind(id, effectiveTenant, effectiveTenant)
          .all();
        poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
      } catch {
        try {
          const poItemsRes = await db
            .prepare(
              'SELECT id, ingredient_id, quantity, received_quantity, tenant_id FROM purchase_order_items WHERE purchase_order_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), ?) = ?'
            )
            .bind(id, effectiveTenant, effectiveTenant)
            .all();
          poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
        } catch {
          try {
            const poItemsRes = await db
              .prepare(
                'SELECT id, ingredient_id, quantity, unit_price, received_quantity FROM purchase_order_items WHERE purchase_order_id = ?'
              )
              .bind(id)
              .all();
            poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
          } catch {
            try {
              const poItemsRes = await db
                .prepare('SELECT id, ingredient_id, quantity, received_quantity FROM purchase_order_items WHERE purchase_order_id = ?')
                .bind(id)
                .all();
              poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
            } catch {
              try {
                const poItemsRes = await db
                  .prepare('SELECT ingredient_id, quantity FROM purchase_order_items WHERE purchase_order_id = ?')
                  .bind(id)
                  .all();
                poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
              } catch {
                try {
                  const poItemsRes = await db
                    .prepare('SELECT ingredient_id FROM purchase_order_items WHERE purchase_order_id = ?')
                    .bind(id)
                    .all();
                  poItems = (poItemsRes?.results as Array<Record<string, unknown>> | undefined) || [];
                } catch {
                  poItems = [];
                }
              }
            }
          }
        }
      }
    }
    poItems = poItems.filter((row) => {
      if ('tenant_id' in row && row.tenant_id !== undefined && row.tenant_id !== null && String(row.tenant_id).trim() !== '') {
        return matchesTenantRow(row, effectiveTenant);
      }
      return true;
    });

    let poHasScheduledItemsTable = poItems.length > 0;
    if (!poHasScheduledItemsTable) {
      const existingRec = existing as Record<string, unknown>;
      if (
        ('total_cost' in existingRec && Number(existingRec.total_cost) === 0) ||
        ('total_amount' in existingRec && Number(existingRec.total_amount) === 0)
      ) {
        poHasScheduledItemsTable = true;
      } else {
        const tableRow = await db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'purchase_order_items'")
          .first<{ name?: string }>()
          .catch(() => null);
        if (tableRow?.name === 'purchase_order_items') {
          poHasScheduledItemsTable = true;
        }
      }
    }

    const dedupedItemsMap = new Map<string, any>();
    for (const rawItem of body.items) {
      const key = String(rawItem.ingredientId ?? rawItem.ingredient_id ?? '').trim();
      if (!key) {
        return c.json({ success: false, error: 'ingredientId is required for each receive item' }, 400);
      }
      if (dedupedItemsMap.has(key)) {
        return c.json({ success: false, error: 'Duplicate ingredientId in receive payload is not allowed' }, 400);
      }
      dedupedItemsMap.set(key, { ...rawItem, ingredientId: key });
    }
    const uniqueItems = Array.from(dedupedItemsMap.values());

    const resolvedItems: Array<{
      item: any;
      orderedItem?: Record<string, unknown>;
      receiveQty: number;
      ingredient: any;
      usingCanonical: boolean;
      prevCost: number;
      receiptUnitCost: number;
      newCostPerUnit: number;
      receiptKey: string | null;
    }> = [];
    for (const item of uniqueItems) {
      const receiveQty = Number(item.receivedQuantity ?? item.received_quantity);
      if (!Number.isFinite(receiveQty) || receiveQty < 0) {
        return c.json({ success: false, error: 'Invalid received_quantity' }, 400);
      }
      const orderedItem = poItems.find((pi) => String(pi.ingredient_id) === String(item.ingredientId));
      if (poHasScheduledItemsTable && !orderedItem) {
        return c.json({ success: false, error: `Ingredient ${item.ingredientId} is not part of this purchase order` }, 400);
      }
      if (orderedItem && orderedItem.quantity !== undefined && orderedItem.quantity !== null) {
        const alreadyReceived = Math.max(0, Number(orderedItem.received_quantity || 0));
        if (alreadyReceived + receiveQty > Number(orderedItem.quantity)) {
          return c.json({ success: false, error: `Received quantity exceeds ordered quantity for ingredient ${item.ingredientId}` }, 400);
        }
      }
      let ingredient: any = null;
      let usingCanonical = false;
      try {
        ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(item.ingredientId).first();
      } catch {
        usingCanonical = true;
      }
      if (!ingredient) {
        ingredient = await db.prepare('SELECT * FROM inventory_items WHERE id = ?').bind(item.ingredientId).first().catch(() => null);
        if (ingredient) {
          usingCanonical = true;
        }
      }
      if (!ingredient || !(await checkIngredientTenant(db, item.ingredientId, ingredient, effectiveTenant))) {
        return c.json({ success: false, error: `Ingredient ${item.ingredientId} not found` }, 400);
      }

      const prevStock = Number(ingredient.current_stock ?? 0);
      const prevCost = Number(ingredient.cost_per_unit ?? ingredient.unit_cost ?? ingredient.unit_price ?? 0);
      const explicitUnitCost =
        item.unitCost !== undefined && item.unitCost !== null
          ? Number(item.unitCost)
          : item.unit_cost !== undefined && item.unit_cost !== null
            ? Number(item.unit_cost)
            : null;
      const orderedUnitCost =
        orderedItem?.unit_price !== undefined && orderedItem?.unit_price !== null
          ? Number(orderedItem.unit_price)
          : orderedItem?.unit_cost !== undefined && orderedItem?.unit_cost !== null
            ? Number(orderedItem.unit_cost)
            : null;
      const receiptUnitCost = explicitUnitCost !== null ? explicitUnitCost : orderedUnitCost !== null ? orderedUnitCost : prevCost;
      if (!Number.isFinite(receiptUnitCost) || receiptUnitCost < 0) {
        return c.json({ success: false, error: `Invalid unitCost for ingredient ${item.ingredientId}` }, 400);
      }
      const newCostPerUnit = calculateWeightedAverageCost(prevStock, prevCost, receiveQty, receiptUnitCost);
      const itemReceiptKey = rawReceiptKey ? `${id}:${rawReceiptKey}:${item.ingredientId}` : null;

      resolvedItems.push({
        item,
        orderedItem,
        receiveQty,
        ingredient,
        usingCanonical,
        prevCost,
        receiptUnitCost,
        newCostPerUnit,
        receiptKey: itemReceiptKey,
      });
    }

    if (!resolvedItems.some((r) => r.receiveQty > 0)) {
      return c.json({ success: false, error: 'At least one item must have receivedQuantity > 0' }, 400);
    }

    const smCols = await getTableColumns(db, 'stock_movements');
    const ingCols = await getTableColumns(db, 'ingredients');
    const invCols = await getTableColumns(db, 'inventory_items');
    const itxCols = await getTableColumns(db, 'inventory_transactions');
    const poCols = await getTableColumns(db, 'purchase_orders');

    const allItemsFullyReceived =
      poItems.length > 0
        ? poItems.every((pi) => {
            const orderedQty = Number(pi.quantity ?? 0);
            if (!Number.isFinite(orderedQty) || orderedQty <= 0) return true;
            const prevReceived = Math.max(0, Number(pi.received_quantity || 0));
            const addedNow =
              resolvedItems.find((r) => String(r.item.ingredientId) === String(pi.ingredient_id))?.receiveQty || 0;
            return prevReceived + addedNow >= orderedQty;
          })
        : true;
    const nextPoStatus = allItemsFullyReceived ? 'received' : 'partially_received';

    const buildIngUpdateStmt = (
      ingredientId: string,
      receiveQty: number,
      newCostPerUnit: number,
      receiptUnitCost: number,
      hasIngTenantCol: boolean,
      useSqlWac: boolean
    ): CanonicalD1Statement => {
      const costCol = ingCols.size === 0 || ingCols.has('cost_per_unit') ? 'cost_per_unit' : ingCols.has('unit_cost') ? 'unit_cost' : null;
      let setClause: string;
      let binds: unknown[];
      if (costCol && useSqlWac) {
        setClause =
          `${costCol} = ROUND((1.0 * ((MAX(0, COALESCE(current_stock, 0)) * MAX(0, COALESCE(${costCol}, 0))) + (? * ?))) / (MAX(0, COALESCE(current_stock, 0)) + ?), 2), ` +
          'current_stock = COALESCE(current_stock, 0) + ?, updated_at = ?';
        binds = [receiveQty, receiptUnitCost, receiveQty, receiveQty, now, ingredientId];
      } else if (costCol) {
        setClause = `current_stock = COALESCE(current_stock, 0) + ?, ${costCol} = ?, updated_at = ?`;
        binds = [receiveQty, newCostPerUnit, now, ingredientId];
      } else {
        setClause = 'current_stock = COALESCE(current_stock, 0) + ?, updated_at = ?';
        binds = [receiveQty, now, ingredientId];
      }
      const useTenantScope = Boolean(effectiveTenant && effectiveTenant !== '*' && (ingCols.size === 0 ? hasIngTenantCol : ingCols.has('tenant_id')));
      if (useTenantScope) {
        return db
          .prepare(`UPDATE ingredients SET ${setClause} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
          .bind(...binds, effectiveTenant) as unknown as CanonicalD1Statement;
      }
      return db.prepare(`UPDATE ingredients SET ${setClause} WHERE id = ?`).bind(...binds) as unknown as CanonicalD1Statement;
    };

    const buildInvUpdateStmt = (
      ingredientId: string,
      receiveQty: number,
      newCostPerUnit: number,
      receiptUnitCost: number,
      useSqlWac: boolean
    ): CanonicalD1Statement => {
      const hasCostPerUnit = invCols.size === 0 || invCols.has('cost_per_unit');
      const hasUnitCost = invCols.has('unit_cost');
      const priorCostExpr =
        hasCostPerUnit && hasUnitCost
          ? 'MAX(0, COALESCE(cost_per_unit, unit_cost, 0))'
          : hasCostPerUnit
            ? 'MAX(0, COALESCE(cost_per_unit, 0))'
            : 'MAX(0, COALESCE(unit_cost, 0))';
      const sqlWacExpr = `ROUND((1.0 * ((MAX(0, COALESCE(current_stock, 0)) * ${priorCostExpr}) + (? * ?))) / (MAX(0, COALESCE(current_stock, 0)) + ?), 2)`;

      const setParts: string[] = [];
      const binds: unknown[] = [];
      if (hasCostPerUnit) {
        if (useSqlWac) {
          setParts.push(`cost_per_unit = ${sqlWacExpr}`);
          binds.push(receiveQty, receiptUnitCost, receiveQty);
        } else {
          setParts.push('cost_per_unit = ?');
          binds.push(newCostPerUnit);
        }
      }
      if (hasUnitCost) {
        if (useSqlWac) {
          setParts.push(`unit_cost = ${sqlWacExpr}`);
          binds.push(receiveQty, receiptUnitCost, receiveQty);
        } else {
          setParts.push('unit_cost = ?');
          binds.push(newCostPerUnit);
        }
      }
      setParts.push('current_stock = COALESCE(current_stock, 0) + ?');
      binds.push(receiveQty);
      if (invCols.has('last_restocked_at')) {
        setParts.push('last_restocked_at = ?');
        binds.push(now);
      }
      setParts.push('updated_at = ?');
      binds.push(now, ingredientId);
      const useTenantScope = Boolean(effectiveTenant && effectiveTenant !== '*' && (invCols.size === 0 || invCols.has('tenant_id')));
      if (useTenantScope) {
        return db
          .prepare(`UPDATE inventory_items SET ${setParts.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
          .bind(...binds, effectiveTenant) as unknown as CanonicalD1Statement;
      }
      return db.prepare(`UPDATE inventory_items SET ${setParts.join(', ')} WHERE id = ?`).bind(...binds) as unknown as CanonicalD1Statement;
    };

    const buildSmInsertStmt = (
      movId: string,
      ingredientId: string,
      receiveQty: number,
      receiptUnitCost: number,
      receiptKey: string | null
    ): CanonicalD1Statement => {
      const baseCols: Array<[string, unknown]> = [
        ['id', movId],
        ['ingredient_id', ingredientId],
        ['type', 'purchase_receipt'],
        ['quantity', receiveQty],
        ['reference_id', id],
        ['reference_type', 'purchase_order'],
        ['notes', `Received from PO ${id}`],
        ['created_by', user.id],
        ['created_at', now],
      ];
      if (smCols.size === 0 || smCols.has('tenant_id')) {
        baseCols.push(['tenant_id', effectiveTenant || 'default']);
      }
      if (smCols.has('unit_cost')) {
        baseCols.push(['unit_cost', receiptUnitCost]);
      }
      if (smCols.has('receipt_key')) {
        baseCols.push(['receipt_key', receiptKey]);
      }
      const cols = baseCols.map(([col]) => col);
      const placeholders = cols.map(() => '?').join(', ');
      const vals = baseCols.map(([, v]) => v);
      return db
        .prepare(`INSERT INTO stock_movements (${cols.join(', ')}) VALUES (${placeholders})`)
        .bind(...vals) as unknown as CanonicalD1Statement;
    };

    const buildItxInsertStmt = (
      movId: string,
      ingredientId: string,
      receiveQty: number,
      canonicalOnly: boolean
    ): CanonicalD1Statement => {
      const hasTenant = itxCols.size === 0 || itxCols.has('tenant_id');
      if (canonicalOnly) {
        if (hasTenant) {
          return db
            .prepare(
              `INSERT INTO inventory_transactions (
                id, item_id, type, quantity, reference_type, reference_id, notes, tenant_id, created_at
              ) VALUES (?, ?, 'in', ?, 'purchase', ?, ?, ?, ?)`
            )
            .bind(movId, ingredientId, receiveQty, id, `Received from PO ${id}`, effectiveTenant || 'default', now) as unknown as CanonicalD1Statement;
        }
        return db
          .prepare(
            `INSERT INTO inventory_transactions (
              id, item_id, type, quantity, reference_type, reference_id, notes, created_at
            ) VALUES (?, ?, 'in', ?, 'purchase', ?, ?, ?)`
          )
          .bind(movId, ingredientId, receiveQty, id, `Received from PO ${id}`, now) as unknown as CanonicalD1Statement;
      }
      if (hasTenant) {
        return db
          .prepare(
            `INSERT OR IGNORE INTO inventory_transactions (
              id, item_id, type, quantity, reference_type, reference_id, notes, tenant_id, created_at
            )
            SELECT ?, ?, 'in', ?, 'purchase', ?, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
          )
          .bind(movId, ingredientId, receiveQty, id, `Received from PO ${id}`, effectiveTenant || 'default', now, ingredientId) as unknown as CanonicalD1Statement;
      }
      return db
        .prepare(
          `INSERT OR IGNORE INTO inventory_transactions (
            id, item_id, type, quantity, reference_type, reference_id, notes, created_at
          )
          SELECT ?, ?, 'in', ?, 'purchase', ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM inventory_items WHERE id = ?)`
        )
        .bind(movId, ingredientId, receiveQty, id, `Received from PO ${id}`, now, ingredientId) as unknown as CanonicalD1Statement;
    };

    const useAtomicGuards = await hasMutationGuardsTable(db);

    if (useAtomicGuards) {
      const batchStmts: CanonicalD1Statement[] = [];
      const poHasTenant = poCols.size === 0 || poCols.has('tenant_id');

      for (const entry of resolvedItems) {
        const { item, orderedItem, receiveQty, ingredient, usingCanonical, receiptUnitCost, newCostPerUnit, receiptKey } = entry;
        if (receiveQty <= 0) continue;
        const movId = `mov_${crypto.randomUUID()}`;
        const hasIngTenantCol = Boolean(ingredient && typeof ingredient === 'object' && 'tenant_id' in ingredient);
        const poItemId = orderedItem?.id ? String(orderedItem.id) : undefined;

        if (poItemId) {
          batchStmts.push(
            db
              .prepare(
                'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND purchase_order_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)'
              )
              .bind(receiveQty, poItemId, id, receiveQty) as unknown as CanonicalD1Statement
          );
          batchStmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
        } else if (poHasScheduledItemsTable) {
          batchStmts.push(
            db
              .prepare(
                'UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE purchase_order_id = ? AND ingredient_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)'
              )
              .bind(receiveQty, id, item.ingredientId, receiveQty) as unknown as CanonicalD1Statement
          );
          batchStmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));
        }

        if (!usingCanonical) {
          batchStmts.push(buildIngUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, hasIngTenantCol, true));
          batchStmts.push(buildSmInsertStmt(movId, item.ingredientId, receiveQty, receiptUnitCost, receiptKey));
          if (invCols.size > 0) {
            batchStmts.push(buildInvUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, true));
          }
          if (itxCols.size > 0) {
            batchStmts.push(buildItxInsertStmt(movId, item.ingredientId, receiveQty, false));
          }
        } else {
          batchStmts.push(buildInvUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, true));
          batchStmts.push(buildItxInsertStmt(movId, item.ingredientId, receiveQty, true));
        }
      }

      // Compute final PO status in SQL after line item increments so concurrent partial receipts
      // transition accurately to 'received' once all ordered quantities are fulfilled.
      const statusExpr = poHasScheduledItemsTable
        ? `CASE WHEN NOT EXISTS (
            SELECT 1 FROM purchase_order_items
            WHERE purchase_order_id = ?
              AND quantity IS NOT NULL
              AND quantity > 0
              AND COALESCE(received_quantity, 0) < quantity
          ) THEN 'received' ELSE 'partially_received' END`
        : '?';
      const statusBinds: unknown[] = poHasScheduledItemsTable ? [id, now, id] : [nextPoStatus, now, id];
      if (effectiveTenant && effectiveTenant !== '*' && poHasTenant) {
        batchStmts.push(
          db
            .prepare(
              `UPDATE purchase_orders SET status = ${statusExpr}, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            )
            .bind(...statusBinds, effectiveTenant) as unknown as CanonicalD1Statement
        );
      } else {
        batchStmts.push(
          db
            .prepare(
              `UPDATE purchase_orders SET status = ${statusExpr}, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled')`
            )
            .bind(...statusBinds) as unknown as CanonicalD1Statement
        );
      }
      batchStmts.push(buildPoStateGuardStmt(db as unknown as CanonicalD1Database));

      try {
        await runAtomicBatch(db as unknown as CanonicalD1Database, batchStmts);
      } catch (err) {
        if (rawReceiptKey && isUniqueConstraintError(err)) {
          const po = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first()) as any;
          const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
          if (po) po.items = items;
          return c.json({ success: true, data: po, idempotent: true });
        }
        if (isCasConflictError(err)) {
          return c.json({ success: false, error: 'Concurrent receive conflict or purchase order already received' }, 409);
        }
        throw err;
      }
    } else {
      const appliedUpdates: Array<{
        poItemId?: string;
        ingredientId: string;
        receiveQty: number;
        prevCost: number;
        movId: string;
        usingCanonical: boolean;
      }> = [];

      const rollbackAppliedUpdates = async () => {
        for (const applied of [...appliedUpdates].reverse()) {
          if (applied.poItemId) {
            await db
              .prepare('UPDATE purchase_order_items SET received_quantity = MAX(0, COALESCE(received_quantity, 0) - ?) WHERE id = ?')
              .bind(applied.receiveQty, applied.poItemId)
              .run()
              .catch(() => null);
          } else {
            await db
              .prepare('UPDATE purchase_order_items SET received_quantity = MAX(0, COALESCE(received_quantity, 0) - ?) WHERE purchase_order_id = ? AND ingredient_id = ?')
              .bind(applied.receiveQty, id, applied.ingredientId)
              .run()
              .catch(() => null);
          }
          if (!applied.usingCanonical) {
            const costResetCol = ingCols.size === 0 || ingCols.has('cost_per_unit') ? 'cost_per_unit' : ingCols.has('unit_cost') ? 'unit_cost' : null;
            const ingRollbackSet = costResetCol
              ? `current_stock = MAX(0, COALESCE(current_stock, 0) - ?), ${costResetCol} = ?, updated_at = ?`
              : 'current_stock = MAX(0, COALESCE(current_stock, 0) - ?), updated_at = ?';
            const ingRollbackBinds = costResetCol
              ? [applied.receiveQty, applied.prevCost, now, applied.ingredientId]
              : [applied.receiveQty, now, applied.ingredientId];
            if (effectiveTenant && effectiveTenant !== '*') {
              await db
                .prepare(`UPDATE ingredients SET ${ingRollbackSet} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
                .bind(...ingRollbackBinds, effectiveTenant)
                .run()
                .catch(() => {
                  if (effectiveTenant !== 'default') return null;
                  return db
                    .prepare(`UPDATE ingredients SET ${ingRollbackSet} WHERE id = ?`)
                    .bind(...ingRollbackBinds)
                    .run()
                    .catch(() => null);
                });
            } else {
              await db
                .prepare(`UPDATE ingredients SET ${ingRollbackSet} WHERE id = ?`)
                .bind(...ingRollbackBinds)
                .run()
                .catch(() => null);
            }
            await db.prepare('DELETE FROM stock_movements WHERE id = ?').bind(applied.movId).run().catch(() => null);
          }
          const invCostResetCol = invCols.size === 0 || invCols.has('cost_per_unit') ? 'cost_per_unit' : invCols.has('unit_cost') ? 'unit_cost' : null;
          const invRollbackSet = invCostResetCol
            ? `current_stock = MAX(0, COALESCE(current_stock, 0) - ?), ${invCostResetCol} = ?, updated_at = ?`
            : 'current_stock = MAX(0, COALESCE(current_stock, 0) - ?), updated_at = ?';
          const invRollbackBinds = invCostResetCol
            ? [applied.receiveQty, applied.prevCost, now, applied.ingredientId]
            : [applied.receiveQty, now, applied.ingredientId];
          if (effectiveTenant && effectiveTenant !== '*') {
            await db
              .prepare(`UPDATE inventory_items SET ${invRollbackSet} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
              .bind(...invRollbackBinds, effectiveTenant)
              .run()
              .catch(() => {
                if (effectiveTenant !== 'default') return null;
                return db
                  .prepare(`UPDATE inventory_items SET ${invRollbackSet} WHERE id = ?`)
                  .bind(...invRollbackBinds)
                  .run()
                  .catch(() => null);
              });
          } else {
            await db
              .prepare(`UPDATE inventory_items SET ${invRollbackSet} WHERE id = ?`)
              .bind(...invRollbackBinds)
              .run()
              .catch(() => null);
          }
          await db.prepare('DELETE FROM inventory_transactions WHERE id = ?').bind(applied.movId).run().catch(() => null);
        }
      };

      for (const { item, orderedItem, receiveQty, ingredient, usingCanonical, prevCost, receiptUnitCost, newCostPerUnit, receiptKey } of resolvedItems) {
        if (receiveQty <= 0) continue;
        const movId = `mov_${crypto.randomUUID()}`;
        const hasIngTenantCol = Boolean(ingredient && typeof ingredient === 'object' && 'tenant_id' in ingredient);
        const poItemId = orderedItem?.id ? String(orderedItem.id) : undefined;
        let itemUpdate: any = null;
        if (poItemId) {
          itemUpdate = await db
            .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND purchase_order_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)')
            .bind(receiveQty, poItemId, id, receiveQty)
            .run()
            .catch((err: unknown) => {
              if (effectiveTenant !== 'default') throw err;
              return db
                .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)')
                .bind(receiveQty, poItemId, receiveQty)
                .run()
                .catch(() =>
                  db
                    .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE purchase_order_id = ? AND ingredient_id = ? AND COALESCE(received_quantity, 0) + ? <= quantity')
                    .bind(receiveQty, id, item.ingredientId, receiveQty)
                    .run()
                    .catch(() => null)
                );
            });
        } else {
          itemUpdate = await db
            .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE purchase_order_id = ? AND ingredient_id = ? AND (quantity IS NULL OR COALESCE(received_quantity, 0) + ? <= quantity)')
            .bind(receiveQty, id, item.ingredientId, receiveQty)
            .run()
            .catch((err: unknown) => {
              if (effectiveTenant !== 'default') throw err;
              return db
                .prepare('UPDATE purchase_order_items SET received_quantity = COALESCE(received_quantity, 0) + ? WHERE purchase_order_id = ? AND ingredient_id = ? AND COALESCE(received_quantity, 0) + ? <= quantity')
                .bind(receiveQty, id, item.ingredientId, receiveQty)
                .run()
                .catch(() => null);
            });
        }
        if (itemUpdate?.meta && typeof itemUpdate.meta.changes === 'number' && itemUpdate.meta.changes === 0) {
          await rollbackAppliedUpdates();
          return c.json({ success: false, error: `Concurrent receive conflict or over-receive for ingredient ${item.ingredientId}` }, 409);
        }

        if (!usingCanonical) {
          try {
            await buildIngUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, hasIngTenantCol, false).run?.();
          } catch (err) {
            if (effectiveTenant !== 'default' || !isSchemaCompatError(err)) throw err;
            await db
              .prepare('UPDATE ingredients SET current_stock = COALESCE(current_stock, 0) + ?, updated_at = ? WHERE id = ?')
              .bind(receiveQty, now, item.ingredientId)
              .run();
          }

          try {
            await buildSmInsertStmt(movId, item.ingredientId, receiveQty, receiptUnitCost, receiptKey).run?.();
          } catch (err) {
            if (rawReceiptKey && isUniqueConstraintError(err)) {
              await rollbackAppliedUpdates();
              const po = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first()) as any;
              const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
              if (po) po.items = items;
              return c.json({ success: true, data: po, idempotent: true });
            }
            if (!isSchemaCompatError(err) || effectiveTenant !== 'default') throw err;
            await db
              .prepare(
                `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_id, reference_type, notes, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(movId, item.ingredientId, 'purchase_receipt', receiveQty, id, 'purchase_order', `Received from PO ${id}`, user.id, now)
              .run();
          }

          await buildInvUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, false).run?.().catch((err: unknown) => {
            if (!isSchemaCompatError(err)) throw err;
          });
          await buildItxInsertStmt(movId, item.ingredientId, receiveQty, false).run?.().catch((err: unknown) => {
            if (!isSchemaCompatError(err)) throw err;
          });
        } else {
          try {
            await buildInvUpdateStmt(item.ingredientId, receiveQty, newCostPerUnit, receiptUnitCost, false).run?.();
          } catch (err) {
            if (effectiveTenant !== 'default' || !isSchemaCompatError(err)) throw err;
            await db
              .prepare('UPDATE inventory_items SET current_stock = COALESCE(current_stock, 0) + ?, updated_at = ? WHERE id = ?')
              .bind(receiveQty, now, item.ingredientId)
              .run();
          }
          try {
            await buildItxInsertStmt(movId, item.ingredientId, receiveQty, true).run?.();
          } catch (err) {
            if (effectiveTenant !== 'default' || !isSchemaCompatError(err)) throw err;
            await db
              .prepare(
                `INSERT INTO inventory_transactions (id, item_id, type, quantity, reference_type, reference_id, notes, created_at)
                 VALUES (?, ?, 'in', ?, 'purchase', ?, ?, ?)`
              )
              .bind(movId, item.ingredientId, receiveQty, id, `Received from PO ${id}`, now)
              .run();
          }
        }

        appliedUpdates.push({
          poItemId,
          ingredientId: String(item.ingredientId),
          receiveQty,
          prevCost,
          movId,
          usingCanonical,
        });
      }

      let casRes: any;
      if (effectiveTenant && effectiveTenant !== '*') {
        try {
          casRes = await db
            .prepare(
              "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
            )
            .bind(nextPoStatus, now, id, effectiveTenant)
            .run();
        } catch (err) {
          if (effectiveTenant !== 'default') throw err;
          casRes = await db
            .prepare(
              "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled')"
            )
            .bind(nextPoStatus, now, id)
            .run();
        }
      } else {
        casRes = await db
          .prepare(
            "UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN ('draft', 'received', 'cancelled')"
          )
          .bind(nextPoStatus, now, id)
          .run();
      }
      if (casRes && casRes.meta && typeof casRes.meta.changes === 'number' && casRes.meta.changes === 0) {
        await rollbackAppliedUpdates();
        return c.json({ success: false, error: 'Purchase order already received' }, 409);
      }
    }

    await writePoAuditLog(db, user.id, 'purchase_order_receive', id, JSON.stringify({ ...body, tenant_id: effectiveTenant }), now, effectiveTenant);

    const po = (await db.prepare('SELECT * FROM purchase_orders WHERE id = ?').bind(id).first()) as any;
    const items = await fetchTenantScopedPoItems(db, id, effectiveTenant);
    if (po) po.items = items;

    return c.json({ success: true, data: po });
  });
}

