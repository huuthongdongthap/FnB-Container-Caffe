import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from '../../types/env';
import { InventoryRoutes } from '../../schemas/inventory';
import { getDatabase } from '../../lib/db';
import { matchesTenantRow } from '../../middleware/tenant';
import {
  FORBIDDEN_TENANT_SENTINEL,
  INVENTORY_MUTATION_ROLES,
  INVENTORY_OUTBOUND_ROLES,
  INVENTORY_READ_ROLES,
  resolveInventoryTenant,
  verifyInventoryAccess,
} from './inventory-auth';
import {
  buildStockGuardStmt,
  executeAtomicStockMutation,
  isCasConflictError,
  isSchemaCompatError,
  runAtomicBatch,
  type CanonicalD1Database,
  type CanonicalD1Statement,
} from '@aura/domain-inventory';

export { FORBIDDEN_TENANT_SENTINEL };

export function resolveOpenApiIngredientTenant(c: any): string {
  return resolveInventoryTenant(c);
}

async function verifyMovementAccess(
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
  if ('tenant_id' in row && row.tenant_id !== undefined && row.tenant_id !== null && String(row.tenant_id).trim() !== '') {
    return matchesTenantRow(row, normTenant);
  }
  const ingRow = (await db
    .prepare('SELECT id, tenant_id FROM ingredients WHERE id = ?')
    .bind(id)
    .first()
    .catch(() => null)) as Record<string, unknown> | null;
  if (ingRow && 'tenant_id' in ingRow && ingRow.tenant_id !== undefined) {
    return matchesTenantRow(ingRow, normTenant);
  }
  const invRow = (await db
    .prepare('SELECT id, tenant_id FROM inventory_items WHERE id = ?')
    .bind(id)
    .first()
    .catch(() => null)) as Record<string, unknown> | null;
  if (invRow && 'tenant_id' in invRow && invRow.tenant_id !== undefined) {
    return matchesTenantRow(invRow, normTenant);
  }
  if ('tenant_id' in row && row.tenant_id !== undefined) {
    return matchesTenantRow(row, normTenant);
  }
  return normTenant === 'default';
}

function mapToCanonicalTxType(type: string, quantity: number): string {
  if (type === 'in' || type === 'out' || type === 'waste' || type === 'reserve' || type === 'release') {
    return type;
  }
  if (type === 'adjustment' || type === 'adjust') {
    return 'adjust';
  }
  if (type === 'transfer') {
    return quantity < 0 ? 'out' : 'in';
  }
  return quantity >= 0 ? 'in' : 'adjust';
}

function mapToCanonicalRefType(refType?: string | null): string | null {
  if (!refType) return null;
  if (refType === 'order' || refType === 'purchase' || refType === 'adjustment' || refType === 'waste_report' || refType === 'sync') {
    return refType;
  }
  if (refType === 'sale') return 'order';
  if (refType === 'purchase_order') return 'purchase';
  if (refType === 'waste') return 'waste_report';
  if (refType === 'manual' || refType === 'audit' || refType === 'transfer' || refType === 'production') return 'adjustment';
  return null;
}

export function registerMovementHandlers(app: OpenAPIHono<{ Bindings: Env }>) {
  // GET /api/inventory/movements - List stock movements
  app.openapi(InventoryRoutes.movements.list as any, async (c: any) => {
    const auth = await verifyMovementAccess(c, INVENTORY_READ_ROLES);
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
    const fetchLimit = tenantId === '*' ? limit : Math.max(limit * 10, 500);
    const fetchOffset = tenantId === '*' ? offset : 0;

    let whereClause = '';
    const params: (string | number)[] = [];

    const queryIngredientId = query.ingredientId ?? query.ingredient_id;
    const queryDateFrom = query.dateFrom ?? query.date_from;
    const queryDateTo = query.dateTo ?? query.date_to;

    if (queryIngredientId) {
      whereClause += 'WHERE ingredient_id = ? ';
      params.push(queryIngredientId);
    }

    if (query.type) {
      whereClause += whereClause ? 'AND type = ? ' : 'WHERE type = ? ';
      params.push(query.type);
    }

    if (queryDateFrom) {
      whereClause += whereClause ? 'AND created_at >= ? ' : 'WHERE created_at >= ? ';
      params.push(queryDateFrom);
    }

    if (queryDateTo) {
      whereClause += whereClause ? 'AND created_at <= ? ' : 'WHERE created_at <= ? ';
      params.push(queryDateTo);
    }

    let total = 0;
    let itemsResults: any[] = [];
    let usingCanonical = false;
    let sqlTenantScoped = false;

    const aliasWhere = whereClause
      ? whereClause.replace(/ingredient_id/g, 'sm.ingredient_id').replace(/created_at/g, 'sm.created_at').replace(/\btype =/g, 'sm.type =')
      : '';
    const scopedMovementWhere = `${aliasWhere ? aliasWhere : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(sm.tenant_id), ''), 'default') = ?`;

    if (tenantId !== '*') {
      try {
        const scopedCount = (await db.prepare(
          `SELECT COUNT(*) as total FROM stock_movements sm ${scopedMovementWhere}`
        ).bind(...params, tenantId).first()) as { total: number } | null;
        total = scopedCount?.total || 0;
        let scopedItems: { results: any[] };
        try {
          scopedItems = (await db.prepare(
            `SELECT sm.*, COALESCE(i.name, ii.name) as ingredient_name, COALESCE(i.sku, ii.sku, ii.id) as ingredient_sku, COALESCE(i.unit, ii.unit) as ingredient_unit
             FROM stock_movements sm
             LEFT JOIN ingredients i ON sm.ingredient_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?
             LEFT JOIN inventory_items ii ON sm.ingredient_id = ii.id AND COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default') = ?
             ${scopedMovementWhere}
             ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
          ).bind(tenantId, tenantId, ...params, tenantId, limit, offset).all()) as { results: any[] };
        } catch (joinErr) {
          if (tenantId !== 'default') throw joinErr;
          scopedItems = (await db.prepare(
            `SELECT sm.*, COALESCE(i.name, ii.name) as ingredient_name, COALESCE(i.sku, ii.sku, ii.id) as ingredient_sku, COALESCE(i.unit, ii.unit) as ingredient_unit
             FROM stock_movements sm
             LEFT JOIN ingredients i ON sm.ingredient_id = i.id
             LEFT JOIN inventory_items ii ON sm.ingredient_id = ii.id
             ${scopedMovementWhere}
             ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
          ).bind(...params, tenantId, limit, offset).all()) as { results: any[] };
        }
        itemsResults = scopedItems.results || [];
        sqlTenantScoped = true;
      } catch {
        sqlTenantScoped = false;
      }
    }

    if (!sqlTenantScoped) {
      try {
        const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM stock_movements ${whereClause}`).bind(...params).first()) as { total: number } | null;
        total = countResult?.total || 0;
      } catch {
        usingCanonical = true;
      }

      if (!usingCanonical && total > 0) {
        try {
          if (tenantId !== '*') {
            const items = (await db.prepare(
              `SELECT sm.*, COALESCE(i.name, ii.name) as ingredient_name, COALESCE(i.sku, ii.sku, ii.id) as ingredient_sku, COALESCE(i.unit, ii.unit) as ingredient_unit
               FROM stock_movements sm
               LEFT JOIN ingredients i ON sm.ingredient_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?
               LEFT JOIN inventory_items ii ON sm.ingredient_id = ii.id AND COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default') = ?
               ${aliasWhere}
               ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
            ).bind(tenantId, tenantId, ...params, fetchLimit, fetchOffset).all()) as { results: any[] };
            itemsResults = items.results || [];
          } else {
            const items = (await db.prepare(
              `SELECT sm.*, COALESCE(i.name, ii.name) as ingredient_name, COALESCE(i.sku, ii.sku, ii.id) as ingredient_sku, COALESCE(i.unit, ii.unit) as ingredient_unit
               FROM stock_movements sm
               LEFT JOIN ingredients i ON sm.ingredient_id = i.id
               LEFT JOIN inventory_items ii ON sm.ingredient_id = ii.id
               ${aliasWhere}
               ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
            ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
            itemsResults = items.results || [];
          }
        } catch {
          try {
            const items = (await db.prepare(
              `SELECT * FROM stock_movements ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`
            ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
            itemsResults = items.results || [];
          } catch {
            itemsResults = [];
          }
        }
      }
    }

    if (usingCanonical) {
      const canonicalParams = params.map((p) => (p === 'adjustment' ? 'adjust' : p));
      const canonicalWhere = whereClause.replace(/ingredient_id/g, 'item_id');
      const canonicalAliasWhere = whereClause
        ? whereClause.replace(/ingredient_id/g, 'sm.item_id').replace(/created_at/g, 'sm.created_at').replace(/\btype =/g, 'sm.type =')
        : '';
      if (tenantId !== '*') {
        try {
          const scopedCanonicalWhere = `${canonicalAliasWhere ? canonicalAliasWhere : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(sm.tenant_id), ''), 'default') = ?`;
          const countResult = (await db.prepare(
            `SELECT COUNT(*) as total FROM inventory_transactions sm ${scopedCanonicalWhere}`
          ).bind(...canonicalParams, tenantId).first()) as { total: number } | null;
          total = countResult?.total || 0;
          const items = (await db.prepare(
            `SELECT sm.*, sm.item_id as ingredient_id, CASE WHEN sm.type = 'adjust' THEN 'adjustment' ELSE sm.type END as type, i.name as ingredient_name, COALESCE(i.sku, i.id) as ingredient_sku, i.unit as ingredient_unit
             FROM inventory_transactions sm
             LEFT JOIN inventory_items i ON sm.item_id = i.id AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?
             ${scopedCanonicalWhere}
             ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
          ).bind(tenantId, ...canonicalParams, tenantId, limit, offset).all()) as { results: any[] };
          itemsResults = items.results || [];
          sqlTenantScoped = true;
        } catch {
          sqlTenantScoped = false;
        }
      }
      if (!sqlTenantScoped) {
        const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM inventory_transactions ${canonicalWhere}`).bind(...canonicalParams).first().catch(() => null)) as { total: number } | null;
        total = countResult?.total || 0;
        try {
          const items = (await db.prepare(
            `SELECT sm.*, sm.item_id as ingredient_id, CASE WHEN sm.type = 'adjust' THEN 'adjustment' ELSE sm.type END as type, i.name as ingredient_name, COALESCE(i.sku, i.id) as ingredient_sku, i.unit as ingredient_unit
             FROM inventory_transactions sm
             LEFT JOIN inventory_items i ON sm.item_id = i.id
             ${canonicalAliasWhere}
             ORDER BY sm.created_at DESC LIMIT ? OFFSET ?`
          ).bind(...canonicalParams, fetchLimit, fetchOffset).all()) as { results: any[] };
          itemsResults = items.results || [];
        } catch {
          itemsResults = [];
        }
      }
    }

    if (tenantId !== '*' && itemsResults.length > 0) {
      const allowedIngredientIds = new Set<string>();
      for (const row of itemsResults) {
        const ingId = String(row.ingredient_id || row.item_id || '').trim();
        if (ingId && (await checkIngredientTenant(db, ingId, row, tenantId))) {
          allowedIngredientIds.add(ingId);
        }
      }
      const checked = itemsResults.filter((row) => {
        const ingId = String(row.ingredient_id || row.item_id || '').trim();
        return Boolean(ingId) && allowedIngredientIds.has(ingId);
      });
      if (!sqlTenantScoped) {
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

  // POST /api/inventory/movements - Create stock movement (adjustment)
  app.openapi(InventoryRoutes.movements.create as any, async (c: any) => {
    const rawBody = c.req.valid('json') as Record<string, any>;
    const normalizedIngredientId = String(rawBody.ingredientId ?? rawBody.ingredient_id ?? '').trim();
    const body: Record<string, any> = {
      ...rawBody,
      ingredientId: normalizedIngredientId,
      referenceId: rawBody.referenceId ?? rawBody.reference_id,
      referenceType: rawBody.referenceType ?? rawBody.reference_type,
      unitCost: rawBody.unitCost ?? rawBody.unit_cost,
    };
    const rawType = String(body.type || '').toLowerCase();
    const isOutboundType = ['waste', 'usage', 'consumption', 'out'].includes(rawType);
    const allowedRoles = isOutboundType ? INVENTORY_OUTBOUND_ROLES : INVENTORY_MUTATION_ROLES;
    const auth = await verifyMovementAccess(c, allowedRoles);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403);
    }
    const now = new Date().toISOString();

    let ingredient: any = null;
    let usingCanonical = false;
    try {
      ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(body.ingredientId).first();
    } catch {
      usingCanonical = true;
    }
    if (!ingredient) {
      ingredient = await db.prepare('SELECT * FROM inventory_items WHERE id = ?').bind(body.ingredientId).first().catch(() => null);
      if (ingredient) {
        usingCanonical = true;
      }
    }
    const hasIngredientTenantCol = Boolean(ingredient && typeof ingredient === 'object' && 'tenant_id' in ingredient);
    let hasCanonicalTenantRow = false;
    if (ingredient && !usingCanonical && (!hasIngredientTenantCol || !ingredient.tenant_id)) {
      const canonicalRow = (await db
        .prepare('SELECT id, tenant_id FROM inventory_items WHERE id = ?')
        .bind(body.ingredientId)
        .first()
        .catch(() => null)) as Record<string, unknown> | null;
      if (canonicalRow && typeof canonicalRow === 'object' && 'tenant_id' in canonicalRow && canonicalRow.tenant_id !== undefined) {
        hasCanonicalTenantRow = true;
        if (!ingredient.tenant_id && typeof canonicalRow.tenant_id === 'string' && canonicalRow.tenant_id.trim()) {
          ingredient.tenant_id = canonicalRow.tenant_id.trim();
        }
      }
    }
    if (ingredient && !ingredient.tenant_id && tenantId === '*') {
      const auditRow = (await db
        .prepare(
          "SELECT tenant_id FROM audit_logs WHERE (entity_id = ? OR resource_id = ?) AND tenant_id IS NOT NULL AND TRIM(tenant_id) != '' AND TRIM(tenant_id) != '*' ORDER BY created_at DESC LIMIT 1"
        )
        .bind(body.ingredientId, body.ingredientId)
        .first()
        .catch(() => null)) as { tenant_id?: string } | null;
      if (auditRow?.tenant_id && String(auditRow.tenant_id).trim()) {
        ingredient.tenant_id = String(auditRow.tenant_id).trim();
      }
    }
    const hasAnyTenantScope = hasIngredientTenantCol || hasCanonicalTenantRow;
    if (ingredient && !usingCanonical && !hasAnyTenantScope && tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped ingredient schema required' }, 503);
    }
    if (!ingredient || !(await checkIngredientTenant(db, body.ingredientId, ingredient, tenantId))) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }

    const expectedStock = body.expectedStock ?? body.expected_stock;
    const expectedUpdatedAt = body.expectedUpdatedAt ?? body.expected_updated_at;
    const targetStock = body.targetStock ?? body.target_stock;

    // Re-read fresh stock row so a concurrent mutation between the first
    // SELECT and CAS validation is detected (changes hook runs in afterFirst).
    const freshTable = usingCanonical ? 'inventory_items' : 'ingredients';
    const freshRow = await db
      .prepare(`SELECT current_stock, updated_at FROM ${freshTable} WHERE id = ?`)
      .bind(body.ingredientId)
      .first<{ current_stock?: number; updated_at?: string }>()
      .catch(() => null);
    const freshStock = freshRow ? Number(freshRow.current_stock || 0) : Number(ingredient.current_stock || 0);
    const freshUpdatedAt = freshRow ? String(freshRow.updated_at || '') : String(ingredient.updated_at || '');
    const previousStock = freshStock;

    if (
      expectedUpdatedAt !== undefined &&
      String(freshUpdatedAt) !== String(expectedUpdatedAt)
    ) {
      return c.json(
        { success: false, error: 'Stock changed concurrently. Please reload and recount.' },
        409
      );
    }
    if (expectedStock !== undefined && freshStock !== Number(expectedStock)) {
      return c.json(
        { success: false, error: 'Stock changed concurrently. Please reload and recount.' },
        409
      );
    }

    const isTargetStocktake =
      (rawType === 'adjustment' || rawType === 'adjust') && targetStock !== undefined;
    const rawQty = Number(body.quantity ?? 0);
    const signedQty = isTargetStocktake
      ? Number(targetStock) - previousStock
      : isOutboundType
        ? -Math.abs(rawQty)
        : (rawType === 'in' || rawType === 'purchase_receipt')
          ? Math.abs(rawQty)
          : rawQty;
    const newStock = previousStock + signedQty;
    if (newStock < 0) {
      return c.json({ success: false, error: 'Insufficient stock' }, 400);
    }

    let id = `mov_${crypto.randomUUID()}`;
    const canonicalTxType = mapToCanonicalTxType(body.type, signedQty);
    const canonicalRefType = mapToCanonicalRefType(body.referenceType);
    const movementUnitCost =
      body.unitCost !== undefined && body.unitCost !== null && Number.isFinite(Number(body.unitCost))
        ? Number(body.unitCost)
        : Number(ingredient.cost_per_unit ?? ingredient.unit_cost ?? 0);

    const effectiveTenant = tenantId !== '*'
      ? tenantId
      : ((typeof ingredient?.tenant_id === 'string' && ingredient.tenant_id.trim() && ingredient.tenant_id.trim() !== '*' && ingredient.tenant_id.trim().toLowerCase() !== 'hq' ? ingredient.tenant_id.trim() : '') || 'default');
    const writeTenant = effectiveTenant || 'default';
    if (!hasAnyTenantScope && tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped ingredient schema required' }, 503);
    }
    if (!usingCanonical) {
      const mutation = await executeAtomicStockMutation({
        db: db as unknown as CanonicalD1Database,
        tenantId: writeTenant,
        ingredientId: body.ingredientId,
        delta: signedQty,
        movementType: body.type,
        unitCost: movementUnitCost,
        referenceId: body.referenceId || null,
        referenceType: body.referenceType || null,
        notes: body.notes || null,
        createdBy: user.id,
        allowNegative: false,
        hasTenantCol: hasIngredientTenantCol,
        now,
        // Transactional CAS: apply expected stock/version as SQL predicates so a
        // concurrent mutation between the fresh read and the UPDATE is rejected.
        // For target-stocktake the expected current stock/version is the freshly
        // read previousStock/freshUpdatedAt (so the delta lands exactly on
        // targetStock); otherwise it is the caller-supplied expectedStock /
        // expectedUpdatedAt.
        expectedStock: isTargetStocktake ? previousStock : expectedStock ?? undefined,
        expectedUpdatedAt: isTargetStocktake ? freshUpdatedAt : expectedUpdatedAt ?? undefined,
      });
      if (!mutation.ok) {
        if (mutation.code === 'CONFLICT') {
          return c.json({ success: false, error: 'Insufficient stock' }, 400);
        }
        return c.json({ success: false, error: 'Failed to update stock for tenant' }, 500);
      }
      if (mutation.movementId) {
        id = mutation.movementId;
      }
    } else {
      const buildCanonicalStmts = (opts: { withGuard: boolean; withTenantCol: boolean }): CanonicalD1Statement[] => {
        const stmts: CanonicalD1Statement[] = [];
        const tenantWhere = opts.withTenantCol
          ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          : '';
        const floorWhere = signedQty < 0 ? ' AND (COALESCE(current_stock, 0) + ?) >= 0' : '';
        const invBinds: unknown[] = [signedQty, now, body.ingredientId];
        if (signedQty < 0) invBinds.push(signedQty);
        if (opts.withTenantCol) invBinds.push(writeTenant);

        stmts.push(
          db
            .prepare(
              `UPDATE inventory_items SET current_stock = COALESCE(current_stock, 0) + ?, updated_at = ? WHERE id = ?${floorWhere}${tenantWhere}`
            )
            .bind(...invBinds) as unknown as CanonicalD1Statement
        );
        if (opts.withGuard && signedQty < 0) {
          stmts.push(buildStockGuardStmt(db as unknown as CanonicalD1Database));
        }
        if (opts.withTenantCol) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, tenant_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(
                id,
                body.ingredientId,
                canonicalTxType,
                signedQty,
                canonicalRefType,
                body.referenceId || null,
                body.notes || body.type || null,
                writeTenant,
                now
              ) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO inventory_transactions (
                  id, item_id, type, quantity, reference_type, reference_id, notes, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .bind(
                id,
                body.ingredientId,
                canonicalTxType,
                signedQty,
                canonicalRefType,
                body.referenceId || null,
                body.notes || body.type || null,
                now
              ) as unknown as CanonicalD1Statement
          );
        }
        return stmts;
      };

      const canonicalAttempts: Array<{ withGuard: boolean; withTenantCol: boolean }> = [
        { withGuard: true, withTenantCol: true },
        { withGuard: false, withTenantCol: true },
      ];
      if (tenantId === 'default' && writeTenant === 'default') {
        canonicalAttempts.push({ withGuard: false, withTenantCol: false });
      }

      let applied = false;
      for (let i = 0; i < canonicalAttempts.length; i++) {
        const attempt = canonicalAttempts[i];
        try {
          const results = await runAtomicBatch(db as unknown as CanonicalD1Database, buildCanonicalStmts(attempt));
          const changes = results[0]?.meta?.changes;
          if (signedQty < 0 && typeof changes === 'number' && changes === 0) {
            return c.json({ success: false, error: 'Insufficient stock' }, 400);
          }
          applied = true;
          break;
        } catch (err) {
          if (isCasConflictError(err)) {
            return c.json({ success: false, error: 'Insufficient stock' }, 400);
          }
          if (isSchemaCompatError(err) && i < canonicalAttempts.length - 1) {
            continue;
          }
          return c.json({ success: false, error: 'Failed to update stock for tenant' }, 500);
        }
      }
      if (!applied) {
        return c.json({ success: false, error: 'Failed to update stock for tenant' }, 500);
      }
    }

    const auditTenant = effectiveTenant || 'default';
    const metaStr = JSON.stringify({ ...body, tenant_id: auditTenant });
    try {
      await db.prepare(
        `INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, entity_type, entity_id, details, metadata, tenant_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(user.id, user.id, user.id, 'stock_movement_create', 'stock_movement', id, 'stock_movement', id, metaStr, metaStr, auditTenant, now).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, details, metadata, tenant_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(`audit_${crypto.randomUUID()}`, user.id, 'stock_movement_create', 'stock_movement', id, metaStr, metaStr, auditTenant, now).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, tenant_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(`audit_${crypto.randomUUID()}`, user.id, 'stock_movement_create', 'stock_movement', id, metaStr, auditTenant, now).run();
        } catch {
          try {
            await db.prepare(
              `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, tenant_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(user.id, user.id, 'stock_movement_create', 'stock_movement', id, metaStr, auditTenant, now).run();
          } catch {
            try {
              await db.prepare(
                `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).bind(`audit_${crypto.randomUUID()}`, user.id, 'stock_movement_create', 'stock_movement', id, metaStr, now).run();
            } catch {
              try {
                await db.prepare(
                  `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
                ).bind(user.id, user.id, 'stock_movement_create', 'stock_movement', id, metaStr, now).run().catch(() => {});
              } catch {
                // Ignore audit log error
              }
            }
          }
        }
      }
    }

    let movement: any = null;
    if (!usingCanonical) {
      movement = await db.prepare('SELECT * FROM stock_movements WHERE id = ?').bind(id).first();
    } else {
      movement = await db.prepare('SELECT *, item_id as ingredient_id FROM inventory_transactions WHERE id = ?').bind(id).first();
    }
    return c.json({ success: true, data: movement }, 201);
  });
}

export const registerMovementRoutes = registerMovementHandlers;

