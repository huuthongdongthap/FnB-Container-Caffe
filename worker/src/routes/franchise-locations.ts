/**
 * Franchise Locations & Multi-Container Management Router
 */

import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../types/env';
import { requireAuth } from '../middleware/auth';
import { getTenantId, isHQSuperAdmin } from '../middleware/tenant';
import { matchesTenantRow } from '../lib/db';
import { createLogger } from '../middleware/logger';
import { validateDateRangeWindow } from './reports-handlers/analytics-handlers';
import type { FranchiseLocation } from '../types/api';

const log = createLogger({ route: 'franchise-locations' });

export const franchiseRouter = new Hono<{ Bindings: Env }>();

const createLocationSchema = z.object({
  code: z.string().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().min(2).max(100),
  tenant_id: z.string().min(1).max(50).optional(),
  address: z.string().max(255).optional(),
  city: z.string().max(100).optional().default('Sa Đéc'),
  phone: z.string().max(20).optional(),
  royalty_percentage: z.number().min(0).max(100).optional().default(5.0),
  status: z.enum(['active', 'inactive', 'suspended', 'closed']).optional().default('active'),
});

const updateLocationSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  address: z.string().max(255).nullable().optional(),
  city: z.string().max(100).optional(),
  phone: z.string().max(20).nullable().optional(),
  royalty_percentage: z.number().min(0).max(100).optional(),
  royalty_rate: z.number().min(0).max(100).optional(),
  status: z.enum(['active', 'inactive', 'suspended', 'closed']).optional(),
});

function extractFranchiseTenantCandidates(c: any): string[] {
  return [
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
}

function resolveFranchiseRequestedTenant(c: any): string {
  return extractFranchiseTenantCandidates(c)[0] || '';
}

function resolveFranchiseTargetTenant(c: any, user: any): string {
  const reqTenant = resolveFranchiseRequestedTenant(c);
  if (isHQSuperAdmin(user)) {
    const candidate = reqTenant || getTenantId(c).trim() || '*';
    return candidate.toLowerCase() === 'hq' ? '*' : candidate;
  }
  const boundTenant = String(user?.tenantId || user?.tenant_id || '').trim() || getTenantId(c).trim() || 'default';
  return boundTenant.toLowerCase() === 'hq' ? 'default' : boundTenant;
}

franchiseRouter.use('/*', requireAuth(['owner', 'admin', 'manager', 'supervisor']));
franchiseRouter.use('/*', async (c, next) => {
  const candidates = extractFranchiseTenantCandidates(c);
  if (new Set(candidates).size > 1) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const user = c.get('user' as never) as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (user && !isHQSuperAdmin(user)) {
    const boundTenant = (user.tenantId || user.tenant_id || '').trim() || 'default';
    const reqTenant = candidates[0] || '';
    const resolvedTenant = getTenantId(c).trim() || 'default';
    if (
      boundTenant === '*' ||
      boundTenant.toLowerCase() === 'hq' ||
      resolvedTenant === '*' ||
      resolvedTenant.toLowerCase() === 'hq' ||
      resolvedTenant !== boundTenant ||
      (reqTenant && (reqTenant === '*' || reqTenant.toLowerCase() === 'hq' || reqTenant !== boundTenant))
    ) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
  }
  return next();
});

// GET /api/franchise/locations
franchiseRouter.get('/locations', async (c) => {
  const user = c.get('user');
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;
  const targetTenant = resolveFranchiseTargetTenant(c, user);

  let sql = 'SELECT * FROM franchise_locations WHERE 1=1';
  const params: unknown[] = [];
  if (targetTenant !== '*') {
    sql += targetTenant === 'default'
      ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      : ' AND tenant_id = ?';
    params.push(targetTenant);
  }
  sql += ' ORDER BY code ASC';

  const { results } = await db.prepare(sql).bind(...params).all<FranchiseLocation>();
  const filtered = (results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, targetTenant));
  return c.json({ success: true, data: filtered });
});

// POST /api/franchise/locations (Owner/Admin only)
franchiseRouter.post('/locations', requireAuth(['owner', 'admin']), async (c) => {
  const user = c.get('user');
  if (!isHQSuperAdmin(user)) {
    return c.json({ success: false, error: 'Only HQ administrators can register franchise locations' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = createLocationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid data' }, 400);
  }

  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;
  const data = parsed.data;
  const normalizedTenantId = (data.tenant_id || '').trim();
  if (
    !normalizedTenantId ||
    normalizedTenantId === 'default' ||
    normalizedTenantId === '*' ||
    normalizedTenantId.toLowerCase() === 'hq' ||
    !/^[A-Za-z0-9_-]{2,50}$/.test(normalizedTenantId)
  ) {
    return c.json(
      { success: false, error: 'Explicit non-default store tenant_id is required when registering a franchise location' },
      400
    );
  }
  const normalizedCode = data.code.trim().toUpperCase();
  const existingByCode = await db
    .prepare('SELECT id FROM franchise_locations WHERE lower(code) = lower(?)')
    .bind(normalizedCode)
    .first()
    .catch(() => null);
  if (existingByCode) {
    return c.json({ success: false, error: 'Franchise location code already exists' }, 409);
  }
  const locId = `loc_${normalizedCode.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString(36)}`;

  try {
    await db.prepare(`
      INSERT INTO franchise_locations (
        id, tenant_id, code, name, address, city, phone, royalty_percentage, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      locId, normalizedTenantId, normalizedCode, data.name,
      data.address || null, data.city, data.phone || null,
      data.royalty_percentage, data.status
    ).run();

    const created = await db.prepare('SELECT * FROM franchise_locations WHERE id = ?').bind(locId).first<FranchiseLocation>();
    return c.json({ success: true, data: created }, 201);
  } catch (err) {
    const msg = String((err as Error)?.message ?? err);
    if (/unique constraint|duplicate/i.test(msg)) {
      return c.json({ success: false, error: 'Franchise location code already exists' }, 409);
    }
    log.error('Failed to register franchise location:', { message: msg });
    return c.json({ success: false, error: 'Failed to register franchise location' }, 500);
  }
});

// GET /api/franchise/locations/:id
franchiseRouter.get('/locations/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;

  const targetTenant = resolveFranchiseTargetTenant(c, user);

  let location = await db
    .prepare(
      "SELECT * FROM franchise_locations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
    )
    .bind(id, targetTenant, targetTenant)
    .first<FranchiseLocation>()
    .catch(() => null);
  if (!location) {
    const rawLocation = await db.prepare('SELECT * FROM franchise_locations WHERE id = ?').bind(id).first<FranchiseLocation>();
    if (!rawLocation) {
      return c.json({ success: false, error: 'Location not found' }, 404);
    }
    const rawRec = rawLocation as unknown as Record<string, unknown>;
    if (
      (targetTenant !== 'default' && targetTenant !== '*' && !('tenant_id' in rawRec)) ||
      !matchesTenantRow(rawRec, targetTenant)
    ) {
      return c.json({ success: false, error: 'Location not found' }, 404);
    }
    location = rawLocation;
  }

  if (!matchesTenantRow(location as unknown as Record<string, unknown>, targetTenant)) {
    return c.json({ success: false, error: 'Location not found' }, 404);
  }

  return c.json({ success: true, data: location });
});

// GET /api/franchise/locations/:id/metrics
franchiseRouter.get('/locations/:id/metrics', requireAuth(['owner', 'admin', 'manager', 'supervisor']), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;

  const startDate = c.req.query('start_date');
  const endDate = c.req.query('end_date');
  if (startDate !== undefined || endDate !== undefined) {
    const rangeErr =
      startDate !== undefined && endDate !== undefined
        ? validateDateRangeWindow(startDate, endDate)
        : validateDateRangeWindow((startDate ?? endDate) as string, (startDate ?? endDate) as string);
    if (rangeErr) {
      return c.json({ success: false, error: rangeErr }, 400);
    }
  }

  const targetTenant = resolveFranchiseTargetTenant(c, user);

  let location = await db
    .prepare(
      "SELECT * FROM franchise_locations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
    )
    .bind(id, targetTenant, targetTenant)
    .first<FranchiseLocation>()
    .catch(() => null);
  if (!location) {
    const rawLocation = await db.prepare('SELECT * FROM franchise_locations WHERE id = ?').bind(id).first<FranchiseLocation>();
    if (!rawLocation) {
      return c.json({ success: false, error: 'Location not found' }, 404);
    }
    const rawRec = rawLocation as unknown as Record<string, unknown>;
    if (
      (targetTenant !== 'default' && targetTenant !== '*' && !('tenant_id' in rawRec)) ||
      !matchesTenantRow(rawRec, targetTenant)
    ) {
      return c.json({ success: false, error: 'Location not found' }, 404);
    }
    location = rawLocation;
  }

  if (!matchesTenantRow(location as unknown as Record<string, unknown>, targetTenant)) {
    return c.json({ success: false, error: 'Location not found' }, 404);
  }

  const rawLocTenant = (typeof location.tenant_id === 'string' && location.tenant_id.trim()) || 'default';
  const locTenant = rawLocTenant === '*' || rawLocTenant.toLowerCase() === 'hq' ? 'default' : rawLocTenant;
  const isStartDateOnly = Boolean(startDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(startDate));
  const isEndDateOnly = Boolean(endDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(endDate));

  let dateClauseAlias = '';
  const dateParams: unknown[] = [];
  if (startDate) {
    dateClauseAlias += isStartDateOnly ? " AND DATE(datetime(o.created_at, '+7 hours')) >= ?" : ' AND datetime(o.created_at) >= datetime(?)';
    dateParams.push(startDate);
  }
  if (endDate) {
    dateClauseAlias += isEndDateOnly ? " AND DATE(datetime(o.created_at, '+7 hours')) <= ?" : ' AND datetime(o.created_at) <= datetime(?)';
    dateParams.push(endDate);
  }

  let hasOrderLocationId = false;
  try {
    const pragmaStmt = db.prepare('PRAGMA table_info(orders)');
    if (typeof pragmaStmt.all === 'function') {
      const colsRes = await pragmaStmt.all<{ name: string }>();
      hasOrderLocationId = (colsRes.results ?? []).some((col) => col.name === 'location_id');
    }
  } catch {
    hasOrderLocationId = false;
  }

  const locationCode = typeof location.code === 'string' ? location.code.trim() : '';
  let locationCount = 1;
  if (hasOrderLocationId) {
    try {
      const count = await db
        .prepare("SELECT COUNT(*) AS count FROM franchise_locations WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(locTenant)
        .first<{ count: number }>();
      locationCount = Number(count?.count ?? 1);
    } catch {
      // If the legacy schema lacks franchise_locations tenancy, do not attribute unassigned orders.
      locationCount = 2;
    }
  }
  const includeUnassignedOrders = locationCount <= 1;
  const locationClause = hasOrderLocationId
    ? includeUnassignedOrders
      ? "\n      AND (o.location_id IS NULL OR o.location_id = '' OR o.location_id = ?2 OR (?3 != '' AND o.location_id = ?3))"
      : "\n      AND (o.location_id = ?2 OR (?3 != '' AND o.location_id = ?3))"
    : '';
  const primaryQuery = `
    SELECT COUNT(*) as order_count,
           COALESCE(SUM(MAX(0, COALESCE(o.total, 0) - COALESCE(o.shipping_fee, 0) - COALESCE(o.service_fee, 0) - COALESCE(o.tip_amount, 0) - COALESCE(p.refund_amount, 0))), 0) as gross_sales
    FROM orders o
    LEFT JOIN (
      SELECT order_id, SUM(COALESCE(refund_amount, 0)) as refund_amount
      FROM payments
      WHERE (COALESCE(NULLIF(tenant_id, ''), 'default') = ?1 OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?1)
      GROUP BY order_id
    ) p ON p.order_id = o.id
    WHERE (COALESCE(NULLIF(o.tenant_id, ''), 'default') = ?1 OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?1)${locationClause}
      AND LOWER(TRIM(COALESCE(o.status, ''))) NOT IN ('cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'expired')
      AND LOWER(TRIM(COALESCE(o.payment_status, ''))) IN ('paid', 'partially_refunded')
      AND NOT (COALESCE(o.total, 0) = 0 AND (COALESCE(o.customer_name, '') = 'Khách QR - cho don mon' OR COALESCE(o.items, '') IN ('', '[]')))${dateClauseAlias}
  `;

  const queryParams = hasOrderLocationId
    ? [locTenant, location.id, locationCode, ...dateParams]
    : [locTenant, ...dateParams];

  let stats: { order_count: number; gross_sales: number } | null = null;
  try {
    stats = await db
      .prepare(primaryQuery)
      .bind(...queryParams)
      .first<{ order_count: number; gross_sales: number }>();
  } catch (err) {
    if (!/no such (column|table):/i.test(String(err))) {
      log.error('metrics query failed', { message: err instanceof Error ? err.message : String(err) });
      return c.json({ success: false, error: 'Failed to load location metrics' }, 500);
    }
    try {
      const dateClause = dateClauseAlias.replaceAll('o.created_at', 'created_at');
      stats = await db
        .prepare(
          `SELECT COUNT(*) as order_count, COALESCE(SUM(total), 0) as gross_sales
           FROM orders
           WHERE (COALESCE(NULLIF(tenant_id, ''), 'default') = ?1 OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?1)
             AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'expired')
             AND LOWER(TRIM(COALESCE(payment_status, ''))) IN ('paid', 'partially_refunded')${dateClause}`
        )
        .bind(locTenant, ...dateParams)
        .first<{ order_count: number; gross_sales: number }>();
    } catch {
      const dateClause = dateClauseAlias.replaceAll('o.created_at', 'created_at');
      stats = await db
        .prepare(
          `SELECT COUNT(*) as order_count, COALESCE(SUM(total), 0) as gross_sales
           FROM orders
           WHERE (COALESCE(NULLIF(tenant_id, ''), 'default') = ?1 OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?1)
             AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'expired')${dateClause}`
        )
        .bind(locTenant, ...dateParams)
        .first<{ order_count: number; gross_sales: number }>();
    }
  }
  const grossSales = Number(stats?.gross_sales || 0);
  const orderCount = Number(stats?.order_count || 0);
  const rawRoyalty = location.royalty_percentage;
  const royaltyPercentage =
    rawRoyalty !== null && rawRoyalty !== undefined && Number.isFinite(Number(rawRoyalty))
      ? Number(rawRoyalty)
      : 5.0;
  const royaltyAmount = Math.round((grossSales * royaltyPercentage) / 100);
  const netFranchiseePayout = grossSales - royaltyAmount;

  return c.json({
    success: true,
    data: {
      location_id: location.id,
      code: location.code,
      name: location.name,
      tenant_id: location.tenant_id,
      order_count: orderCount,
      gross_sales: grossSales,
      royalty_percentage: royaltyPercentage,
      royalty_amount: royaltyAmount,
      net_franchisee_payout: netFranchiseePayout
    }
  });
});

// PATCH /api/franchise/locations/:id (Owner/Admin only)
franchiseRouter.patch('/locations/:id', requireAuth(['owner', 'admin']), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;
  const targetTenant = resolveFranchiseTargetTenant(c, user);

  const body = await c.req.json().catch(() => ({}));
  const parsed = updateLocationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid data' }, 400);
  }
  const data = parsed.data;
  const royaltyVal = data.royalty_percentage ?? data.royalty_rate;

  if ((royaltyVal !== undefined || data.status !== undefined) && !isHQSuperAdmin(user)) {
    return c.json({ success: false, error: 'Only HQ administrators can update royalty rate or location status' }, 403);
  }

  const updates: string[] = [];
  const params: unknown[] = [];
  if (data.name !== undefined) {
    updates.push('name = ?');
    params.push(data.name.trim());
  }
  if (data.address !== undefined) {
    updates.push('address = ?');
    params.push(data.address);
  }
  if (data.city !== undefined) {
    updates.push('city = ?');
    params.push(data.city.trim());
  }
  if (data.phone !== undefined) {
    updates.push('phone = ?');
    params.push(data.phone);
  }
  if (royaltyVal !== undefined) {
    updates.push('royalty_percentage = ?');
    params.push(royaltyVal);
  }
  if (data.status !== undefined) {
    updates.push('status = ?');
    params.push(data.status);
  }

  if (updates.length === 0) {
    return c.json({ success: false, error: 'No fields to update' }, 400);
  }

  const existing = await db
    .prepare('SELECT * FROM franchise_locations WHERE id = ?')
    .bind(id)
    .first<FranchiseLocation>()
    .catch(() => null);
  if (!existing || !matchesTenantRow(existing as unknown as Record<string, unknown>, targetTenant)) {
    return c.json({ success: false, error: 'Location not found' }, 404);
  }

  // Add tenant predicate to UPDATE for defense-in-depth
  const tenantPredicate = targetTenant !== '*' ? ` AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?` : '';
  const updateBindings = targetTenant !== '*' ? [...params, id, targetTenant] : [...params, id];

  try {
    try {
      await db
        .prepare(`UPDATE franchise_locations SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?${tenantPredicate}`)
        .bind(...updateBindings)
        .run();
    } catch {
      await db
        .prepare(`UPDATE franchise_locations SET ${updates.join(', ')} WHERE id = ?${tenantPredicate}`)
        .bind(...updateBindings)
        .run();
    }
    const updated = await db
      .prepare('SELECT * FROM franchise_locations WHERE id = ?')
      .bind(id)
      .first<FranchiseLocation>();
    return c.json({ success: true, data: updated });
  } catch (err) {
    log.error('Failed to update franchise location:', { message: String((err as Error)?.message ?? err) });
    return c.json({ success: false, error: 'Failed to update franchise location' }, 500);
  }
});

// DELETE /api/franchise/locations/:id (Soft-delete/deactivate; HQ Super-Admin only)
franchiseRouter.delete('/locations/:id', requireAuth(['owner', 'admin']), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  if (!isHQSuperAdmin(user)) {
    return c.json({ success: false, error: 'Only HQ administrators can deactivate franchise locations' }, 403);
  }
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;
  const targetTenant = resolveFranchiseTargetTenant(c, user);

  const existing = await db
    .prepare('SELECT * FROM franchise_locations WHERE id = ?')
    .bind(id)
    .first<FranchiseLocation>()
    .catch(() => null);
  if (!existing || !matchesTenantRow(existing as unknown as Record<string, unknown>, targetTenant)) {
    return c.json({ success: false, error: 'Location not found' }, 404);
  }

  const tenantPredicate = targetTenant !== '*' ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
  const deleteBindings = targetTenant !== '*' ? [id, targetTenant] : [id];

  try {
    try {
      await db
        .prepare(`UPDATE franchise_locations SET status = 'closed', updated_at = CURRENT_TIMESTAMP WHERE id = ?${tenantPredicate}`)
        .bind(...deleteBindings)
        .run();
    } catch {
      await db
        .prepare(`UPDATE franchise_locations SET status = 'closed' WHERE id = ?${tenantPredicate}`)
        .bind(...deleteBindings)
        .run();
    }
    return c.json({ success: true, data: { id, status: 'closed' } });
  } catch (err) {
    log.error('Failed to deactivate franchise location:', { message: String((err as Error)?.message ?? err) });
    return c.json({ success: false, error: 'Failed to deactivate franchise location' }, 500);
  }
});

// GET /api/franchise/metrics — single aggregated query across all locations (eliminates N+1)
franchiseRouter.get('/metrics', requireAuth(['owner', 'admin', 'manager', 'supervisor']), async (c) => {
  const user = c.get('user');
  const db = (c.env.AURA_DB ?? (c.env as Record<string, unknown>).DB) as import('@cloudflare/workers-types').D1Database;

  const startDate = c.req.query('start_date');
  const endDate = c.req.query('end_date');
  if (startDate !== undefined || endDate !== undefined) {
    const rangeErr =
      startDate !== undefined && endDate !== undefined
        ? validateDateRangeWindow(startDate, endDate)
        : validateDateRangeWindow((startDate ?? endDate) as string, (startDate ?? endDate) as string);
    if (rangeErr) {
      return c.json({ success: false, error: rangeErr }, 400);
    }
  }

  const targetTenant = resolveFranchiseTargetTenant(c, user);

  let locSql = 'SELECT * FROM franchise_locations WHERE 1=1';
  const locParams: unknown[] = [];
  if (targetTenant !== '*') {
    locSql += targetTenant === 'default'
      ? " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      : ' AND tenant_id = ?';
    locParams.push(targetTenant);
  }
  locSql += ' ORDER BY code ASC';

  const { results: rawLocations } = await db.prepare(locSql).bind(...locParams).all<FranchiseLocation>();
  const locations = (rawLocations || []).filter((r) =>
    matchesTenantRow(r as unknown as Record<string, unknown>, targetTenant)
  );

  if (locations.length === 0) {
    return c.json({
      success: true,
      data: [],
      summary: {
        total_gross_sales: 0,
        total_royalty_amount: 0,
        total_net_franchisee_payout: 0,
        total_orders: 0,
        location_count: 0,
      },
    });
  }

  const isStartDateOnly = Boolean(startDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(startDate));
  const isEndDateOnly = Boolean(endDate && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(endDate));

  let dateClause = '';
  let dateClauseAlias = '';
  const dateParams: unknown[] = [];
  if (startDate) {
    dateClause += isStartDateOnly ? " AND DATE(datetime(created_at, '+7 hours')) >= ?" : ' AND datetime(created_at) >= datetime(?)';
    dateClauseAlias += isStartDateOnly ? " AND DATE(datetime(o.created_at, '+7 hours')) >= ?" : ' AND datetime(o.created_at) >= datetime(?)';
    dateParams.push(startDate);
  }
  if (endDate) {
    dateClause += isEndDateOnly ? " AND DATE(datetime(created_at, '+7 hours')) <= ?" : ' AND datetime(created_at) <= datetime(?)';
    dateClauseAlias += isEndDateOnly ? " AND DATE(datetime(o.created_at, '+7 hours')) <= ?" : ' AND datetime(o.created_at) <= datetime(?)';
    dateParams.push(endDate);
  }

  const tenantFilterAlias = targetTenant === '*' ? '' : " AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?";
  const tenantFilterPlain = targetTenant === '*' ? '' : " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
  const queryParams = targetTenant === '*' ? [...dateParams] : [targetTenant, ...dateParams];

  type AggRow = { tenant_key: string; location_key: string | null; order_count: number; gross_sales: number };

  const primaryAggQuery = `
    SELECT COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') as tenant_key,
           NULLIF(TRIM(o.location_id), '') as location_key,
           COUNT(*) as order_count,
           COALESCE(SUM(MAX(0, COALESCE(o.total, 0) - COALESCE(o.shipping_fee, 0) - COALESCE(o.service_fee, 0) - COALESCE(o.tip_amount, 0) - COALESCE(p.refund_amount, 0))), 0) as gross_sales
    FROM orders o
    LEFT JOIN (
      SELECT COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') as tenant_key,
             order_id,
             SUM(COALESCE(refund_amount, 0)) as refund_amount
      FROM payments
      GROUP BY tenant_key, order_id
    ) p ON p.order_id = o.id
       AND p.tenant_key = COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default')
    WHERE LOWER(TRIM(COALESCE(o.status, ''))) NOT IN ('cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'expired')
      AND LOWER(TRIM(COALESCE(o.payment_status, ''))) IN ('paid', 'partially_refunded')
      AND NOT (COALESCE(o.total, 0) = 0 AND (COALESCE(o.customer_name, '') = 'Khách QR - cho don mon' OR COALESCE(o.items, '') IN ('', '[]')))${tenantFilterAlias}${dateClauseAlias}
    GROUP BY tenant_key, location_key
  `;

  const fallbackAggQuery = `
    SELECT COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') as tenant_key,
           NULL as location_key,
           COUNT(*) as order_count,
           COALESCE(SUM(total), 0) as gross_sales
    FROM orders
    WHERE LOWER(TRIM(COALESCE(status, ''))) NOT IN ('cancelled', 'canceled', 'refunded', 'failed', 'rejected', 'expired')${tenantFilterPlain}${dateClause}
    GROUP BY tenant_key
  `;

  let aggRows: AggRow[] = [];
  try {
    const res = await db.prepare(primaryAggQuery).bind(...queryParams).all<AggRow>();
    aggRows = res.results || [];
  } catch {
    try {
      const res = await db.prepare(fallbackAggQuery).bind(...queryParams).all<AggRow>();
      aggRows = res.results || [];
    } catch {
      aggRows = [];
    }
  }

  const statsByLocation = new Map<string, { order_count: number; gross_sales: number }>();
  const unassignedStatsByTenant = new Map<string, { order_count: number; gross_sales: number }>();
  for (const row of aggRows) {
    const tenantKey = (row.tenant_key || 'default').trim();
    const locationKey = (row.location_key || '').trim();
    const stats = {
      order_count: Number(row.order_count || 0),
      gross_sales: Number(row.gross_sales || 0),
    };
    if (locationKey) {
      const prev = statsByLocation.get(`${tenantKey}:${locationKey}`);
      statsByLocation.set(`${tenantKey}:${locationKey}`, {
        order_count: (prev?.order_count || 0) + stats.order_count,
        gross_sales: (prev?.gross_sales || 0) + stats.gross_sales,
      });
    } else {
      const prev = unassignedStatsByTenant.get(tenantKey);
      unassignedStatsByTenant.set(tenantKey, {
        order_count: (prev?.order_count || 0) + stats.order_count,
        gross_sales: (prev?.gross_sales || 0) + stats.gross_sales,
      });
    }
  }

  let totalGross = 0;
  let totalRoyalty = 0;
  let totalNetPayout = 0;
  let totalOrders = 0;

  const data = locations.map((location) => {
    const rawLocTenant = (typeof location.tenant_id === 'string' && location.tenant_id.trim()) || 'default';
    const locTenant = rawLocTenant === '*' || rawLocTenant.toLowerCase() === 'hq' ? 'default' : rawLocTenant;
    const byIdStats = statsByLocation.get(`${locTenant}:${location.id}`);
    const byCodeStats =
      location.code && location.code !== location.id
        ? statsByLocation.get(`${locTenant}:${location.code}`)
        : undefined;
    const tenantLocationCount = locations.filter((candidate) => {
      const candidateRaw = (typeof candidate.tenant_id === 'string' && candidate.tenant_id.trim()) || 'default';
      const candidateTenant = candidateRaw === '*' || candidateRaw.toLowerCase() === 'hq' ? 'default' : candidateRaw;
      return candidateTenant === locTenant;
    }).length;
    const unassignedStats = tenantLocationCount === 1 ? unassignedStatsByTenant.get(locTenant) : undefined;
    const grossSales =
      (byIdStats?.gross_sales || 0) +
      (byCodeStats?.gross_sales || 0) +
      (unassignedStats?.gross_sales || 0);
    const orderCount =
      (byIdStats?.order_count || 0) +
      (byCodeStats?.order_count || 0) +
      (unassignedStats?.order_count || 0);
    const rawRoyalty = location.royalty_percentage;
    const royaltyPercentage =
      rawRoyalty !== null && rawRoyalty !== undefined && Number.isFinite(Number(rawRoyalty))
        ? Number(rawRoyalty)
        : 5.0;
    const royaltyAmount = Math.round((grossSales * royaltyPercentage) / 100);
    const netFranchiseePayout = grossSales - royaltyAmount;

    totalGross += grossSales;
    totalRoyalty += royaltyAmount;
    totalNetPayout += netFranchiseePayout;
    totalOrders += orderCount;

    return {
      location_id: location.id,
      code: location.code,
      name: location.name,
      tenant_id: location.tenant_id,
      order_count: orderCount,
      gross_sales: grossSales,
      royalty_percentage: royaltyPercentage,
      royalty_amount: royaltyAmount,
      net_franchisee_payout: netFranchiseePayout,
    };
  });

  return c.json({
    success: true,
    data,
    summary: {
      total_gross_sales: totalGross,
      total_royalty_amount: totalRoyalty,
      total_net_franchisee_payout: totalNetPayout,
      total_orders: totalOrders,
      location_count: data.length,
    },
  });
});
