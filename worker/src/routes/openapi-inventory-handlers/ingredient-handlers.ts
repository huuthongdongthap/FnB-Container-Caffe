import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from '../../types/env';
import { InventoryRoutes } from '../../schemas/inventory';
import { getDatabase, matchesTenantRow } from '../../lib/db';
import {
  INVENTORY_MUTATION_ROLES,
  INVENTORY_READ_ROLES,
  resolveInventoryTenant,
  verifyInventoryAccess,
} from './inventory-auth';
import {
  escapeLikePattern,
  getTableColumns,
  isSchemaCompatError,
  isUniqueConstraintError,
  runAtomicBatch,
  type CanonicalD1Database,
  type CanonicalD1Statement,
} from '@aura/domain-inventory';

const INGREDIENT_READ_ROLES = [...INVENTORY_READ_ROLES];
const INGREDIENT_MUTATION_ROLES = [...INVENTORY_MUTATION_ROLES];

async function verifyIngredientAccess(
  c: any,
  allowedRoles: string[],
): Promise<{ user: { id: string; role: string; tenantId?: string }; errorResponse: null } | { user: null; errorResponse: Response }> {
  const res = await verifyInventoryAccess(c, allowedRoles);
  if (res.errorResponse) return { user: null, errorResponse: res.errorResponse };
  return { user: res.user, errorResponse: null };
}

function resolveOpenApiIngredientTenant(c: any): string {
  return resolveInventoryTenant(c);
}

export async function checkIngredientTenant(
  db: any,
  id: string,
  row: Record<string, unknown>,
  tenantId: string
): Promise<boolean> {
  const normTenant = (tenantId || '').trim() || 'default';
  if (normTenant === '*') return true;
  if (
    'tenant_id' in row &&
    row.tenant_id !== undefined &&
    row.tenant_id !== null &&
    String(row.tenant_id).trim() !== ''
  ) {
    return matchesTenantRow(row, normTenant);
  }
  const invRow = (await db
    .prepare('SELECT id, tenant_id FROM inventory_items WHERE id = ?')
    .bind(id)
    .first()
    .catch(() => null)) as Record<string, unknown> | null;
  if (
    invRow &&
    'tenant_id' in invRow &&
    invRow.tenant_id !== undefined &&
    invRow.tenant_id !== null &&
    String(invRow.tenant_id).trim() !== ''
  ) {
    return matchesTenantRow(invRow, normTenant);
  }
  if (id) {
    const auditRow = (await db
      .prepare(
        `SELECT user_id, actor_id, tenant_id, metadata, details FROM audit_logs
         WHERE (entity_id = ? OR resource_id = ?) AND action = 'ingredient_create'
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(id, id)
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    if (auditRow) {
      if (auditRow.tenant_id) {
        return (String(auditRow.tenant_id).trim() || 'default') === normTenant;
      }
      const rawMeta = String(auditRow.metadata || auditRow.details || '');
      if (rawMeta) {
        try {
          const parsed = JSON.parse(rawMeta);
          if (parsed && typeof parsed.tenant_id === 'string') {
            return (parsed.tenant_id.trim() || 'default') === normTenant;
          }
        } catch {
          // Ignore JSON parse error
        }
      }
    }
  }
  return normTenant === 'default';
}

async function writeIngredientAuditLog(
  db: any,
  userId: string,
  action: string,
  entityId: string,
  metadata: string,
  now: string,
  tenantId = 'default'
): Promise<void> {
  const normTenant = !tenantId || !tenantId.trim() || tenantId.trim() === '*' ? 'default' : tenantId.trim();
  try {
    await db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, entity_type, entity_id, tenant_id, details, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(userId, userId, userId, action, 'ingredient', entityId, 'ingredient', entityId, normTenant, metadata, metadata, now).run();
  } catch {
    try {
      await db.prepare(
        `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, tenant_id, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'ingredient', entityId, normTenant, metadata, now).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, tenant_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(userId, userId, action, 'ingredient', entityId, metadata, normTenant, now).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'ingredient', entityId, metadata, now).run();
        } catch {
          try {
            await db.prepare(
              `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(userId, userId, action, 'ingredient', entityId, metadata, now).run().catch(() => {});
          } catch {
            // Ignore audit log error
          }
        }
      }
    }
  }
}

export function registerIngredientHandlers(app: OpenAPIHono<{ Bindings: Env }>) {
  // GET /api/inventory/ingredients - List ingredients
  app.openapi(InventoryRoutes.ingredients.list as any, async (c: any) => {
    const auth = await verifyIngredientAccess(c, INGREDIENT_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const query = c.req.valid('query');

    const page = Number(query.page || 1);
    const limit = Number(query.limit || 20);
    const offset = (page - 1) * limit;

    let whereClause = '';
    const params: (string | number)[] = [];

    if (query.search) {
      const escapedSearch = `%${escapeLikePattern(String(query.search))}%`;
      whereClause += "WHERE (name LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\') ";
      params.push(escapedSearch, escapedSearch);
    }

    if (query.category) {
      whereClause += whereClause ? 'AND category = ? ' : 'WHERE category = ? ';
      params.push(query.category);
    }

    if (query.isActive !== undefined) {
      whereClause += whereClause ? 'AND is_active = ? ' : 'WHERE is_active = ? ';
      params.push(query.isActive ? 1 : 0);
    }

    if (query.lowStock === true) {
      whereClause += whereClause ? 'AND current_stock <= min_stock ' : 'WHERE current_stock <= min_stock ';
    } else if (query.lowStock === false) {
      whereClause += whereClause ? 'AND current_stock > min_stock ' : 'WHERE current_stock > min_stock ';
    }

    const tenantId = resolveOpenApiIngredientTenant(c);
    const fetchLimit = tenantId === '*' ? limit : Math.max(limit * 10, 500);
    const fetchOffset = tenantId === '*' ? offset : 0;
    const scopedWhere = `${whereClause ? whereClause : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`;

    let total = 0;
    let itemResults: any[] = [];
    let sqlTenantScoped = false;
    let usedInventoryItemsFallback = false;
    let invWhere = '';
    const invParams: (string | number)[] = [];
    let summary: {
      lowStockCount: number;
      outOfStockCount: number;
      totalItems?: number;
      totalValue?: number;
      totalCount?: number;
      totalValuationVnd?: number;
    } | undefined;

    try {
      if (tenantId !== '*') {
        try {
          const scopedCount = (await db.prepare(
            `SELECT
               COUNT(*) as total,
               SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock_count,
               SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock_count,
               COALESCE(SUM(MAX(0, COALESCE(current_stock, 0)) * COALESCE(cost_per_unit, 0)), 0) as total_valuation_vnd
             FROM ingredients ${scopedWhere}`
          ).bind(...params, tenantId).first()) as {
            total?: number;
            low_stock_count?: number;
            out_of_stock_count?: number;
            total_valuation_vnd?: number;
          } | null;
          total = Number(scopedCount?.total || 0);
          summary = {
            totalCount: total,
            lowStockCount: Number(scopedCount?.low_stock_count || 0),
            outOfStockCount: Number(scopedCount?.out_of_stock_count || 0),
            totalValuationVnd: Math.round(Number(scopedCount?.total_valuation_vnd || 0)),
          };

          const scopedItems = await db.prepare(
            `SELECT * FROM ingredients ${scopedWhere} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...params, tenantId, limit, offset).all();
          itemResults = scopedItems.results || [];
          sqlTenantScoped = true;
        } catch (scopedErr) {
          const scopedMsg = scopedErr instanceof Error ? scopedErr.message : String(scopedErr);
          if (/no such table:\s*ingredients/i.test(scopedMsg)) {
            throw scopedErr;
          }
          sqlTenantScoped = false;
        }
      }

      if (!sqlTenantScoped) {
        if (tenantId !== '*' && tenantId !== 'default') {
          itemResults = [];
          total = 0;
        } else {
          const countResult = (await db.prepare(
            `SELECT
               COUNT(*) as total,
               SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock_count,
               SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock_count,
               COALESCE(SUM(MAX(0, COALESCE(current_stock, 0)) * COALESCE(cost_per_unit, 0)), 0) as total_valuation_vnd
             FROM ingredients ${whereClause}`
          ).bind(...params).first()) as {
            total?: number;
            low_stock_count?: number;
            out_of_stock_count?: number;
            total_valuation_vnd?: number;
          } | null;
          total = Number(countResult?.total || 0);
          summary = {
            totalCount: total,
            lowStockCount: Number(countResult?.low_stock_count || 0),
            outOfStockCount: Number(countResult?.out_of_stock_count || 0),
            totalValuationVnd: Math.round(Number(countResult?.total_valuation_vnd || 0)),
          };

          const items = await db.prepare(
            `SELECT * FROM ingredients ${whereClause} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...params, fetchLimit, fetchOffset).all();
          itemResults = items.results || [];
        }
      }
    } catch {
      usedInventoryItemsFallback = true;
      // inventory_items column sets differ across deployments (sku/active/cost_per_unit vs
      // id/is_active/unit_cost). Resolve the available columns once so the fallback query works
      // against either shape instead of failing with "no such column".
      let invCols: Set<string> | null = null;
      try {
        const pragma = await db.prepare("PRAGMA table_info('inventory_items')").all();
        invCols = new Set((pragma.results || []).map((r: any) => String(r.name)));
      } catch {
        invCols = null;
      }
      const invCostExpr = invCols
        ? invCols.has('cost_per_unit')
          ? 'COALESCE(cost_per_unit, 0)'
          : invCols.has('unit_cost')
            ? 'COALESCE(unit_cost, 0)'
            : '0'
        : 'COALESCE(cost_per_unit, 0)';
      const invSkuExpr = invCols ? (invCols.has('sku') ? 'COALESCE(sku, id)' : 'id') : 'COALESCE(sku, id)';
      const invActiveExpr = invCols
        ? invCols.has('active')
          ? 'COALESCE(active, 1)'
          : invCols.has('is_active')
            ? 'COALESCE(is_active, 1)'
            : '1'
        : 'COALESCE(active, 1)';
      if (query.search) {
        const escapedSearch = `%${escapeLikePattern(String(query.search))}%`;
        invWhere += "WHERE (name LIKE ? ESCAPE '\\' OR id LIKE ? ESCAPE '\\') ";
        invParams.push(escapedSearch, escapedSearch);
      }
      if (query.category) {
        invWhere += invWhere ? 'AND category = ? ' : 'WHERE category = ? ';
        invParams.push(query.category);
      }
      if (query.isActive !== undefined) {
        invWhere += invWhere ? `AND ${invActiveExpr} = ? ` : `WHERE ${invActiveExpr} = ? `;
        invParams.push(query.isActive ? 1 : 0);
      }
      if (query.lowStock === true) {
        invWhere += invWhere ? 'AND current_stock <= min_stock ' : 'WHERE current_stock <= min_stock ';
      } else if (query.lowStock === false) {
        invWhere += invWhere ? 'AND current_stock > min_stock ' : 'WHERE current_stock > min_stock ';
      }
      if (tenantId !== '*') {
        try {
          const scopedInvWhere = `${invWhere ? invWhere : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`;
          const countResult = (await db.prepare(
            `SELECT
               COUNT(*) as total,
               SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock_count,
               SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock_count,
               COALESCE(SUM(MAX(0, COALESCE(current_stock, 0)) * ${invCostExpr}), 0) as total_valuation_vnd
             FROM inventory_items ${scopedInvWhere}`
          ).bind(...invParams, tenantId).first()) as {
            total?: number;
            low_stock_count?: number;
            out_of_stock_count?: number;
            total_valuation_vnd?: number;
          } | null;
          total = Number(countResult?.total || 0);
          summary = {
            totalCount: total,
            lowStockCount: Number(countResult?.low_stock_count || 0),
            outOfStockCount: Number(countResult?.out_of_stock_count || 0),
            totalValuationVnd: Math.round(Number(countResult?.total_valuation_vnd || 0)),
          };

          const items = await db.prepare(
            `SELECT *, ${invSkuExpr} as sku, ${invCostExpr} as cost_per_unit FROM inventory_items ${scopedInvWhere} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...invParams, tenantId, limit, offset).all();
          itemResults = items.results || [];
          sqlTenantScoped = true;
        } catch {
          sqlTenantScoped = false;
        }
      }
      if (!sqlTenantScoped) {
        if (tenantId !== '*' && tenantId !== 'default') {
          itemResults = [];
          total = 0;
        } else {
          const countResult = (await db.prepare(
            `SELECT
               COUNT(*) as total,
               SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock_count,
               SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock_count,
               COALESCE(SUM(MAX(0, COALESCE(current_stock, 0)) * ${invCostExpr}), 0) as total_valuation_vnd
             FROM inventory_items ${invWhere}`
          ).bind(...invParams).first()) as {
            total?: number;
            low_stock_count?: number;
            out_of_stock_count?: number;
            total_valuation_vnd?: number;
          } | null;
          total = Number(countResult?.total || 0);
          summary = {
            totalCount: total,
            lowStockCount: Number(countResult?.low_stock_count || 0),
            outOfStockCount: Number(countResult?.out_of_stock_count || 0),
            totalValuationVnd: Math.round(Number(countResult?.total_valuation_vnd || 0)),
          };

          const items = await db.prepare(
            `SELECT *, ${invSkuExpr} as sku, ${invCostExpr} as cost_per_unit FROM inventory_items ${invWhere} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...invParams, fetchLimit, fetchOffset).all();
          itemResults = items.results || [];
        }
      }
    }

    let tenantVerifiedRows: Array<Record<string, unknown>> | null = null;
    if (tenantId !== '*' && itemResults.length > 0) {
      const filtered: Array<Record<string, unknown>> = [];
      for (const item of itemResults) {
        if (await checkIngredientTenant(db, String(item.id), item, tenantId)) {
          filtered.push(item);
        }
      }
      tenantVerifiedRows = filtered;
      if (!sqlTenantScoped) {
        total = filtered.length;
        summary = {
          totalCount: filtered.length,
          lowStockCount: filtered.filter((it) => Number(it.current_stock || 0) > 0 && Number(it.current_stock || 0) <= Number(it.min_stock || 0)).length,
          outOfStockCount: filtered.filter((it) => Number(it.current_stock || 0) <= 0).length,
          totalValuationVnd: Math.round(
            filtered.reduce((acc, it) => acc + Math.max(0, Number(it.current_stock || 0)) * Number(it.cost_per_unit || 0), 0)
          ),
        };
        itemResults = filtered.slice(offset, offset + limit);
      } else {
        if (filtered.length !== itemResults.length) {
          total = Math.max(0, total - (itemResults.length - filtered.length));
        }
        itemResults = filtered;
      }
    }

    // Compute full-catalog KPI summary across all matching rows (not limited to current page)
    if (!sqlTenantScoped && tenantId !== '*') {
      if (tenantId !== 'default') {
        summary = { totalItems: 0, lowStockCount: 0, outOfStockCount: 0, totalValue: 0 };
      } else {
        const rowsForSummary = tenantVerifiedRows ?? [];
        let lowStockCount = 0;
        let outOfStockCount = 0;
        let totalValue = 0;
        for (const row of rowsForSummary) {
          const stock = Number(row.current_stock ?? 0);
          const minStock = Number(row.min_stock ?? 0);
          const unitCost = Number(row.cost_per_unit ?? 0);
          if (stock <= 0) {
            outOfStockCount += 1;
          } else if (stock <= minStock) {
            lowStockCount += 1;
          }
          totalValue += stock * unitCost;
        }
        summary = {
          totalItems: rowsForSummary.length,
          lowStockCount,
          outOfStockCount,
          totalValue,
        };
      }
    } else {
      const parseKpiRow = (
        kpiRow: { total_items?: number; out_of_stock?: number; low_stock?: number; total_value?: number } | null
      ) => {
        if (kpiRow && Number.isFinite(Number(kpiRow.total_items))) {
          return {
            totalItems: Number(kpiRow.total_items ?? total),
            lowStockCount: Number(kpiRow.low_stock ?? 0),
            outOfStockCount: Number(kpiRow.out_of_stock ?? 0),
            totalValue: Number(kpiRow.total_value ?? 0),
          };
        }
        return undefined;
      };

      if (!usedInventoryItemsFallback) {
        try {
          const kpiSql = sqlTenantScoped
            ? `SELECT COUNT(*) as total_items,
                      SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock,
                      SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock,
                      COALESCE(SUM(COALESCE(current_stock, 0) * COALESCE(cost_per_unit, 0)), 0) as total_value
               FROM ingredients ${scopedWhere}`
            : `SELECT COUNT(*) as total_items,
                      SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock,
                      SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock,
                      COALESCE(SUM(COALESCE(current_stock, 0) * COALESCE(cost_per_unit, 0)), 0) as total_value
               FROM ingredients ${whereClause}`;
          const kpiBind = sqlTenantScoped ? [...params, tenantId] : params;
          const kpiRow = (await db.prepare(kpiSql).bind(...kpiBind).first()) as {
            total_items?: number;
            out_of_stock?: number;
            low_stock?: number;
            total_value?: number;
          } | null;
          summary = parseKpiRow(kpiRow);
        } catch {
          usedInventoryItemsFallback = true;
        }
      }

      if (usedInventoryItemsFallback && !summary) {
        const scopedInvWhere = `${invWhere ? invWhere : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`;
        const invKpiWhere = sqlTenantScoped ? scopedInvWhere : invWhere;
        const invKpiBind = sqlTenantScoped ? [...invParams, tenantId] : invParams;
        for (const costExpr of ['COALESCE(cost_per_unit, unit_cost, 0)', 'COALESCE(unit_cost, 0)']) {
          try {
            const kpiSql = `SELECT COUNT(*) as total_items,
                      SUM(CASE WHEN COALESCE(current_stock, 0) <= 0 THEN 1 ELSE 0 END) as out_of_stock,
                      SUM(CASE WHEN COALESCE(current_stock, 0) > 0 AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0) THEN 1 ELSE 0 END) as low_stock,
                      COALESCE(SUM(COALESCE(current_stock, 0) * ${costExpr}), 0) as total_value
               FROM inventory_items ${invKpiWhere}`;
            const kpiRow = (await db.prepare(kpiSql).bind(...invKpiBind).first()) as {
              total_items?: number;
              out_of_stock?: number;
              low_stock?: number;
              total_value?: number;
            } | null;
            summary = parseKpiRow(kpiRow);
            if (summary) break;
          } catch {
            // Try next inventory_items cost column variant
          }
        }
      }
    }

    // Legacy summary field names (`totalItems`/`totalValue`) remain the canonical response shape.
    // Tenant-scoped callers also receive the multi-tenant aliases (`totalCount`/`totalValuationVnd`)
    // so tenant dashboards can read the canonical names without breaking single-tenant clients.
    const includeCanonicalAliases = tenantId !== '*' && tenantId !== 'default';
    const apiSummary = summary
      ? {
          totalItems: summary.totalItems ?? summary.totalCount ?? 0,
          lowStockCount: summary.lowStockCount,
          outOfStockCount: summary.outOfStockCount,
          totalValue: summary.totalValue ?? summary.totalValuationVnd ?? 0,
          ...(includeCanonicalAliases
            ? {
                totalCount: summary.totalCount ?? summary.totalItems ?? 0,
                totalValuationVnd: summary.totalValuationVnd ?? summary.totalValue ?? 0,
              }
            : {}),
        }
      : undefined;
    return c.json({
      success: true,
      data: itemResults,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      ...(apiSummary ? { summary: apiSummary } : {}),
    });
  });

  // GET /api/inventory/ingredients/{id} - Get ingredient by ID
  app.openapi(InventoryRoutes.ingredients.get as any, async (c: any) => {
    const auth = await verifyIngredientAccess(c, INGREDIENT_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    const { id } = c.req.valid('param');

    let ingredient: any = null;
    try {
      ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(id).first();
    } catch {
      ingredient = null;
    }
    if (!ingredient) {
      ingredient = await db.prepare('SELECT *, COALESCE(sku, id) as sku, COALESCE(cost_per_unit, unit_cost, 0) as cost_per_unit FROM inventory_items WHERE id = ?').bind(id).first().catch(() => null);
    }

    if (!ingredient || !(await checkIngredientTenant(db, id, ingredient, tenantId))) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }

    return c.json({ success: true, data: ingredient });
  });

  // POST /api/inventory/ingredients - Create ingredient
  app.openapi(InventoryRoutes.ingredients.create as any, async (c: any) => {
    const auth = await verifyIngredientAccess(c, INGREDIENT_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const rawTenantId = resolveOpenApiIngredientTenant(c);
    const validBody = c.req.valid('json');
    const body = {
      ...validBody,
      sku: typeof validBody.sku === 'string' ? validBody.sku.trim().toUpperCase() : validBody.sku,
    };
    const rawBody = (await c.req?.json?.().catch(() => null)) as Record<string, unknown> | null;
    const bodyTenant =
      typeof (body?.tenant_id ?? body?.tenantId ?? body?.store_id ?? body?.storeId ?? rawBody?.tenant_id ?? rawBody?.tenantId ?? rawBody?.store_id ?? rawBody?.storeId) === 'string'
        ? String(body?.tenant_id ?? body?.tenantId ?? body?.store_id ?? body?.storeId ?? rawBody?.tenant_id ?? rawBody?.tenantId ?? rawBody?.store_id ?? rawBody?.storeId).trim()
        : '';
    const resolvedBodyTenant = bodyTenant && bodyTenant !== '*' && bodyTenant.toLowerCase() !== 'hq' ? bodyTenant : '';
    const tenantId =
      rawTenantId === '*' || rawTenantId.toLowerCase() === 'hq'
        ? resolvedBodyTenant || 'default'
        : rawTenantId;
    const now = new Date().toISOString();

    // Check SKU uniqueness within tenant scope
    let existing: unknown = null;
    let usingCanonical = false;
    try {
      const skuRes = await db.prepare('SELECT * FROM ingredients WHERE sku = ?').bind(body.sku).all();
      const candidates = (skuRes?.results as Array<Record<string, unknown>> | undefined) || [];
      if (candidates.length > 0) {
        for (const cand of candidates) {
          if (await checkIngredientTenant(db, String(cand.id), cand, tenantId)) {
            existing = cand;
            break;
          }
        }
      } else {
        const firstCand = (await db.prepare('SELECT * FROM ingredients WHERE sku = ?').bind(body.sku).first()) as Record<string, unknown> | null;
        if (firstCand && (await checkIngredientTenant(db, String(firstCand.id), firstCand, tenantId))) {
          existing = firstCand;
        }
      }
    } catch {
      usingCanonical = true;
      const firstCand = (await db.prepare('SELECT * FROM inventory_items WHERE id = ? OR name = ?').bind(body.sku, body.name).first().catch(() => null)) as Record<string, unknown> | null;
      if (firstCand && (await checkIngredientTenant(db, String(firstCand.id), firstCand, tenantId))) {
        existing = firstCand;
      }
    }
    if (existing) {
      return c.json({ success: false, error: 'SKU already exists' }, 409);
    }

    const id = `ing_${crypto.randomUUID()}`;
    const isActiveInt = body.isActive !== false ? 1 : 0;
    const writeTenant = tenantId;
    const openingStock = Number(body.currentStock || 0);
    const openingCost = Number(body.costPerUnit ?? 0);

    if (!usingCanonical) {
      const canonicalDb = db as unknown as CanonicalD1Database;
      const [ingCols, invCols, smCols] = await Promise.all([
        getTableColumns(canonicalDb, 'ingredients'),
        getTableColumns(canonicalDb, 'inventory_items'),
        getTableColumns(canonicalDb, 'stock_movements'),
      ]);

      const hasLegacyDualBridge = Boolean(
        invCols?.has('tenant_id') && invCols?.has('unit_cost') && invCols?.has('is_active')
      );
      const hasTenantStorage = Boolean(ingCols?.has('tenant_id') || hasLegacyDualBridge);
      // Capture before control-flow narrows ingCols to `never` in later branches.
      const ingColsHasTenant = ingCols?.has('tenant_id') === true;
      if (ingCols && !hasTenantStorage && tenantId !== 'default') {
        return c.json({ success: false, error: 'Database schema missing tenant isolation for ingredients' }, 500);
      }

      const buildDynamicInsert = (
        table: string,
        cols: Set<string>,
        entries: Array<[string, unknown]>,
        orIgnore = false
      ): CanonicalD1Statement => {
        const filtered = entries.filter(([col]) => cols.has(col));
        const colList = filtered.map(([col]) => col).join(', ');
        const placeholders = filtered.map(() => '?').join(', ');
        const binds = filtered.map(([, val]) => val);
        const verb = orIgnore ? 'INSERT OR IGNORE INTO' : 'INSERT INTO';
        return db
          .prepare(`${verb} ${table} (${colList}) VALUES (${placeholders})`)
          .bind(...binds) as unknown as CanonicalD1Statement;
      };

      if (ingCols) {
        const batchStmts: CanonicalD1Statement[] = [];
        if (ingCols.has('tenant_id') || tenantId === 'default') {
          batchStmts.push(
            buildDynamicInsert('ingredients', ingCols, [
              ['id', id],
              ['name', body.name],
              ['sku', body.sku],
              ['category', body.category || 'raw'],
              ['unit', body.unit],
              ['cost_per_unit', openingCost],
              ['current_stock', openingStock],
              ['min_stock', body.minStock || 0],
              ['max_stock', body.maxStock || 0],
              ['is_active', isActiveInt],
              ['supplier_id', body.supplierId || null],
              ['tenant_id', writeTenant],
              ['created_at', now],
              ['updated_at', now],
            ])
          );
        }
        if (invCols && (invCols.has('tenant_id') || tenantId === 'default')) {
          batchStmts.push(
            buildDynamicInsert(
              'inventory_items',
              invCols,
              [
                ['id', id],
                ['sku', body.sku],
                ['tenant_id', writeTenant],
                ['name', body.name],
                ['category', body.category || 'raw_materials'],
                ['unit', body.unit],
                ['current_stock', openingStock],
                ['min_stock', body.minStock || 0],
                ['max_stock', body.maxStock || 0],
                ['cost_per_unit', openingCost],
                ['unit_cost', openingCost],
                ['active', isActiveInt],
                ['is_active', isActiveInt],
                ['created_at', now],
                ['updated_at', now],
              ],
              true
            )
          );
        }
        if (openingStock > 0 && smCols && (smCols.has('tenant_id') || tenantId === 'default')) {
          const openMovId = `mov_${crypto.randomUUID()}`;
          batchStmts.push(
            buildDynamicInsert('stock_movements', smCols, [
              ['id', openMovId],
              ['ingredient_id', id],
              ['type', 'in'],
              ['quantity', openingStock],
              ['reference_type', 'opening_balance'],
              ['notes', 'Opening stock balance'],
              ['created_by', user.id],
              ['created_at', now],
              ['tenant_id', writeTenant],
              ['unit_cost', openingCost],
            ])
          );
        }
        try {
          await runAtomicBatch(canonicalDb, batchStmts);
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            return c.json({ success: false, error: 'SKU already exists' }, 409);
          }
          throw err;
        }
      } else {
        const buildCreateStmts = (opts: {
          withTenantCol: boolean;
          withMirror: boolean;
          withMirrorIsActive: boolean;
          withOpeningMovement: boolean;
        }): CanonicalD1Statement[] => {
          const stmts: CanonicalD1Statement[] = [];
          if (opts.withTenantCol) {
            stmts.push(
              db.prepare(
                `INSERT INTO ingredients (id, name, sku, category, unit, cost_per_unit, current_stock, min_stock, max_stock, is_active, tenant_id, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).bind(
                id,
                body.name,
                body.sku,
                body.category || 'raw',
                body.unit,
                openingCost,
                openingStock,
                body.minStock || 0,
                body.maxStock || 0,
                isActiveInt,
                writeTenant,
                now,
                now
              ) as unknown as CanonicalD1Statement
            );
          } else {
            stmts.push(
              db.prepare(
                `INSERT INTO ingredients (id, name, sku, category, unit, cost_per_unit, current_stock, min_stock, max_stock, is_active, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).bind(
                id,
                body.name,
                body.sku,
                body.category || 'raw',
                body.unit,
                openingCost,
                openingStock,
                body.minStock || 0,
                body.maxStock || 0,
                isActiveInt,
                now,
                now
              ) as unknown as CanonicalD1Statement
            );
          }

          if (opts.withMirror) {
            if (opts.withMirrorIsActive) {
              stmts.push(
                db.prepare(
                  `INSERT OR IGNORE INTO inventory_items (
                    id, sku, tenant_id, name, category, unit, current_stock, min_stock, max_stock,
                    cost_per_unit, active, is_active, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).bind(
                  id,
                  body.sku,
                  writeTenant,
                  body.name,
                  body.category || 'raw_materials',
                  body.unit,
                  openingStock,
                  body.minStock || 0,
                  body.maxStock || 0,
                  openingCost,
                  isActiveInt,
                  isActiveInt,
                  now,
                  now
                ) as unknown as CanonicalD1Statement
              );
            } else {
              stmts.push(
                db.prepare(
                  `INSERT OR IGNORE INTO inventory_items (
                    id, sku, tenant_id, name, category, unit, current_stock, min_stock, max_stock,
                    cost_per_unit, active, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).bind(
                  id,
                  body.sku,
                  writeTenant,
                  body.name,
                  body.category || 'raw_materials',
                  body.unit,
                  openingStock,
                  body.minStock || 0,
                  body.maxStock || 0,
                  openingCost,
                  isActiveInt,
                  now,
                  now
                ) as unknown as CanonicalD1Statement
              );
            }
          }

          if (opts.withOpeningMovement && openingStock > 0) {
            const openMovId = `mov_${crypto.randomUUID()}`;
            if (opts.withTenantCol) {
              stmts.push(
                db.prepare(
                  `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_type, notes, created_by, created_at, tenant_id, unit_cost)
                   VALUES (?, ?, 'in', ?, 'opening_balance', ?, ?, ?, ?, ?)`
                ).bind(openMovId, id, openingStock, 'Opening stock balance', user.id, now, writeTenant, openingCost) as unknown as CanonicalD1Statement
              );
            } else {
              stmts.push(
                db.prepare(
                  `INSERT INTO stock_movements (id, ingredient_id, type, quantity, reference_type, notes, created_by, created_at)
                   VALUES (?, ?, 'in', ?, 'opening_balance', ?, ?, ?)`
                ).bind(openMovId, id, openingStock, 'Opening stock balance', user.id, now) as unknown as CanonicalD1Statement
              );
            }
          }

          return stmts;
        };

        const createAttempts: Array<{
          withTenantCol: boolean;
          withMirror: boolean;
          withMirrorIsActive: boolean;
          withOpeningMovement: boolean;
        }> = [
          { withTenantCol: true, withMirror: true, withMirrorIsActive: false, withOpeningMovement: true },
          { withTenantCol: true, withMirror: true, withMirrorIsActive: true, withOpeningMovement: false },
          { withTenantCol: true, withMirror: true, withMirrorIsActive: false, withOpeningMovement: false },
          { withTenantCol: true, withMirror: false, withMirrorIsActive: false, withOpeningMovement: false },
        ];
        if (tenantId === 'default') {
          createAttempts.push(
            { withTenantCol: false, withMirror: true, withMirrorIsActive: false, withOpeningMovement: false },
            { withTenantCol: false, withMirror: false, withMirrorIsActive: false, withOpeningMovement: false }
          );
        }

        let created = false;
        let lastErr: unknown = null;
        for (const attempt of createAttempts) {
          try {
            await runAtomicBatch(canonicalDb, buildCreateStmts(attempt));
            created = true;
            break;
          } catch (err) {
            lastErr = err;
            if (isUniqueConstraintError(err)) {
              return c.json({ success: false, error: 'SKU already exists' }, 409);
            }
            if (!isSchemaCompatError(err)) {
              throw err;
            }
          }
        }
        if (!created) {
          if (tenantId !== 'default') {
            await runAtomicBatch(canonicalDb, [
              db.prepare(
                `INSERT INTO inventory_items (
                  id, sku, tenant_id, name, category, unit, current_stock, min_stock, max_stock,
                  cost_per_unit, active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).bind(
                id,
                body.sku,
                writeTenant,
                body.name,
                body.category || 'raw_materials',
                body.unit,
                openingStock,
                body.minStock || 0,
                body.maxStock || 0,
                openingCost,
                isActiveInt,
                now,
                now
              ) as unknown as CanonicalD1Statement,
              ...(ingColsHasTenant
                ? [
                    db.prepare(
                      `INSERT INTO ingredients (id, name, sku, category, unit, cost_per_unit, current_stock, min_stock, max_stock, is_active, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                    ).bind(
                      id,
                      body.name,
                      body.sku,
                      body.category || 'raw',
                      body.unit,
                      openingCost,
                      openingStock,
                      body.minStock || 0,
                      body.maxStock || 0,
                      isActiveInt,
                      now,
                      now
                    ) as unknown as CanonicalD1Statement,
                  ]
                : []),
            ]);
          } else {
            throw lastErr;
          }
        }
      }
    } else {
      try {
        await db.prepare(
          `INSERT INTO inventory_items (id, sku, tenant_id, name, unit, category, current_stock, min_stock, max_stock, cost_per_unit, active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          body.sku,
          tenantId,
          body.name,
          body.unit,
          body.category || 'general',
          openingStock,
          body.minStock || 0,
          body.maxStock || 0,
          openingCost,
          isActiveInt,
          now,
          now
        ).run();
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return c.json({ success: false, error: 'SKU already exists' }, 409);
        }
        if (!isSchemaCompatError(err)) throw err;
        try {
          await db.prepare(
            `INSERT INTO inventory_items (id, tenant_id, name, unit, category, current_stock, min_stock, max_stock, unit_cost, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            id,
            tenantId,
            body.name,
            body.unit,
            body.category || 'general',
            openingStock,
            body.minStock || 0,
            body.maxStock || 0,
            openingCost,
            isActiveInt,
            now,
            now
          ).run();
        } catch (innerErr) {
          if (tenantId !== 'default') throw innerErr;
          await db.prepare(
            `INSERT INTO inventory_items (id, name, unit, category, current_stock, min_stock, max_stock, unit_cost, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            id,
            body.name,
            body.unit,
            body.category || 'general',
            openingStock,
            body.minStock || 0,
            body.maxStock || 0,
            openingCost,
            isActiveInt,
            now,
            now
          ).run();
        }
      }
    }

    await writeIngredientAuditLog(
      db,
      user.id,
      'ingredient_create',
      id,
      JSON.stringify({ ...body, tenant_id: tenantId }),
      now,
      tenantId
    );

    let ingredient: any = null;
    if (!usingCanonical) {
      ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(id).first();
    }
    if (!ingredient) {
      // Non-default tenants with a tenant-less legacy `ingredients` table only get an
      // `inventory_items` row, so the response must read the mirror when the legacy lookup misses.
      ingredient = await db
        .prepare('SELECT *, COALESCE(sku, id) as sku, COALESCE(cost_per_unit, unit_cost, 0) as cost_per_unit FROM inventory_items WHERE id = ?')
        .bind(id)
        .first()
        .catch(() => null);
      if (!ingredient) {
        ingredient = await db.prepare('SELECT * FROM inventory_items WHERE id = ?').bind(id).first().catch(() => null);
      }
      if (ingredient) {
        ingredient = { ...ingredient, sku: body.sku };
      }
    }
    return c.json({ success: true, data: ingredient }, 201);
  });

  // PATCH /api/inventory/ingredients/{id} - Update ingredient
  app.openapi(InventoryRoutes.ingredients.update as any, async (c: any) => {
    const auth = await verifyIngredientAccess(c, INGREDIENT_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    const { id } = c.req.valid('param');
    const rawBody = (await c.req?.json?.().catch(() => null)) as Record<string, unknown> | null;
    const validPatchBody = c.req.valid('json');
    const body = {
      ...validPatchBody,
      ...(typeof validPatchBody.sku === 'string' ? { sku: validPatchBody.sku.trim().toUpperCase() } : {}),
    };
    const now = new Date().toISOString();

    let existing: any = null;
    let usingCanonical = false;
    try {
      existing = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(id).first();
    } catch {
      usingCanonical = true;
    }
    if (!existing) {
      existing = await db.prepare('SELECT *, COALESCE(sku, id) as sku, COALESCE(cost_per_unit, 0) as cost_per_unit FROM inventory_items WHERE id = ?').bind(id).first().catch(() => null);
      if (existing) {
        usingCanonical = true;
      }
    }
    const hasIngredientTenant = Boolean(existing && typeof existing === 'object' && 'tenant_id' in existing);
    if (!hasIngredientTenant && tenantId !== 'default') {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }
    const hasVerifiedTenantOwnership = existing
      ? await checkIngredientTenant(db, id, existing, tenantId)
      : false;
    if (!existing || !hasVerifiedTenantOwnership) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }

    // CAS precondition: reject stale snapshot before any mutation
    if (
      body.expectedCurrentStock !== undefined &&
      Number(body.expectedCurrentStock) !== Number(existing.current_stock)
    ) {
      return c.json(
        { success: false, error: 'Concurrent modification detected (current_stock)', code: 'CAS_CONFLICT' },
        409
      );
    }
    if (
      body.expectedCostPerUnit !== undefined &&
      Number(body.expectedCostPerUnit) !== Number(existing.cost_per_unit)
    ) {
      return c.json(
        { success: false, error: 'Concurrent modification detected (cost_per_unit)', code: 'CAS_CONFLICT' },
        409
      );
    }
    if (
      body.expectedUpdatedAt !== undefined &&
      String(body.expectedUpdatedAt) !== String(existing.updated_at)
    ) {
      return c.json(
        { success: false, error: 'Concurrent modification detected (updated_at)', code: 'CAS_CONFLICT' },
        409
      );
    }

    // Reject direct stock balance overrides after tenant authorization check
    if (
      body.currentStock !== undefined ||
      body.current_stock !== undefined ||
      (rawBody && ('currentStock' in rawBody || 'current_stock' in rawBody))
    ) {
      return c.json(
        {
          success: false,
          error: 'Direct stock mutation is forbidden; use POST /api/inventory/movements',
          code: 'DIRECT_STOCK_MUTATION_FORBIDDEN',
        },
        400
      );
    }

    const isLegacyUnscopedRow =
      existing.tenant_id === undefined || existing.tenant_id === null;
    const rawExistingTenant = existing?.tenant_id && String(existing.tenant_id).trim() && String(existing.tenant_id).trim() !== '*'
      ? String(existing.tenant_id).trim()
      : undefined;
    const effectiveRowTenant = rawExistingTenant || (tenantId === '*' ? 'default' : tenantId);

    // Check SKU uniqueness within tenant scope if changing
    if (body.sku && body.sku !== existing.sku && !usingCanonical) {
      let skuExists: Record<string, unknown> | null = null;
      const skuRes = await db.prepare('SELECT * FROM ingredients WHERE sku = ? AND id != ?').bind(body.sku, id).all().catch(() => ({ results: [] }));
      const candidates = (skuRes?.results as Array<Record<string, unknown>> | undefined) || [];
      if (candidates.length > 0) {
        for (const cand of candidates) {
          if (await checkIngredientTenant(db, String(cand.id), cand, effectiveRowTenant)) {
            skuExists = cand;
            break;
          }
        }
      } else {
        const firstCand = (await db.prepare('SELECT * FROM ingredients WHERE sku = ? AND id != ?').bind(body.sku, id).first().catch(() => null)) as Record<string, unknown> | null;
        if (firstCand && (await checkIngredientTenant(db, String(firstCand.id), firstCand, effectiveRowTenant))) {
          skuExists = firstCand;
        }
      }
      if (skuExists) {
        return c.json({ success: false, error: 'SKU already exists' }, 409);
      }
    }

    const updates: string[] = [];
    const params: (string | number | boolean)[] = [];
    const canonicalUpdates: string[] = [];
    const canonicalParams: (string | number | boolean)[] = [];

    if (body.name !== undefined) {
      updates.push('name = ?'); params.push(body.name);
      canonicalUpdates.push('name = ?'); canonicalParams.push(body.name);
    }
    if (body.sku !== undefined) {
      updates.push('sku = ?'); params.push(body.sku);
      canonicalUpdates.push('sku = ?'); canonicalParams.push(body.sku);
    }
    if (body.category !== undefined) {
      updates.push('category = ?'); params.push(body.category);
      canonicalUpdates.push('category = ?'); canonicalParams.push(body.category);
    }
    if (body.unit !== undefined) {
      updates.push('unit = ?'); params.push(body.unit);
      canonicalUpdates.push('unit = ?'); canonicalParams.push(body.unit);
    }
    if (body.costPerUnit !== undefined) {
      updates.push('cost_per_unit = ?'); params.push(body.costPerUnit);
      canonicalUpdates.push('cost_per_unit = ?'); canonicalParams.push(body.costPerUnit);
      const invCols = await getTableColumns(db as unknown as CanonicalD1Database, 'inventory_items');
      if (invCols && invCols.has('unit_cost')) {
        canonicalUpdates.push('unit_cost = ?'); canonicalParams.push(body.costPerUnit);
      }
    }
    if (body.minStock !== undefined) {
      updates.push('min_stock = ?'); params.push(body.minStock);
      canonicalUpdates.push('min_stock = ?'); canonicalParams.push(body.minStock);
    }
    if (body.maxStock !== undefined) {
      updates.push('max_stock = ?'); params.push(body.maxStock);
      canonicalUpdates.push('max_stock = ?'); canonicalParams.push(body.maxStock);
    }
    if (body.isActive !== undefined) {
      const isActiveInt = body.isActive ? 1 : 0;
      updates.push('is_active = ?'); params.push(isActiveInt);
      canonicalUpdates.push('active = ?'); canonicalParams.push(isActiveInt);
    }

    if (updates.length === 0) {
      return c.json({ success: true, data: existing });
    }

    updates.push('updated_at = ?');
    params.push(now, id);
    canonicalUpdates.push('updated_at = ?');
    canonicalParams.push(now, id);

    const casExpected =
      body.expectedCurrentStock !== undefined ||
      body.expectedCostPerUnit !== undefined ||
      body.expectedUpdatedAt !== undefined;
    const casWhere = casExpected ? ' AND current_stock = ? AND cost_per_unit = ? AND updated_at = ?' : '';
    const casBinds = casExpected
      ? [
          body.expectedCurrentStock !== undefined ? Number(body.expectedCurrentStock) : Number(existing.current_stock),
          body.expectedCostPerUnit !== undefined ? Number(body.expectedCostPerUnit) : Number(existing.cost_per_unit),
          body.expectedUpdatedAt !== undefined ? String(body.expectedUpdatedAt) : String(existing.updated_at),
        ]
      : [];
    const buildUpdateStmts = (opts: { scoped: boolean; withMirror: boolean; applyMirrorCas: boolean }): CanonicalD1Statement[] => {
      const stmts: CanonicalD1Statement[] = [];
      const tenantWhere = opts.scoped ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
      if (!usingCanonical) {
        const ingBinds = opts.scoped ? [...params, effectiveRowTenant, ...casBinds] : [...params, ...casBinds];
        stmts.push(
          db.prepare(`UPDATE ingredients SET ${updates.join(', ')} WHERE id = ?${tenantWhere}${casWhere}`).bind(...ingBinds) as unknown as CanonicalD1Statement
        );
      }
      if (opts.withMirror || usingCanonical) {
        // When usingCanonical, inventory_items IS the authoritative source (no
        // separate ingredients table), so CAS must guard it. Otherwise it's a true
        // mirror of ingredients — sync by identity/tenant after the authoritative
        // CAS guard succeeds so a concurrent mutation can't leave it stale.
        const mirrorCas = usingCanonical || opts.applyMirrorCas ? casWhere : '';
        const invBinds = opts.scoped ? [...canonicalParams, effectiveRowTenant] : [...canonicalParams];
        stmts.push(
          db.prepare(`UPDATE inventory_items SET ${canonicalUpdates.join(', ')} WHERE id = ?${tenantWhere}${mirrorCas}`).bind(...invBinds) as unknown as CanonicalD1Statement
        );
      }
      return stmts;
    };

    const updateAttempts: Array<{ scoped: boolean; withMirror: boolean }> = [
      { scoped: true, withMirror: true },
      { scoped: true, withMirror: false },
    ];
    if (isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
      updateAttempts.push({ scoped: false, withMirror: true }, { scoped: false, withMirror: false });
    }

    let updated = false;
    for (let i = 0; i < updateAttempts.length; i++) {
      const attempt = updateAttempts[i];
      try {
        const results = await runAtomicBatch(db as unknown as CanonicalD1Database, buildUpdateStmts({ ...attempt, applyMirrorCas: false }));
        const primaryChanges = results[0]?.meta?.changes;
        if (typeof primaryChanges === 'number' && primaryChanges === 0) {
          if (casExpected) {
            return c.json(
              { success: false, error: 'Concurrent modification detected', code: 'CAS_CONFLICT' },
              409
            );
          }
          if (attempt.scoped && isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
            continue;
          }
          return c.json({ success: false, error: 'Ingredient not found' }, 404);
        }
        updated = true;
        break;
      } catch (err) {
        if (isSchemaCompatError(err) && i < updateAttempts.length - 1) {
          continue;
        }
        if (attempt.scoped && isLegacyUnscopedRow && hasVerifiedTenantOwnership && i < updateAttempts.length - 1) {
          continue;
        }
        if (casExpected) {
          return c.json(
            { success: false, error: 'Concurrent modification detected', code: 'CAS_CONFLICT' },
            409
          );
        }
        return c.json({ success: false, error: 'Ingredient not found' }, 404);
      }
    }
    if (!updated) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }

    const writeTenant = effectiveRowTenant;
    await writeIngredientAuditLog(db, user.id, 'ingredient_update', id, JSON.stringify({ ...body, tenant_id: writeTenant }), now, writeTenant);

    let ingredient: any = null;
    if (!usingCanonical) {
      ingredient = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(id).first();
    }
    if (!ingredient) {
      ingredient = await db.prepare('SELECT *, COALESCE(sku, id) as sku, COALESCE(cost_per_unit, 0) as cost_per_unit FROM inventory_items WHERE id = ?').bind(id).first();
    }
    return c.json({ success: true, data: ingredient });
  });

  // DELETE /api/inventory/ingredients/{id} - Delete ingredient
  app.openapi(InventoryRoutes.ingredients.delete as any, async (c: any) => {
    const auth = await verifyIngredientAccess(c, INGREDIENT_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiIngredientTenant(c);
    const { id } = c.req.valid('param');
    const now = new Date().toISOString();

    let existing: any = null;
    let usingCanonical = false;
    try {
      existing = await db.prepare('SELECT * FROM ingredients WHERE id = ?').bind(id).first();
    } catch {
      usingCanonical = true;
    }
    if (!existing) {
      existing = await db.prepare('SELECT * FROM inventory_items WHERE id = ?').bind(id).first().catch(() => null);
      if (existing) {
        usingCanonical = true;
      }
    }
    const hasIngredientTenant = Boolean(existing && typeof existing === 'object' && 'tenant_id' in existing);
    if (!hasIngredientTenant && tenantId !== 'default') {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }
    const hasVerifiedTenantOwnership = existing
      ? await checkIngredientTenant(db, id, existing, tenantId)
      : false;
    if (!existing || !hasVerifiedTenantOwnership) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }
    const isLegacyUnscopedRow =
      existing.tenant_id === undefined || existing.tenant_id === null;
    const rawExistingTenant = existing?.tenant_id && String(existing.tenant_id).trim() && String(existing.tenant_id).trim() !== '*'
      ? String(existing.tenant_id).trim()
      : undefined;
    const effectiveRowTenant = rawExistingTenant || (tenantId === '*' ? 'default' : tenantId);

    // Check if ingredient is used in recipes or purchase orders within the target ingredient's tenant
    let usedInRecipe = null;
    try {
      usedInRecipe = await db.prepare(
        `SELECT 1 FROM recipe_items ri
         INNER JOIN recipes r ON r.id = ri.recipe_id
         WHERE ri.ingredient_id = ? AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?
         LIMIT 1`
      ).bind(id, effectiveRowTenant).first();
    } catch {
      usedInRecipe = null;
    }
    if (!usedInRecipe) {
      try {
        usedInRecipe = await db.prepare(
          "SELECT 1 FROM recipe_items WHERE ingredient_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
        ).bind(id, effectiveRowTenant).first();
      } catch {
        if (effectiveRowTenant === 'default') {
          usedInRecipe = await db.prepare('SELECT 1 FROM recipe_items WHERE ingredient_id = ? LIMIT 1').bind(id).first().catch(() => null);
        }
      }
    }
    if (!usedInRecipe) {
      try {
        usedInRecipe = await db.prepare(
          `SELECT 1 FROM recipe_ingredients ri
           INNER JOIN products p ON p.id = ri.product_id
           WHERE ri.ingredient_id = ? AND COALESCE(NULLIF(TRIM(p.tenant_id), ''), 'default') = ?
           LIMIT 1`
        ).bind(id, effectiveRowTenant).first();
      } catch {
        try {
          usedInRecipe = await db.prepare(
            "SELECT 1 FROM recipe_ingredients WHERE ingredient_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          ).bind(id, effectiveRowTenant).first();
        } catch {
          if (effectiveRowTenant === 'default') {
            usedInRecipe = await db.prepare('SELECT 1 FROM recipe_ingredients WHERE ingredient_id = ? LIMIT 1').bind(id).first().catch(() => null);
          }
        }
      }
    }
    if (!usedInRecipe) {
      try {
        usedInRecipe = await db.prepare(
          "SELECT 1 FROM recipes WHERE (item_id = ? OR ingredient_id = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
        ).bind(id, id, effectiveRowTenant).first();
      } catch {
        if (effectiveRowTenant === 'default') {
          usedInRecipe = await db.prepare('SELECT 1 FROM recipes WHERE item_id = ? LIMIT 1').bind(id).first().catch(() => null);
        }
      }
    }
    if (usedInRecipe) {
      return c.json({ success: false, error: 'Cannot delete ingredient used in recipes' }, 409);
    }

    let usedInPO = null;
    try {
      usedInPO = await db.prepare(
        `SELECT 1 FROM purchase_order_items poi
         INNER JOIN purchase_orders po ON po.id = poi.purchase_order_id
         WHERE poi.ingredient_id = ? AND COALESCE(NULLIF(TRIM(po.tenant_id), ''), 'default') = ?
         LIMIT 1`
      ).bind(id, effectiveRowTenant).first();
    } catch {
      usedInPO = null;
    }
    if (!usedInPO) {
      try {
        usedInPO = await db.prepare(
          "SELECT 1 FROM purchase_order_items WHERE ingredient_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
        ).bind(id, effectiveRowTenant).first();
      } catch {
        if (effectiveRowTenant === 'default') {
          usedInPO = await db.prepare('SELECT 1 FROM purchase_order_items WHERE ingredient_id = ? LIMIT 1').bind(id).first().catch(() => null);
        }
      }
    }
    if (usedInPO) {
      return c.json({ success: false, error: 'Cannot delete ingredient used in purchase orders' }, 409);
    }

    // Soft-deactivate atomically across ingredients + inventory_items to preserve ledger and recipe history
    const buildDeactivateStmts = (opts: { scoped: boolean; withMirror: boolean }): CanonicalD1Statement[] => {
      const stmts: CanonicalD1Statement[] = [];
      const tenantWhere = opts.scoped ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
      if (!usingCanonical) {
        const ingBinds = opts.scoped ? [now, id, effectiveRowTenant] : [now, id];
        stmts.push(
          db.prepare(`UPDATE ingredients SET is_active = 0, updated_at = ? WHERE id = ?${tenantWhere}`).bind(...ingBinds) as unknown as CanonicalD1Statement
        );
      }
      if (opts.withMirror || usingCanonical) {
        const invBinds = opts.scoped ? [now, id, effectiveRowTenant] : [now, id];
        stmts.push(
          db.prepare(`UPDATE inventory_items SET active = 0, updated_at = ? WHERE id = ?${tenantWhere}`).bind(...invBinds) as unknown as CanonicalD1Statement
        );
      }
      return stmts;
    };

    const deleteAttempts: Array<{ scoped: boolean; withMirror: boolean }> = [
      { scoped: true, withMirror: true },
      { scoped: true, withMirror: false },
    ];
    if (isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
      deleteAttempts.push({ scoped: false, withMirror: true }, { scoped: false, withMirror: false });
    }

    let deactivated = false;
    for (let i = 0; i < deleteAttempts.length; i++) {
      const attempt = deleteAttempts[i];
      try {
        const results = await runAtomicBatch(db as unknown as CanonicalD1Database, buildDeactivateStmts(attempt));
        const primaryChanges = results[0]?.meta?.changes;
        if (typeof primaryChanges === 'number' && primaryChanges === 0) {
          if (attempt.scoped && isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
            continue;
          }
          return c.json({ success: false, error: 'Ingredient not found' }, 404);
        }
        deactivated = true;
        break;
      } catch (err) {
        if (isSchemaCompatError(err) && i < deleteAttempts.length - 1) {
          continue;
        }
        if (attempt.scoped && isLegacyUnscopedRow && hasVerifiedTenantOwnership && i < deleteAttempts.length - 1) {
          continue;
        }
        return c.json({ success: false, error: 'Ingredient not found' }, 404);
      }
    }
    if (!deactivated) {
      return c.json({ success: false, error: 'Ingredient not found' }, 404);
    }

    const writeTenant = effectiveRowTenant;
    await writeIngredientAuditLog(db, user.id, 'ingredient_delete', id, JSON.stringify({ tenant_id: writeTenant, soft_deactivated: true }), now, writeTenant);

    return c.json({ success: true, data: { id, deleted: true, is_active: 0 } });
  });
}
