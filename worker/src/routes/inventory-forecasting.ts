/**
 * Predictive Inventory Forecasting Router
 * Calculates depletion run-rate (v_run), Days-of-Supply (DOS), and stock-out alerts.
 */

import { Hono } from 'hono';
import type { Env } from '../types/env';
import { requireAuth } from '../middleware/auth';
import { createLogger } from '../middleware/logger';
import { getTenantId, isHQSuperAdmin } from '../middleware/tenant';
import { matchesTenantRow } from '../lib/db';
import type { InventoryForecastItem } from '../types/api';

const logger = createLogger({ route: 'inventory-forecasting' });

export const inventoryForecastingRouter = new Hono<{ Bindings: Env }>();

const FORECASTING_READ_ROLES = [
  'owner',
  'admin',
  'manager',
  'supervisor',
  'warehouse',
  'staff',
  'barista',
  'chef',
  'bep',
  'kitchen',
  'cashier',
  'waiter',
] as const;

const FORECASTING_SNAPSHOT_ROLES = new Set(['owner', 'admin', 'manager', 'supervisor', 'warehouse']);

inventoryForecastingRouter.use('/*', requireAuth([...FORECASTING_READ_ROLES]));
inventoryForecastingRouter.use('/*', async (c, next) => {
  const headerCandidates = [
    c.req.header('X-Tenant-ID'),
    c.req.header('x-tenant-id'),
    c.req.header('X-Store-ID'),
    c.req.header('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const queryCandidates = [
    c.req.query('tenant_id'),
    c.req.query('tenantId'),
    c.req.query('store_id'),
    c.req.query('storeId'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const allCandidates = [...headerCandidates, ...queryCandidates];
  if (new Set(allCandidates).size > 1) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const user = c.get('user' as never) as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (user && !isHQSuperAdmin(c)) {
    const boundTenant = (user.tenantId || user.tenant_id || '').trim() || 'default';
    const headerTenant = headerCandidates[0] || '';
    const queryTenant = queryCandidates[0] || '';
    const ctxTenant = (c.get('tenantId' as never) as string | undefined)?.trim() || '';
    const resolvedTenant = getTenantId(c).trim() || 'default';
    if (
      boundTenant === '*' ||
      boundTenant.toLowerCase() === 'hq' ||
      (headerTenant && (headerTenant === '*' || headerTenant.toLowerCase() === 'hq' || headerTenant !== boundTenant)) ||
      (queryTenant && (queryTenant === '*' || queryTenant.toLowerCase() === 'hq' || queryTenant !== boundTenant)) ||
      (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== boundTenant)) ||
      resolvedTenant !== boundTenant
    ) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
  }
  return next();
});

interface InventoryRow {
  id: string;
  sku: string;
  name: string;
  current_stock: number;
  min_stock?: number;
  max_stock?: number;
  unit?: string;
  tenant_id?: string | null;
}

function toSqliteUtcTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

async function queryTenantDepletions(
  db: import('@cloudflare/workers-types').D1Database,
  startDate: string,
  tenantId: string,
  allowedItemIds?: Set<string>
): Promise<{ item_id: string; total_depleted: number }[]> {
  const normalizedStart = startDate.includes('T')
    ? startDate.slice(0, 19).replace('T', ' ')
    : startDate;
  const filterRows = (rows: { item_id: string; total_depleted: number; tenant_id?: string | null }[]) =>
    (rows || []).filter((r) => {
      if (!matchesTenantRow(r as unknown as Record<string, unknown>, tenantId)) return false;
      const raw = r as unknown as { item_id?: string; inventory_item_id?: string; ingredient_id?: string };
      const id = raw.item_id || raw.inventory_item_id || raw.ingredient_id;
      if (allowedItemIds && allowedItemIds.size > 0) {
        if (!id || !allowedItemIds.has(id)) return false;
      }
      return true;
    });

  const queryStockMovementDepletions = async () => {
    const netSumExpr = `MAX(0, SUM(CASE
      WHEN sm.type IN ('release', 'restore', 'reversal', 'cancel_restore', 'return')
        OR (sm.type = 'adjustment' AND sm.quantity > 0 AND sm.reference_type = 'order')
      THEN -ABS(sm.quantity)
      ELSE ABS(sm.quantity)
    END))`;
    const typeFilterExpr = `(
      sm.type IN ('out', 'consumption', 'sale', 'usage', 'deduction', 'order_deduction', 'order_consumption', 'reserve', 'release', 'restore', 'reversal', 'cancel_restore', 'return')
      OR (sm.type = 'waste' AND COALESCE(sm.reference_type, '') != 'order')
      OR (sm.type = 'adjustment' AND (sm.quantity < 0 OR (sm.quantity > 0 AND sm.reference_type = 'order')))
    )`;
    try {
      const res = await db.prepare(`
        SELECT sm.ingredient_id as item_id,
               ${netSumExpr} as total_depleted,
               sm.tenant_id
        FROM stock_movements sm
        WHERE replace(substr(sm.created_at, 1, 19), 'T', ' ') >= ?
          AND ${typeFilterExpr}
          AND (? = '*' OR COALESCE(NULLIF(TRIM(sm.tenant_id), ''), 'default') = ?)
        GROUP BY sm.ingredient_id, sm.tenant_id
      `).bind(normalizedStart, tenantId, tenantId).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
      return filterRows(res.results || []);
    } catch {
      try {
        const res = await db.prepare(`
          SELECT sm.ingredient_id as item_id,
                 ${netSumExpr} as total_depleted,
                 sm.tenant_id
          FROM stock_movements sm
          WHERE replace(substr(sm.created_at, 1, 19), 'T', ' ') >= ?
            AND ${typeFilterExpr}
            AND (? = '*' OR COALESCE(NULLIF(TRIM(sm.tenant_id), ''), 'default') = ?)
          GROUP BY sm.ingredient_id, sm.tenant_id
        `).bind(normalizedStart, tenantId, tenantId).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
        return filterRows(res.results || []);
      } catch {
        try {
          const res = await db.prepare(`
            SELECT sm.ingredient_id as item_id,
                   ${netSumExpr} as total_depleted,
                   sm.tenant_id
            FROM stock_movements sm
            WHERE replace(substr(sm.created_at, 1, 19), 'T', ' ') >= ?
              AND ${typeFilterExpr}
            GROUP BY sm.ingredient_id, sm.tenant_id
          `).bind(normalizedStart).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
          return filterRows(res.results || []);
        } catch {
          if (tenantId !== 'default' && tenantId !== '*') {
            return [];
          }
          try {
            const res = await db.prepare(`
              SELECT sm.ingredient_id as item_id,
                     ${netSumExpr} as total_depleted
              FROM stock_movements sm
              WHERE replace(substr(sm.created_at, 1, 19), 'T', ' ') >= ?
                AND ${typeFilterExpr}
              GROUP BY sm.ingredient_id
            `).bind(normalizedStart).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
            return filterRows(res.results || []);
          } catch {
            return [];
          }
        }
      }
    }
  };

  const invTypeFilterWithRef = `(
    type IN ('out', 'reserve', 'usage', 'deduction', 'order_deduction', 'order_consumption', 'sale', 'consumption', 'release', 'restore', 'reversal', 'cancel_restore')
    OR (type = 'waste' AND COALESCE(reference_type, '') != 'order')
  )`;
  const invTypeFilterLegacy = `type IN ('out', 'reserve', 'waste', 'usage', 'deduction', 'order_deduction', 'order_consumption', 'sale', 'consumption', 'release', 'restore', 'reversal', 'cancel_restore')`;
  const unmatchedTxExpr = (itemExpr: string) =>
    `NOT (
      inventory_transactions.reference_type IS NOT NULL
      AND inventory_transactions.reference_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM "stock_movements" sm
        WHERE sm.ingredient_id = ${itemExpr}
          AND sm.reference_type = inventory_transactions.reference_type
          AND sm.reference_id = inventory_transactions.reference_id
          AND COALESCE(NULLIF(TRIM(sm.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(inventory_transactions.tenant_id), ''), 'default')
      )
    )`;
  const runInvTxQuery = async (sqlWithRef: string, sqlLegacy: string, binds: unknown[]) => {
    try {
      const res = await db.prepare(sqlWithRef).bind(...binds).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
      return filterRows(res.results || []);
    } catch (err) {
      if (!/reference_type/i.test(String(err))) throw err;
      const res = await db.prepare(sqlLegacy).bind(...binds).all<{ item_id: string; total_depleted: number; tenant_id?: string | null }>();
      return filterRows(res.results || []);
    }
  };

  const smDepletions = await queryStockMovementDepletions();

  let txDepletions: { item_id: string; total_depleted: number; tenant_id?: string | null }[] = [];
  try {
    txDepletions = await runInvTxQuery(
      `SELECT item_id,
              MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted,
              tenant_id
       FROM inventory_transactions
       WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
         AND ${invTypeFilterWithRef}
         AND (? = '*' OR COALESCE(NULLIF(TRIM(inventory_transactions.tenant_id), ''), 'default') = ?)
         AND ${unmatchedTxExpr('inventory_transactions.item_id')}
       GROUP BY item_id, tenant_id`,
      `SELECT item_id,
              MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted,
              tenant_id
       FROM inventory_transactions
       WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
         AND ${invTypeFilterLegacy}
         AND (? = '*' OR COALESCE(NULLIF(TRIM(inventory_transactions.tenant_id), ''), 'default') = ?)
         AND ${unmatchedTxExpr('inventory_transactions.item_id')}
       GROUP BY item_id, tenant_id`,
      [normalizedStart, tenantId, tenantId]
    );
  } catch {
    try {
      txDepletions = await runInvTxQuery(
        `SELECT inventory_item_id as item_id,
                MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted,
                tenant_id
         FROM inventory_transactions
         WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
           AND ${invTypeFilterWithRef}
           AND (? = '*' OR COALESCE(NULLIF(TRIM(inventory_transactions.tenant_id), ''), 'default') = ?)
           AND ${unmatchedTxExpr('inventory_transactions.item_id')}
         GROUP BY inventory_item_id, tenant_id`,
        `SELECT inventory_item_id as item_id,
                MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted,
                tenant_id
         FROM inventory_transactions
         WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
           AND ${invTypeFilterLegacy}
           AND (? = '*' OR COALESCE(NULLIF(TRIM(inventory_transactions.tenant_id), ''), 'default') = ?)
           AND ${unmatchedTxExpr('inventory_transactions.item_id')}
         GROUP BY inventory_item_id, tenant_id`,
        [normalizedStart, tenantId, tenantId]
      );
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        try {
          txDepletions = await runInvTxQuery(
            `SELECT item_id,
                    MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted
             FROM inventory_transactions
             WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
               AND ${invTypeFilterWithRef}
             GROUP BY item_id`,
            `SELECT item_id,
                    MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted
             FROM inventory_transactions
             WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
               AND ${invTypeFilterLegacy}
             GROUP BY item_id`,
            [normalizedStart]
          );
        } catch {
          try {
            txDepletions = await runInvTxQuery(
              `SELECT COALESCE(inventory_item_id, item_id) as item_id,
                      MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted
               FROM inventory_transactions
               WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
                 AND ${invTypeFilterWithRef}
               GROUP BY COALESCE(inventory_item_id, item_id)`,
              `SELECT COALESCE(inventory_item_id, item_id) as item_id,
                      MAX(0, SUM(CASE WHEN type IN ('release', 'restore', 'reversal', 'cancel_restore') THEN -ABS(quantity) ELSE ABS(quantity) END)) as total_depleted
               FROM inventory_transactions
               WHERE replace(substr(created_at, 1, 19), 'T', ' ') >= ?
                 AND ${invTypeFilterLegacy}
               GROUP BY COALESCE(inventory_item_id, item_id)`,
              [normalizedStart]
            );
          } catch {
            txDepletions = [];
          }
        }
      }
    }
  }

  return [...smDepletions, ...txDepletions];
}

async function queryTenantInventoryItems(
  db: import('@cloudflare/workers-types').D1Database,
  tenantId: string,
  includeUnit = true
): Promise<InventoryRow[]> {
  const unitCol = includeUnit ? ', unit' : '';
  let items: InventoryRow[] = [];
  let hasTenantCol = true;
  let needsIngredientsFallback = false;

  try {
    const res = await db.prepare(`
      SELECT id, sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
      FROM (
        SELECT id, sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
        FROM inventory_items
        WHERE (?1 = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) AND active = 1
        UNION ALL
        SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
        FROM ingredients
        WHERE (?1 = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) AND is_active = 1
          AND NOT EXISTS (
            SELECT 1 FROM inventory_items ii
            WHERE (ii.id = ingredients.id OR (ii.sku IS NOT NULL AND ingredients.sku IS NOT NULL AND ii.sku = ingredients.sku))
              AND (?1 = '*' OR COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default') = ?2) AND ii.active = 1
          )
      )
      ORDER BY sku ASC
    `).bind(tenantId, tenantId).all<InventoryRow>();
    items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
  } catch {
    needsIngredientsFallback = true;
    try {
      const res = await db.prepare(`
        SELECT id, sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
        FROM inventory_items
        WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) AND active = 1
        ORDER BY sku ASC
      `).bind(tenantId, tenantId).all<InventoryRow>();
      items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such column:\s*tenant_id/i.test(msg)) {
        hasTenantCol = false;
      } else if (/no such column:\s*max_stock/i.test(msg)) {
        try {
          const res = await db.prepare(`
            SELECT id, sku, name, current_stock, min_stock${unitCol}, tenant_id
            FROM inventory_items
            WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) AND active = 1
            ORDER BY sku ASC
          `).bind(tenantId, tenantId).all<InventoryRow>();
          items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
        } catch {
          hasTenantCol = false;
        }
      } else {
        try {
          const res = await db.prepare(`
            SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
            FROM inventory_items
            WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) AND COALESCE(active, is_active, 1) = 1
            ORDER BY COALESCE(sku, id) ASC
          `).bind(tenantId, tenantId).all<InventoryRow>();
          items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
        } catch {
          try {
            const res = await db.prepare(`
              SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock${unitCol}, tenant_id
              FROM inventory_items
              WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) AND COALESCE(active, is_active, 1) = 1
              ORDER BY COALESCE(sku, id) ASC
            `).bind(tenantId, tenantId).all<InventoryRow>();
            items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
          } catch {
            hasTenantCol = false;
          }
        }
      }
    }
  }
  if (!hasTenantCol && (tenantId === 'default' || tenantId === '*')) {
    try {
      const res = await db.prepare(`
        SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock, max_stock${unitCol}
        FROM inventory_items
        WHERE COALESCE(active, is_active, 1) = 1
        ORDER BY COALESCE(sku, id) ASC
      `).all<InventoryRow>();
      items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
    } catch {
      try {
        const res = await db.prepare(`
          SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock${unitCol}
          FROM inventory_items
          WHERE COALESCE(active, is_active, 1) = 1
          ORDER BY COALESCE(sku, id) ASC
        `).all<InventoryRow>();
        items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
      } catch {
        items = [];
      }
    }
  }
  if (items.length === 0 && needsIngredientsFallback) {
    let hasIngTenantCol = true;
    try {
      const res = await db.prepare(`
        SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock, max_stock${unitCol}, tenant_id
        FROM ingredients
        WHERE is_active = 1
          AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
        ORDER BY id ASC
      `).bind(tenantId, tenantId).all<InventoryRow>();
      items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
    } catch (ingErr) {
      const ingMsg = ingErr instanceof Error ? ingErr.message : String(ingErr);
      if (/no such column:\s*tenant_id|no column named\s*tenant_id/i.test(ingMsg)) {
        hasIngTenantCol = false;
      } else {
        try {
          const res = await db.prepare(`
            SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock${unitCol}, tenant_id
            FROM ingredients
            WHERE is_active = 1
              AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
            ORDER BY id ASC
          `).bind(tenantId, tenantId).all<InventoryRow>();
          items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
        } catch (fallbackIngErr) {
          const fbMsg = fallbackIngErr instanceof Error ? fallbackIngErr.message : String(fallbackIngErr);
          if (/no such column:\s*tenant_id|no column named\s*tenant_id/i.test(fbMsg)) {
            hasIngTenantCol = false;
          } else {
            items = [];
          }
        }
      }
    }
    if (!hasIngTenantCol) {
      if (tenantId !== 'default' && tenantId !== '*') {
        items = [];
      } else {
        try {
          const res = await db.prepare(`
            SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock, max_stock${unitCol}
            FROM ingredients
            WHERE is_active = 1
            ORDER BY id ASC
          `).all<InventoryRow>();
          items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
        } catch {
          try {
            const res = await db.prepare(`
              SELECT id, COALESCE(sku, id) AS sku, name, current_stock, min_stock${unitCol}
              FROM ingredients
              WHERE is_active = 1
              ORDER BY id ASC
            `).all<InventoryRow>();
            items = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
          } catch {
            items = [];
          }
        }
      }
    }
  }
  return items;
}

function resolveMaxStock(item: { max_stock?: number | null; min_stock?: number | null }): number {
  return Number(item.max_stock) > 0
    ? Number(item.max_stock)
    : (Number(item.min_stock) > 0 ? Number(item.min_stock) * 3 : 50);
}

function buildDepletionMap(depletions: { item_id: string; total_depleted: number }[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const d of depletions || []) {
    const raw = d as unknown as { inventory_item_id?: string; ingredient_id?: string };
    const itemId = d.item_id || raw.inventory_item_id || raw.ingredient_id;
    if (itemId) {
      map.set(itemId, (map.get(itemId) || 0) + Number(d.total_depleted || 0));
    }
  }
  return map;
}

// GET /api/inventory/forecasting/run-rate
inventoryForecastingRouter.get('/run-rate', async (c) => {
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' && isHQSuperAdmin(c) ? '*' : rawTenantId;
  const rawDays = parseInt(c.req.query('days') || '7', 10);
  const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(30, rawDays)) : 7;
  const rawLeadTime = parseInt(c.req.query('lead_time_days') || '2', 10);
  const leadTimeDays = Number.isFinite(rawLeadTime) ? Math.max(1, Math.min(14, rawLeadTime)) : 2;
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;

  const items = await queryTenantInventoryItems(db, tenantId, true);

  if (!items || items.length === 0) {
    return c.json({ success: true, data: [] });
  }

  const startDate = toSqliteUtcTimestamp(new Date(Date.now() - days * 86400000));
  const allowedItemIds = new Set(items.map((it) => it.id));

  // Query transaction depletion per item (with tenant scoping + fallback across schema variants)
  const depletions = await queryTenantDepletions(db, startDate, tenantId, allowedItemIds);
  const depletionMap = buildDepletionMap(depletions);

  const forecastData: InventoryForecastItem[] = items.map((item) => {
    const totalDepleted = depletionMap.get(item.id) || 0;
    const dailyRunRate = Math.round((totalDepleted / days) * 100) / 100;
    const currentStock = Number(item.current_stock || 0);
    const maxStock = resolveMaxStock(item);

    let daysOfSupply = 999.0;
    let riskLevel: 'CRITICAL' | 'WARNING' | 'HEALTHY' = 'HEALTHY';

    if (dailyRunRate > 0) {
      daysOfSupply = Math.round((currentStock / dailyRunRate) * 10) / 10;
      if (daysOfSupply <= 2.0) {
        riskLevel = 'CRITICAL';
      } else if (daysOfSupply <= 5.0) {
        riskLevel = 'WARNING';
      }
    } else if (currentStock <= (item.min_stock ?? 5)) {
      riskLevel = 'WARNING';
      daysOfSupply = 999.0;
    }

    const projectedDepletion = dailyRunRate * leadTimeDays;
    const suggestedReorder = Math.max(0, Math.round((maxStock - currentStock + projectedDepletion) * 10) / 10);

    return {
      id: item.id,
      sku: item.sku,
      name: item.name,
      item_id: item.id,
      item_sku: item.sku,
      item_name: item.name,
      current_stock: currentStock,
      daily_run_rate: dailyRunRate,
      days_of_supply: daysOfSupply,
      risk_level: riskLevel,
      suggested_reorder_qty: suggestedReorder,
      recommended_reorder_qty: suggestedReorder,
      unit: item.unit || 'phần',
      lead_time_days: leadTimeDays
    } as unknown as InventoryForecastItem;
  });

  return c.json({ success: true, data: forecastData, evaluated_days: days });
});

// POST /api/inventory/forecasting/snapshot
inventoryForecastingRouter.post('/snapshot', requireAuth([...FORECASTING_SNAPSHOT_ROLES]), async (c) => {
  const user = c.get('user' as never) as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  const normalizedRole = typeof user?.role === 'string' ? user.role.trim().toLowerCase() : '';
  if (!user || !normalizedRole || !FORECASTING_SNAPSHOT_ROLES.has(normalizedRole)) {
    return c.json({ success: false, error: 'Insufficient permissions' }, 403);
  }
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' && isHQSuperAdmin(c) ? '*' : rawTenantId;
  const rawUserTenant = user.tenantId ?? user.tenant_id;
  const userTenant = typeof rawUserTenant === 'string' && rawUserTenant.trim() ? rawUserTenant.trim() : undefined;
  const requestedCandidates = [
    c.req.query('tenant_id'),
    c.req.query('tenantId'),
    c.req.query('store_id'),
    c.req.query('storeId'),
    c.req.header('X-Tenant-ID'),
    c.req.header('x-tenant-id'),
    c.req.header('X-Store-ID'),
    c.req.header('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (new Set(requestedCandidates).size > 1) {
    return c.json({ success: false, error: 'Cross-tenant snapshot mutation denied' }, 403);
  }
  const requestedTenant = requestedCandidates[0] || '';
  const effectiveUserTenant = userTenant || 'default';
  if (
    !isHQSuperAdmin(c) &&
    (effectiveUserTenant === '*' ||
      effectiveUserTenant.toLowerCase() === 'hq' ||
      tenantId !== effectiveUserTenant ||
      (requestedTenant && (requestedTenant === '*' || requestedTenant.toLowerCase() === 'hq' || requestedTenant !== effectiveUserTenant)))
  ) {
    return c.json({ success: false, error: 'Cross-tenant snapshot mutation denied' }, 403);
  }
  const snapshotTenant = tenantId === '*' ? 'default' : tenantId;
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;
  const snapshotDate = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

  // Call run-rate logic internally with schema fallbacks
  const items = await queryTenantInventoryItems(db, tenantId, false);

  if (!items || items.length === 0) {
    return c.json({ success: true, message: 'No items to snapshot', count: 0 });
  }

  const sevenDaysAgo = toSqliteUtcTimestamp(new Date(Date.now() - 7 * 86400000));
  const allowedItemIds = new Set(items.map((it) => it.id));
  const depletions = await queryTenantDepletions(db, sevenDaysAgo, tenantId, allowedItemIds);
  const depMap = buildDepletionMap(depletions);

  const stmts: import('@cloudflare/workers-types').D1PreparedStatement[] = [];
  let critical = 0;
  let warning = 0;

  for (const it of items) {
    const rate = Math.round(((depMap.get(it.id) || 0) / 7) * 100) / 100;
    const stock = Number(it.current_stock || 0);
    const dos = rate > 0 ? Math.round((stock / rate) * 10) / 10 : 999.0;
    let risk = 'HEALTHY';
    if (dos <= 2.0 && rate > 0) { risk = 'CRITICAL'; critical++; }
    else if ((dos <= 5.0 && rate > 0) || stock <= (it.min_stock ?? 5)) { risk = 'WARNING'; warning++; }

    const max = resolveMaxStock(it);
    const reorder = Math.max(0, Math.round((max - stock + rate * 2) * 10) / 10);
    const itemTenant = (it.tenant_id && String(it.tenant_id).trim()) ? String(it.tenant_id).trim() : snapshotTenant;
    const id = `snap_${itemTenant}_${it.sku}_${snapshotDate}`;

    stmts.push(db.prepare(`
      INSERT INTO inventory_forecast_snapshots (
        id, tenant_id, item_sku, item_name, daily_run_rate, current_stock,
        days_of_supply, risk_level, suggested_reorder_qty, lead_time_days, snapshot_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 2, ?)
      ON CONFLICT(id) DO UPDATE SET
        daily_run_rate = excluded.daily_run_rate,
        current_stock = excluded.current_stock,
        days_of_supply = excluded.days_of_supply,
        risk_level = excluded.risk_level,
        suggested_reorder_qty = excluded.suggested_reorder_qty
      WHERE COALESCE(NULLIF(TRIM(inventory_forecast_snapshots.tenant_id), ''), 'default') = excluded.tenant_id
    `).bind(id, itemTenant, it.sku, it.name, rate, stock, dos, risk, reorder, snapshotDate));
  }

  try {
    for (let i = 0; i < stmts.length; i += 50) {
      await db.batch(stmts.slice(i, i + 50));
    }
  } catch (err) {
    logger.error('Failed to persist forecast snapshots', {
      error: err instanceof Error ? err.message : String(err),
    });
    return c.json({ success: false, error: 'Failed to persist inventory forecast snapshots' }, 500);
  }

  return c.json({
    success: true,
    message: `Snapshot created for ${items.length} items`,
    snapshot_date: snapshotDate,
    critical_alerts: critical,
    warning_alerts: warning
  });
});

// GET /api/inventory/forecasting/history
inventoryForecastingRouter.get('/history', async (c) => {
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' && isHQSuperAdmin(c) ? '*' : rawTenantId;
  const sku = c.req.query('item_sku');
  const rawLimit = parseInt(c.req.query('limit') || '30', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(60, Math.max(1, rawLimit)) : 30;
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;

  let query = "SELECT * FROM inventory_forecast_snapshots WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)";
  const params: unknown[] = [tenantId, tenantId];
  if (sku) {
    query += ' AND item_sku = ?';
    params.push(sku);
  }
  query += ' ORDER BY snapshot_date DESC LIMIT ?';
  params.push(limit);

  let results: Record<string, unknown>[] = [];
  try {
    const res = await db.prepare(query).bind(...params).all<Record<string, unknown>>();
    results = res.results || [];
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      let fallbackQuery = 'SELECT * FROM inventory_forecast_snapshots';
      const fallbackParams: unknown[] = [];
      if (sku) {
        fallbackQuery += ' WHERE item_sku = ?';
        fallbackParams.push(sku);
      }
      fallbackQuery += ' ORDER BY snapshot_date DESC LIMIT ?';
      fallbackParams.push(limit);
      try {
        const res = await db.prepare(fallbackQuery).bind(...fallbackParams).all<Record<string, unknown>>();
        results = res.results || [];
      } catch {
        results = [];
      }
    }
  }
  const filtered = (results || []).filter((r) => matchesTenantRow(r, tenantId));
  return c.json({ success: true, data: filtered });
});
