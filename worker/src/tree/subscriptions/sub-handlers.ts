// Subscription lifecycle handlers extracted from routes/subscriptions.ts

import type { Context } from 'hono';
import type { Env } from '../../types/env';
import type { PlanRecord, SubscriptionRecord, InvoiceRecord, JwtPayload } from './types';
import {
  hasConflictingSubscriptionTenantOverride,
  requireAdmin,
} from './auth-helpers';
import { generateId, today, nowStr, addMonths } from './helpers';
import { updateMRRSnapshot } from './mrr-calculator';
import { verifyJWT } from '../../lib/jwt';
import { createSubscriptionSchema, cancelSubscriptionSchema, updateSubscriptionSchema } from '../../lib/validators';
import { getTenantId, matchesTenantRow } from '../../lib/db';

const SUBSCRIPTION_LIST_STAFF_ROLES = new Set(['owner', 'manager', 'supervisor', 'admin']);

export async function listSubscriptions(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  let tenantId = getTenantId(c).trim() || 'default';
  const authHeader = c.req.header('Authorization');
  const statusFilter = c.req.query('status');
  const zoneFilter = c.req.query('zone');

  let callerRole: string | undefined;
  let callerTenant = '';
  let vendorId: string | null = null;
  let vendorEmail: string | null = null;
  const ctxUser = (c as unknown as { get?: (k: string) => { id?: string; sub?: string; customerId?: string; email?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined }).get?.('user');
  if (ctxUser?.role) {
    callerRole = ctxUser.role;
    callerTenant = String(ctxUser.tenantId ?? ctxUser.tenant_id ?? '').trim();
    if (['vendor', 'customer'].includes(callerRole)) {
      vendorId = ctxUser.customerId || ctxUser.sub || ctxUser.id || null;
      vendorEmail = ctxUser.email || null;
    }
  }
  if (!callerRole && authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const revoked = typeof c.env.AUTH_KV?.get === 'function' ? await c.env.AUTH_KV.get(`revoked:${token}`) : null;
    if (revoked) {
      return c.json({ success: false, error: 'Token đã bị thu hồi' }, 401);
    }
    const payload = await verifyJWT(token, c.env.JWT_SECRET) as JwtPayload | null;
    if (payload?.role) {
      callerRole = payload.role;
      const rawPayload = payload as unknown as Record<string, unknown>;
      callerTenant = typeof rawPayload.tenantId === 'string'
        ? rawPayload.tenantId.trim()
        : typeof rawPayload.tenant_id === 'string'
          ? rawPayload.tenant_id.trim()
          : '';
      if (['vendor', 'customer'].includes(callerRole)) {
        vendorId = payload.customerId || payload.sub || payload.id || null;
        vendorEmail = typeof rawPayload.email === 'string'
          ? String(rawPayload.email)
          : null;
      }
      const roleLower = String(callerRole).trim().toLowerCase();
      const isHq = (roleLower === 'owner' || roleLower === 'admin') && (callerTenant.toLowerCase() === 'hq' || callerTenant === '*');
      if (isHq) {
        const reqOverride = (
          c.req.query?.('tenant_id') ||
          c.req.query?.('tenantId') ||
          c.req.query?.('store_id') ||
          c.req.query?.('storeId') ||
          c.req.header?.('x-tenant-id') ||
          c.req.header?.('X-Tenant-ID') ||
          c.req.header?.('x-store-id') ||
          c.req.header?.('X-Store-ID') ||
          ''
        ).trim();
        tenantId = reqOverride ? (reqOverride.toLowerCase() === 'hq' ? '*' : reqOverride) : '*';
      } else if (callerTenant) {
        tenantId = callerTenant;
      }
    }
  }

  if (callerRole === 'vendor' || callerRole === 'customer') {
    if (!vendorId && !vendorEmail) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
    const rawHeaderTenant = (
      c.req.header?.('x-tenant-id') ||
      c.req.header?.('X-Tenant-ID') ||
      c.req.header?.('x-store-id') ||
      c.req.header?.('X-Store-ID') ||
      ''
    ).trim();
    const headerTenant = /^Bearer\s+/i.test(rawHeaderTenant) ? '' : rawHeaderTenant;
    const explicitReqTenant = (
      c.req.query?.('tenant_id') ||
      c.req.query?.('tenantId') ||
      c.req.query?.('store_id') ||
      c.req.query?.('storeId') ||
      headerTenant ||
      ''
    ).trim();
    const boundVendorTenant = callerTenant || 'default';
    if (
      callerTenant === '*' ||
      callerTenant.toLowerCase() === 'hq' ||
      explicitReqTenant === '*' ||
      explicitReqTenant.toLowerCase() === 'hq' ||
      (explicitReqTenant && explicitReqTenant !== boundVendorTenant)
    ) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
  } else if (callerRole && !SUBSCRIPTION_LIST_STAFF_ROLES.has(callerRole)) {
    return c.json({ success: false, error: 'Forbidden: insufficient permissions' }, 403);
  } else if (callerRole) {
    const isHq = (callerRole === 'owner' || callerRole === 'admin') && (callerTenant.toLowerCase() === 'hq' || callerTenant === '*');
    const rawHeaderTenant = (
      c.req.header?.('x-tenant-id') ||
      c.req.header?.('X-Tenant-ID') ||
      c.req.header?.('x-store-id') ||
      c.req.header?.('X-Store-ID') ||
      ''
    ).trim();
    const headerTenant = /^Bearer\s+/i.test(rawHeaderTenant) ? '' : rawHeaderTenant;
    const explicitReqTenant = (
      c.req.query?.('tenant_id') ||
      c.req.query?.('tenantId') ||
      c.req.query?.('store_id') ||
      c.req.query?.('storeId') ||
      headerTenant ||
      ''
    ).trim();
    if (!isHq) {
      const boundTenant = callerTenant || 'default';
      if (
        callerTenant === '*' ||
        callerTenant.toLowerCase() === 'hq' ||
        explicitReqTenant === '*' ||
        explicitReqTenant.toLowerCase() === 'hq' ||
        (explicitReqTenant && explicitReqTenant !== boundTenant)
      ) {
        return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
      }
    }
  }

  let filterClause = '';
  const filterParams: unknown[] = [];

  if (vendorId) {
    filterClause += ' AND s.customer_id = ?'; filterParams.push(vendorId);
  } else if (vendorEmail) {
    filterClause += ' AND LOWER(s.customer_email) = LOWER(?)'; filterParams.push(vendorEmail);
  }
  if (statusFilter) {
    filterClause += ' AND s.status = ?'; filterParams.push(statusFilter);
  }
  if (zoneFilter) {
    filterClause += ' AND s.zone = ?'; filterParams.push(zoneFilter);
  }

  const scopedQuery =
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug, p.container_size, p.monthly_price_vnd as plan_price, p.features ' +
    "FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id AND (? = '*' OR COALESCE(NULLIF(TRIM(p.tenant_id), ''), 'default') = ?) " +
    'WHERE 1=1' +
    filterClause +
    " AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?) ORDER BY s.created_at DESC LIMIT 200";
  const subScopedFallbackQuery =
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug, p.container_size, p.monthly_price_vnd as plan_price, p.features ' +
    'FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id ' +
    'WHERE 1=1' +
    filterClause +
    " AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?) ORDER BY s.created_at DESC LIMIT 200";
  const legacyQuery =
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug, p.container_size, p.monthly_price_vnd as plan_price, p.features ' +
    'FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id WHERE 1=1' +
    filterClause +
    ' ORDER BY s.created_at DESC LIMIT 200';

  try {
    let rawRows: SubscriptionRecord[] = [];
    try {
      const scopedSubs = await db
        .prepare(scopedQuery)
        .bind(tenantId, tenantId, ...filterParams, tenantId, tenantId)
        .all<SubscriptionRecord>();
      rawRows = scopedSubs.results || [];
      if (rawRows.length === 0 && (tenantId === 'default' || tenantId === '*')) {
        const fallbackSubs = await db.prepare(legacyQuery).bind(...filterParams).all<SubscriptionRecord>();
        rawRows = fallbackSubs.results || [];
      }
    } catch {
      try {
        const subOnlySubs = await db
          .prepare(subScopedFallbackQuery)
          .bind(...filterParams, tenantId, tenantId)
          .all<SubscriptionRecord>();
        rawRows = subOnlySubs.results || [];
      } catch {
        if (tenantId === 'default' || tenantId === '*') {
          const fallbackSubs = await db.prepare(legacyQuery).bind(...filterParams).all<SubscriptionRecord>();
          rawRows = fallbackSubs.results || [];
        }
      }
    }

    const results = rawRows
      .filter(s => matchesTenantRow(s as unknown as Record<string, unknown>, tenantId))
      .slice(0, 200)
      .map(s => ({
        ...s,
        plan_features: s.features ? JSON.parse(s.features) : []
      }));

    return c.json({ success: true, data: results });
  } catch {
    return c.json({ success: true, data: [] });
  }
}

export async function getStatsHandler(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;

  try {
    let activeResult = await db.prepare(
      "SELECT COALESCE(SUM(amount_vnd), 0) as mrr, COUNT(*) as count, COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) = 'quarterly' THEN amount_vnd / 3.0 WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) IN ('annual', 'yearly') THEN amount_vnd / 12.0 ELSE amount_vnd END), 0) as normalized_mrr FROM subscriptions WHERE status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
    ).bind(tenantId, tenantId).first<{ mrr: number; count: number; normalized_mrr?: number }>().catch(() => null);
    if (!activeResult) {
      activeResult = await db.prepare(
        "SELECT COALESCE(SUM(amount_vnd), 0) as mrr, COUNT(*) as count FROM subscriptions WHERE status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
      ).bind(tenantId, tenantId).first<{ mrr: number; count: number; normalized_mrr?: number }>().catch(() => null);
    }

    const normalizedRevenueExpr = `
      CASE
        WHEN LOWER(COALESCE(billing_cycle, 'monthly')) = 'quarterly' THEN amount_vnd / 3.0
        WHEN LOWER(COALESCE(billing_cycle, 'monthly')) IN ('annual', 'yearly') THEN amount_vnd / 12.0
        ELSE amount_vnd
      END
    `;
    const byZone = await db.prepare(
      `SELECT zone, COUNT(*) as count, COALESCE(SUM(${normalizedRevenueExpr}), 0) as revenue FROM subscriptions WHERE status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) GROUP BY zone ORDER BY revenue DESC`
    ).bind(tenantId, tenantId).all<{ zone: string; count: number; revenue: number }>();

    let byPlan: { results?: Array<{ name: string; slug: string; count: number; revenue: number }> };
    try {
      byPlan = await db.prepare(
        `SELECT p.name, p.slug, COUNT(s.id) as count, COALESCE(SUM(
          CASE
            WHEN LOWER(COALESCE(s.billing_cycle, 'monthly')) = 'quarterly' THEN s.amount_vnd / 3.0
            WHEN LOWER(COALESCE(s.billing_cycle, 'monthly')) IN ('annual', 'yearly') THEN s.amount_vnd / 12.0
            ELSE s.amount_vnd
          END
        ), 0) as revenue
         FROM subscriptions s JOIN subscription_plans p ON s.plan_id = p.id
         WHERE s.status = 'active'
           AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?)
           AND (? = '*' OR COALESCE(NULLIF(TRIM(p.tenant_id), ''), 'default') = ?)
         GROUP BY p.id ORDER BY revenue DESC`
      ).bind(tenantId, tenantId, tenantId, tenantId).all<{ name: string; slug: string; count: number; revenue: number }>();
    } catch {
      byPlan = await db.prepare(
        `SELECT p.name, p.slug, COUNT(s.id) as count, COALESCE(SUM(
          CASE
            WHEN LOWER(COALESCE(s.billing_cycle, 'monthly')) = 'quarterly' THEN s.amount_vnd / 3.0
            WHEN LOWER(COALESCE(s.billing_cycle, 'monthly')) IN ('annual', 'yearly') THEN s.amount_vnd / 12.0
            ELSE s.amount_vnd
          END
        ), 0) as revenue
         FROM subscriptions s JOIN subscription_plans p ON s.plan_id = p.id
         WHERE s.status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(s.tenant_id), ''), 'default') = ?) GROUP BY p.id ORDER BY revenue DESC`
      ).bind(tenantId, tenantId).all<{ name: string; slug: string; count: number; revenue: number }>();
    }

    const ICT_OFFSET_MS = 7 * 3600_000;
    const nowIct = new Date(Date.now() + ICT_OFFSET_MS);
    const monthStartIso = new Date(
      Date.UTC(nowIct.getUTCFullYear(), nowIct.getUTCMonth(), 1) - ICT_OFFSET_MS
    ).toISOString();

    const newThisMonth = await db.prepare(
      'SELECT COUNT(*) as count FROM subscriptions WHERE status = \'active\' AND created_at >= ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(monthStartIso, tenantId, tenantId).first<{ count: number }>();

    const churned = await db.prepare(
      'SELECT COUNT(*) as count FROM subscriptions WHERE status = \'cancelled\' AND updated_at >= ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(monthStartIso, tenantId, tenantId).first<{ count: number }>();

    const avgResult = await db.prepare(
      'SELECT COALESCE(AVG(amount_vnd), 0) as avg FROM subscriptions WHERE status = \'active\' AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(tenantId, tenantId).first<{ avg: number }>();

    interface Bucket {
      under_1m: number; from_1m_to_3m: number; from_3m_to_5m: number; above_5m: number;
    }
    const normalizedMonthlyExpr = `CASE WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) = 'quarterly' THEN amount_vnd / 3.0 WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) IN ('annual', 'yearly') THEN amount_vnd / 12.0 ELSE amount_vnd END`;
    const bucketData = await db.prepare(`
      SELECT
        COUNT(CASE WHEN (${normalizedMonthlyExpr}) < 1000000 THEN 1 END) as under_1m,
        COUNT(CASE WHEN (${normalizedMonthlyExpr}) >= 1000000 AND (${normalizedMonthlyExpr}) < 3000000 THEN 1 END) as from_1m_to_3m,
        COUNT(CASE WHEN (${normalizedMonthlyExpr}) >= 3000000 AND (${normalizedMonthlyExpr}) < 5000000 THEN 1 END) as from_3m_to_5m,
        COUNT(CASE WHEN (${normalizedMonthlyExpr}) >= 5000000 THEN 1 END) as above_5m
      FROM subscriptions WHERE status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
    `).bind(tenantId, tenantId).first<Bucket>();

    const pending = await db.prepare(
      'SELECT COUNT(*) as count FROM subscriptions WHERE status IN (\'pending\', \'paused\') AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(tenantId, tenantId).first<{ count: number }>();

    const totalEver = await db.prepare(
      'SELECT COUNT(*) as count FROM subscriptions WHERE (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(tenantId, tenantId).first<{ count: number }>();

    const rawMrr =
      activeResult?.normalized_mrr !== undefined && activeResult?.normalized_mrr !== null
        ? Number(activeResult.normalized_mrr)
        : Number(activeResult?.mrr || 0);
    const mrr = Math.round(Number.isFinite(rawMrr) ? rawMrr : 0);
    const activeCount = activeResult?.count || 0;

    return c.json({
      success: true,
      data: {
        mrr_vnd: mrr,
        arr_vnd: mrr * 12,
        active_subscriptions: activeCount,
        total_contracts: totalEver?.count || 0,
        new_this_month: newThisMonth?.count || 0,
        churned_this_month: churned?.count || 0,
        churn_rate_pct: activeCount > 0 ? Math.round((churned?.count || 0) / Math.max(activeCount + (churned?.count || 0), 1) * 1000) / 10 : 0,
        avg_contract_value_vnd: Math.round(avgResult?.avg || 0),
        pending_count: pending?.count || 0,
        by_zone: byZone?.results || [],
        by_plan: byPlan?.results || [],
        mrr_buckets: {
          under_1m: bucketData?.under_1m || 0,
          from_1m_to_3m: bucketData?.from_1m_to_3m || 0,
          from_3m_to_5m: bucketData?.from_3m_to_5m || 0,
          above_5m: bucketData?.above_5m || 0
        }
      }
    });
  } catch {
    return c.json({
      success: true,
      data: {
        mrr_vnd: 0,
        arr_vnd: 0,
        active_subscriptions: 0,
        total_contracts: 0,
        new_this_month: 0,
        churned_this_month: 0,
        churn_rate_pct: 0,
        avg_contract_value_vnd: 0,
        pending_count: 0,
        by_zone: [],
        by_plan: [],
        mrr_buckets: { under_1m: 0, from_1m_to_3m: 0, from_3m_to_5m: 0, above_5m: 0 }
      }
    });
  }
}

export async function getMRRTrend(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;
  const parsedDays = parseInt(c.req.query('days') || '30', 10);
  const days = Number.isFinite(parsedDays) ? Math.min(Math.max(1, parsedDays), 365) : 30;

  if (tenantId === '*') {
    const groupedSnaps = await db.prepare(
      'SELECT snapshot_date, COALESCE(SUM(mrr_vnd), 0) as mrr_vnd, COALESCE(SUM(arr_vnd), 0) as arr_vnd, COALESCE(SUM(active_subscriptions), 0) as active_subscriptions FROM mrr_snapshots GROUP BY snapshot_date ORDER BY snapshot_date DESC LIMIT ?'
    ).bind(days).all<{ snapshot_date: string; mrr_vnd: number; arr_vnd?: number; active_subscriptions: number }>().catch(() => ({ results: [] }));
    if ((groupedSnaps.results || []).length > 0) {
      return c.json({
        success: true,
        data: { snapshots: (groupedSnaps.results || []).slice().reverse(), source: 'snapshots' }
      });
    }
  } else {
    let results: Array<{ snapshot_date: string; mrr_vnd: number; arr_vnd?: number; active_subscriptions: number }> = [];
    try {
      const snapshots = await db.prepare(
        "SELECT * FROM mrr_snapshots WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? ORDER BY snapshot_date DESC LIMIT ?"
      ).bind(tenantId, days).all<{ snapshot_date: string; mrr_vnd: number; arr_vnd?: number; active_subscriptions: number }>();
      results = snapshots.results || [];
    } catch {
      if (tenantId === 'default') {
        const snapshots = await db.prepare(
          'SELECT * FROM mrr_snapshots ORDER BY snapshot_date DESC LIMIT ?'
        ).bind(days).all<{ snapshot_date: string; mrr_vnd: number; active_subscriptions: number }>();
        results = snapshots.results || [];
      }
    }
    if (results.length > 0) {
      return c.json({ success: true, data: { snapshots: results.slice().reverse(), source: 'snapshots' } });
    }
  }

  let live = await db.prepare(
    "SELECT COALESCE(SUM(amount_vnd), 0) as mrr, COUNT(*) as count, COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) = 'quarterly' THEN amount_vnd / 3.0 WHEN LOWER(TRIM(COALESCE(billing_cycle, 'monthly'))) IN ('annual', 'yearly') THEN amount_vnd / 12.0 ELSE amount_vnd END), 0) as normalized_mrr FROM subscriptions WHERE status = 'active' AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
  ).bind(tenantId, tenantId).first<{ mrr: number; count: number; normalized_mrr?: number }>().catch(() => null);
  if (!live) {
    live = await db.prepare(
      'SELECT COALESCE(SUM(amount_vnd), 0) as mrr, COUNT(*) as count FROM subscriptions WHERE status = \'active\' AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(tenantId, tenantId).first<{ mrr: number; count: number; normalized_mrr?: number }>().catch(() => null);
  }
  const liveMrr =
    live?.normalized_mrr !== undefined && live?.normalized_mrr !== null
      ? Math.round(Number(live.normalized_mrr))
      : (live?.mrr || 0);
  return c.json({
    success: true,
    data: { snapshots: [{ snapshot_date: today(), mrr_vnd: liveMrr, arr_vnd: liveMrr * 12, active_subscriptions: live?.count || 0 }], source: 'live' }
  });
}

export async function getSubscription(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;
  const sub = await db.prepare(
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug, p.container_size, p.features as plan_features FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id WHERE s.id = ?'
  ).bind(c.req.param('id')).first<SubscriptionRecord>();

  if (!sub || !matchesTenantRow(sub as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }

  let callerRole: string | undefined;
  let callerId: string | undefined;
  let callerEmail: string | undefined;
  const ctxUser = (c as unknown as { get?: (k: string) => { id?: string; sub?: string; customerId?: string; email?: string; role?: string } | undefined }).get?.('user');
  if (ctxUser?.role) {
    callerRole = ctxUser.role;
    callerId = ctxUser.customerId || ctxUser.id || ctxUser.sub;
    callerEmail = ctxUser.email;
  } else {
    const authHeader = c.req.header('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const payload = await verifyJWT(authHeader.substring(7), c.env.JWT_SECRET) as JwtPayload | null;
      if (payload) {
        callerRole = payload.role;
        callerId = payload.customerId || payload.id || payload.sub;
        callerEmail = typeof (payload as unknown as Record<string, unknown>).email === 'string'
          ? String((payload as unknown as Record<string, unknown>).email)
          : undefined;
      }
    }
  }
  if (callerRole === 'customer' || callerRole === 'vendor') {
    const subCustomerId = sub.customer_id ? String(sub.customer_id) : '';
    const subEmail = sub.customer_email ? String(sub.customer_email).toLowerCase() : '';
    const ownsById = Boolean(callerId && subCustomerId && subCustomerId === callerId);
    const ownsByEmail = Boolean(!subCustomerId && callerEmail && subEmail && subEmail === callerEmail.toLowerCase());
    if (!ownsById && !ownsByEmail) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
  }

  let rawInvoices: InvoiceRecord[] = [];
  try {
    const scopedInvoices = await db.prepare(
      "SELECT * FROM subscription_invoices WHERE subscription_id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) ORDER BY created_at DESC LIMIT 5"
    ).bind(sub.id, tenantId, tenantId).all<InvoiceRecord>();
    rawInvoices = scopedInvoices.results || [];
    if (rawInvoices.length === 0) {
      const fallbackInvoices = await db.prepare(
        'SELECT * FROM subscription_invoices WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 5'
      ).bind(sub.id).all<InvoiceRecord>();
      rawInvoices = fallbackInvoices.results || [];
    }
  } catch {
    const fallbackInvoices = await db.prepare(
      'SELECT * FROM subscription_invoices WHERE subscription_id = ? ORDER BY created_at DESC LIMIT 5'
    ).bind(sub.id).all<InvoiceRecord>();
    rawInvoices = fallbackInvoices.results || [];
  }
  const recentInvoices = rawInvoices.filter((inv) =>
    matchesTenantRow(inv as unknown as Record<string, unknown>, tenantId)
  );

  return c.json({
    success: true,
    data: {
      ...sub,
      plan_features: sub.plan_features ? JSON.parse(sub.plan_features) : [],
      recent_invoices: recentInvoices
    }
  });
}

export async function createSubscription(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId === '*' || rawTenantId.toLowerCase() === 'hq' ? 'default' : rawTenantId;
  const body = await c.req.json();
  const parsed = createSubscriptionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }

  const plan = await db.prepare(
    'SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1'
  ).bind(body.plan_id).first<PlanRecord>();
  if (!plan) {
    return c.json({ success: false, error: 'Plan not found or inactive' }, 400);
  }
  const planRow = plan as unknown as Record<string, unknown>;
  const isDefaultContainerCatalogPlan =
    matchesTenantRow(planRow, 'default') && Boolean(planRow.container_size);
  if (
    'tenant_id' in planRow &&
    planRow.tenant_id !== undefined &&
    planRow.tenant_id !== null &&
    String(planRow.tenant_id).trim() !== '' &&
    !matchesTenantRow(planRow, rawTenantId) &&
    !isDefaultContainerCatalogPlan
  ) {
    return c.json({ success: false, error: 'Plan not found' }, 404);
  }

  let callerRole: string | undefined;
  let callerUserId: string | undefined;
  const ctxUser = (c as unknown as { get?: (k: string) => { id?: string; sub?: string; customerId?: string; role?: string } | undefined }).get?.('user');
  if (ctxUser?.role || ctxUser?.customerId || ctxUser?.id || ctxUser?.sub) {
    callerRole = ctxUser.role;
    callerUserId = ctxUser.customerId || ctxUser.id || ctxUser.sub;
  } else {
    const authHeader = c.req.header('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const revoked = typeof c.env.AUTH_KV?.get === 'function' ? await c.env.AUTH_KV.get(`revoked:${token}`) : null;
      if (revoked) {
        return c.json({ success: false, error: 'Token đã bị thu hồi' }, 401);
      }
      const payload = await verifyJWT(token, c.env.JWT_SECRET) as JwtPayload | null;
      if (payload) {
        callerRole = payload.role;
        callerUserId = payload.customerId || payload.id || payload.sub || undefined;
      }
    }
  }

  const normalizedCallerRole = String(callerRole || '').toLowerCase();
  const isSubAdmin = ['owner', 'admin', 'manager'].includes(normalizedCallerRole);
  const isSelfServiceCaller = normalizedCallerRole === 'customer' || normalizedCallerRole === 'vendor';
  if (!isSubAdmin && !isSelfServiceCaller) {
    return c.json({ success: false, error: 'Forbidden: insufficient role to create subscription' }, 403);
  }
  const explicitCustomerId = body.customer_id as string | undefined;
  const rawCycle = String(body.billing_cycle || '').trim().toLowerCase();
  const cycleMonths = rawCycle === 'quarterly' ? 3 : (rawCycle === 'yearly' || rawCycle === 'annual') ? 12 : 1;
  const cyclePlanAmount = Number(plan.monthly_price_vnd) * cycleMonths;
  if (isSelfServiceCaller) {
    if (explicitCustomerId && callerUserId && explicitCustomerId !== callerUserId) {
      return c.json({ success: false, error: 'Forbidden: cannot create subscription for another customer' }, 403);
    }
    if (body.amount_vnd !== undefined && Number(body.amount_vnd) < cyclePlanAmount) {
      return c.json({ success: false, error: 'Invalid subscription amount for selected plan' }, 400);
    }
    if (body.deposit_paid === true || (body.deposit_vnd !== undefined && Number(body.deposit_vnd) < Number(plan.deposit_vnd ?? 0))) {
      return c.json({ success: false, error: 'Forbidden: deposit status and amount are managed by staff' }, 403);
    }
  }

  let customerId: string | undefined = explicitCustomerId;
  if (explicitCustomerId) {
    let customer = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(explicitCustomerId).first<Record<string, unknown>>();
    const isAuthenticatedTenantOwnerSelfSubscribe =
      Boolean(callerUserId && explicitCustomerId === callerUserId) &&
      (callerRole === 'owner' || callerRole === 'admin') &&
      rawTenantId !== 'default' &&
      rawTenantId !== '*';
    if ((!customer || !matchesTenantRow(customer, rawTenantId)) && isAuthenticatedTenantOwnerSelfSubscribe) {
      try {
        const custName = String(body.customer_name || explicitCustomerId).trim() || explicitCustomerId;
        const custEmail = typeof body.customer_email === 'string' && body.customer_email.trim() ? body.customer_email.trim().toLowerCase() : null;
        const custPhone = typeof body.customer_phone === 'string' && body.customer_phone.trim() ? body.customer_phone.trim() : null;
        const ts = nowStr();
        if (!customer) {
          await db.prepare(
            'INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)'
          ).bind(explicitCustomerId, custEmail, custName, custPhone, 'bronze', tenantId, ts, ts).run();
          customer = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(explicitCustomerId).first<Record<string, unknown>>();
        } else if (!customer.tenant_id || String(customer.tenant_id).trim() === '' || String(customer.tenant_id).trim() === 'default') {
          await db.prepare('UPDATE customers SET tenant_id = ?, updated_at = ? WHERE id = ?').bind(tenantId, ts, explicitCustomerId).run();
          customer = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(explicitCustomerId).first<Record<string, unknown>>();
        } else {
          const scopedCustId = `cust_${tenantId}_${explicitCustomerId}`.slice(0, 64);
          await db.prepare(
            'INSERT OR IGNORE INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)'
          ).bind(scopedCustId, custEmail, custName, custPhone, 'bronze', tenantId, ts, ts).run();
          customerId = scopedCustId;
          customer = await db.prepare('SELECT * FROM customers WHERE id = ?').bind(scopedCustId).first<Record<string, unknown>>();
        }
      } catch {
        // Fall through to standard validation
      }
    }
    if (!customer || !matchesTenantRow(customer, rawTenantId)) {
      return c.json({ success: false, error: 'Customer not found' }, 400);
    }
  } else if (isSelfServiceCaller && callerUserId) {
    customerId = callerUserId;
  }

  const id = generateId('sub_');
  const periodStart = today();
  const periodEnd = addMonths(periodStart, cycleMonths);
  const amount = cyclePlanAmount;
  const depositPaidFlag = isSubAdmin ? (body.deposit_paid ? 1 : 0) : 0;
  const depositAmount = Number(plan.deposit_vnd ?? 0);
  // Self-service paid subscriptions must remain pending_payment until an invoice is settled;
  // staff/admin-created or zero-cost subscriptions activate immediately.
  const initialStatus = !isSubAdmin && amount > 0 ? 'pending_payment' : 'active';
  const initialStatusSql = initialStatus === 'pending_payment' ? "'pending_payment'" : "'active'";

  try {
    await db.prepare(
      `INSERT INTO subscriptions (id, plan_id, customer_id, customer_name, customer_email, customer_phone,
       container_number, zone, status, billing_cycle, current_period_start, current_period_end,
       next_billing_date, amount_vnd, deposit_paid, deposit_vnd, notes, tenant_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${initialStatusSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, body.plan_id, customerId || null, body.customer_name, body.customer_email || '', body.customer_phone,
      body.container_number || null, body.zone || 'Sky Deck', body.billing_cycle || 'monthly',
      periodStart, periodEnd, periodEnd, amount,
      depositPaidFlag, depositAmount, body.notes || '', tenantId, nowStr(), nowStr()
    ).run();
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped subscription creation failed', detail: (err as Error).message }, 500);
    }
    await db.prepare(
      `INSERT INTO subscriptions (id, plan_id, customer_id, customer_name, customer_email, customer_phone,
       container_number, zone, status, billing_cycle, current_period_start, current_period_end,
       next_billing_date, amount_vnd, deposit_paid, deposit_vnd, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${initialStatusSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, body.plan_id, customerId || null, body.customer_name, body.customer_email || '', body.customer_phone,
      body.container_number || null, body.zone || 'Sky Deck', body.billing_cycle || 'monthly',
      periodStart, periodEnd, periodEnd, amount,
      depositPaidFlag, depositAmount, body.notes || '', nowStr(), nowStr()
    ).run();
  }

  // Idempotency check for first invoice
  const existingInv = await db.prepare(
    'SELECT id FROM subscription_invoices WHERE subscription_id = ? AND period_start = ?'
  ).bind(id, periodStart).first<{ id: string }>();

  if (!existingInv) {
    const invoiceId = generateId('inv_');
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}`;
    const createdAt = nowStr();
    try {
      await db.prepare(
        `INSERT INTO subscription_invoices (id, subscription_id, amount_vnd, status, period_start, period_end, invoice_number, tenant_id, created_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
      ).bind(invoiceId, id, amount, periodStart, periodEnd, invoiceNumber, tenantId, createdAt).run();
    } catch (err) {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({ success: false, error: 'Tenant-scoped invoice creation failed', detail: (err as Error).message }, 500);
      }
      await db.prepare(
        `INSERT INTO subscription_invoices (id, subscription_id, amount_vnd, status, period_start, period_end, invoice_number, created_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`
      ).bind(invoiceId, id, amount, periodStart, periodEnd, invoiceNumber, createdAt).run();
    }
  }

  if (initialStatus === 'active') {
    await updateMRRSnapshot(db, rawTenantId);
  }

  const sub = await db.prepare(
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug, p.container_size FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id WHERE s.id = ?'
  ).bind(id).first<SubscriptionRecord>();

  return c.json({ success: true, data: sub }, 201);
}

export async function updateSubscription(c: Context<{ Bindings: Env }>) {
  const adminErr = await requireAdmin(c);
  if (adminErr) {
    return adminErr;
  }

  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const rawBody = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const parsed = updateSubscriptionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }
  const body = parsed.data;

  const existing = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRecord>();
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;
  if (!existing || !matchesTenantRow(existing as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }
  const effectiveSubTenant =
    (existing as unknown as { tenant_id?: string | null }).tenant_id?.trim() ||
    (tenantId === '*' ? 'default' : tenantId);

  const bodyAny = body as unknown as Record<string, unknown>;
  const requestedPlanId = bodyAny.plan_id ?? rawBody.plan_id;
  if (requestedPlanId !== undefined) {
    const plan = await db.prepare(
      'SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1'
    ).bind(requestedPlanId).first<PlanRecord>();
    if (!plan) {
      return c.json({ success: false, error: 'Plan not found' }, 404);
    }
    const planRow = plan as unknown as Record<string, unknown>;
    if (
      'tenant_id' in planRow &&
      planRow.tenant_id !== undefined &&
      planRow.tenant_id !== null &&
      String(planRow.tenant_id).trim() !== '' &&
      !matchesTenantRow(planRow, effectiveSubTenant)
    ) {
      return c.json({ success: false, error: 'Plan not found' }, 404);
    }
    bodyAny.plan_id = requestedPlanId;
    if (bodyAny.amount_vnd === undefined && rawBody.amount_vnd === undefined) {
      const planMonthly = Number(plan.monthly_price_vnd ?? 0);
      const subCycle = String(existing.billing_cycle || '').trim().toLowerCase();
      const cycleMultiplier = subCycle === 'quarterly' ? 3 : (subCycle === 'yearly' || subCycle === 'annual') ? 12 : 1;
      bodyAny.amount_vnd = planMonthly * cycleMultiplier;
    }
  }

  const updates: string[] = [];
  const params: unknown[] = [];

  const updatable = ['plan_id', 'amount_vnd', 'customer_name', 'customer_phone', 'customer_email', 'container_number', 'zone', 'deposit_vnd', 'deposit_paid', 'notes'];
  for (const key of updatable) {
    if (bodyAny[key] !== undefined) {
      updates.push(`${key} = ?`); params.push(bodyAny[key]);
    }
  }

  if (updates.length === 0) {
    return c.json({ success: false, error: 'No fields to update' }, 400);
  }

  updates.push('updated_at = ?');
  params.push(nowStr());
  params.push(id);

  try {
    await db.prepare(
      `UPDATE subscriptions SET ${updates.join(', ')} WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
    ).bind(...params, tenantId, tenantId).run();
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped subscription update failed', detail: (err as Error).message }, 500);
    }
    await db.prepare(`UPDATE subscriptions SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
  }

  const sub = await db.prepare(
    'SELECT s.*, p.name as plan_name, p.slug as plan_slug FROM subscriptions s LEFT JOIN subscription_plans p ON s.plan_id = p.id WHERE s.id = ?'
  ).bind(id).first<SubscriptionRecord>();

  await updateMRRSnapshot(db, effectiveSubTenant).catch(() => null);

  return c.json({ success: true, data: sub });
}

export async function cancelSubscription(c: Context<{ Bindings: Env }>) {
  if (hasConflictingSubscriptionTenantOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const adminErr = await requireAdmin(c);
  let callerUserId: string | null = null;
  let callerEmail: string | null = null;
  let callerRole = '';
  let callerTenant = '';
  if (adminErr) {
    const ctxUser = (c as unknown as {
      get?: (k: string) => { id?: string; sub?: string; customerId?: string; email?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
    }).get?.('user');
    if (ctxUser?.customerId || ctxUser?.id || ctxUser?.sub || ctxUser?.role) {
      callerUserId = ctxUser.customerId || ctxUser.id || ctxUser.sub || null;
      callerEmail = ctxUser.email ? String(ctxUser.email).toLowerCase() : null;
      callerRole = String(ctxUser.role || '').trim().toLowerCase();
      callerTenant = String(ctxUser.tenantId ?? ctxUser.tenant_id ?? '').trim();
    } else {
      const authHeader = c.req.header('Authorization');
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        const revoked = typeof c.env.AUTH_KV?.get === 'function' ? await c.env.AUTH_KV.get(`revoked:${token}`) : null;
        if (!revoked) {
          const payload = await verifyJWT(token, c.env.JWT_SECRET) as JwtPayload | null;
          if (payload) {
            const rawPayload = payload as unknown as Record<string, unknown>;
            callerUserId = payload.customerId || payload.id || payload.sub || null;
            callerEmail = rawPayload.email
              ? String(rawPayload.email).toLowerCase()
              : null;
            callerRole = String(payload.role || '').trim().toLowerCase();
            callerTenant = typeof rawPayload.tenantId === 'string'
              ? rawPayload.tenantId.trim()
              : typeof rawPayload.tenant_id === 'string'
                ? rawPayload.tenant_id.trim()
                : '';
          }
        }
      }
    }
    if (callerRole && callerRole !== 'customer' && callerRole !== 'vendor') {
      return adminErr;
    }
    if (!callerUserId && !callerEmail) {
      return adminErr;
    }
    const rawHeaderTenant = (
      c.req.header?.('x-tenant-id') ||
      c.req.header?.('X-Tenant-ID') ||
      c.req.header?.('x-store-id') ||
      c.req.header?.('X-Store-ID') ||
      ''
    ).trim();
    const headerTenant = /^Bearer\s+/i.test(rawHeaderTenant) ? '' : rawHeaderTenant;
    const explicitReqTenant = (
      c.req.query?.('tenant_id') ||
      c.req.query?.('tenantId') ||
      c.req.query?.('store_id') ||
      c.req.query?.('storeId') ||
      headerTenant ||
      ''
    ).trim();
    const boundCallerTenant = callerTenant || 'default';
    if (
      callerTenant === '*' ||
      callerTenant.toLowerCase() === 'hq' ||
      explicitReqTenant === '*' ||
      explicitReqTenant.toLowerCase() === 'hq' ||
      (explicitReqTenant && explicitReqTenant !== boundCallerTenant)
    ) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
  }

  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const rawBody = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const parsed = cancelSubscriptionSchema.safeParse(rawBody);
  const data = parsed.success ? parsed.data : {};

  const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRecord>();
  const resolvedTenant = getTenantId(c).trim() || 'default';
  const rawTenantId = adminErr && callerTenant && resolvedTenant === 'default' ? callerTenant : resolvedTenant;
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;
  if (!sub || !matchesTenantRow(sub as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }
  const effectiveSubTenant =
    (sub as unknown as { tenant_id?: string | null }).tenant_id?.trim() ||
    (tenantId === '*' ? 'default' : tenantId);
  if (adminErr) {
    const subCustId = sub.customer_id ? String(sub.customer_id) : '';
    const subEmail = sub.customer_email ? String(sub.customer_email).toLowerCase() : '';
    const ownsById = Boolean(callerUserId && subCustId && subCustId === callerUserId);
    const ownsByEmail = Boolean(!subCustId && callerEmail && subEmail && subEmail === callerEmail);
    if (!ownsById && !ownsByEmail) {
      return adminErr;
    }
  }
  if (sub.status === 'cancelled') {
    return c.json({ success: false, error: 'Already cancelled' }, 400);
  }

  const cancelledAt = nowStr();
  const cancelSubScoped = db.prepare(
    'UPDATE subscriptions SET status = \'cancelled\', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
  ).bind(cancelledAt, data.reason || '', cancelledAt, id, tenantId, tenantId);
  const cancelInvScoped = db.prepare(
    `UPDATE subscription_invoices
     SET status = 'cancelled', updated_at = ?
     WHERE subscription_id = ?
       AND LOWER(TRIM(COALESCE(status, 'pending'))) IN ('pending', 'overdue', 'failed', 'processing')
       AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
  ).bind(cancelledAt, id, effectiveSubTenant, effectiveSubTenant);

  let cancelledViaBatch = false;
  if (typeof db.batch === 'function') {
    try {
      await db.batch([cancelSubScoped, cancelInvScoped]);
      cancelledViaBatch = true;
    } catch (batchErr) {
      const msg = batchErr instanceof Error ? batchErr.message : String(batchErr);
      const isNoInvoicesTable = /no such table:\s*subscription_invoices/i.test(msg);
      const isMissingTenantCol = /no such column:\s*tenant_id/i.test(msg);
      if (!isNoInvoicesTable && !isMissingTenantCol) {
        if (tenantId !== 'default' && tenantId !== '*') {
          return c.json({ success: false, error: 'Tenant-scoped subscription cancellation failed', detail: msg }, 500);
        }
        throw batchErr;
      }
      if (isMissingTenantCol && tenantId !== 'default' && tenantId !== '*') {
        return c.json({ success: false, error: 'Tenant-scoped subscription cancellation failed', detail: msg }, 500);
      }
      if (isMissingTenantCol && (tenantId === 'default' || tenantId === '*')) {
        try {
          await db.batch([
            db.prepare(
              'UPDATE subscriptions SET status = \'cancelled\', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?'
            ).bind(cancelledAt, data.reason || '', cancelledAt, id),
            db.prepare(
              `UPDATE subscription_invoices
               SET status = 'cancelled', updated_at = ?
               WHERE subscription_id = ?
                 AND LOWER(TRIM(COALESCE(status, 'pending'))) IN ('pending', 'overdue', 'failed', 'processing')`
            ).bind(cancelledAt, id),
          ]);
          cancelledViaBatch = true;
        } catch {
          // Fall through to sequential fallback if subscription_invoices is also absent
        }
      }
    }
  }

  if (!cancelledViaBatch) {
    try {
      await cancelSubScoped.run();
    } catch (err) {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({ success: false, error: 'Tenant-scoped subscription cancellation failed', detail: (err as Error).message }, 500);
      }
      await db.prepare(
        'UPDATE subscriptions SET status = \'cancelled\', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?'
      ).bind(cancelledAt, data.reason || '', cancelledAt, id).run();
    }

    try {
      await cancelInvScoped.run();
    } catch {
      if (effectiveSubTenant === 'default') {
        await db.prepare(
          `UPDATE subscription_invoices
           SET status = 'cancelled', updated_at = ?
           WHERE subscription_id = ?
             AND LOWER(TRIM(COALESCE(status, 'pending'))) IN ('pending', 'overdue', 'failed', 'processing')`
        ).bind(cancelledAt, id).run().catch(() => null);
      }
    }
  }

  await updateMRRSnapshot(db, effectiveSubTenant);

  return c.json({ success: true, message: 'Subscription cancelled' });
}

export async function pauseSubscription(c: Context<{ Bindings: Env }>) {
  const adminErr = await requireAdmin(c);
  if (adminErr) {
    return adminErr;
  }

  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;

  const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRecord>();
  if (!sub || !matchesTenantRow(sub as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }
  const effectiveSubTenant =
    (sub as unknown as { tenant_id?: string | null }).tenant_id?.trim() ||
    (tenantId === '*' ? 'default' : tenantId);

  if (String(sub.status || '').trim().toLowerCase() !== 'active') {
    return c.json({ success: false, error: `Only active subscriptions can be paused (current: ${sub.status || 'unknown'})` }, 409);
  }
  const pausedAt = nowStr();
  try {
    await db.prepare(
      'UPDATE subscriptions SET status = \'paused\', paused_at = ?, updated_at = ? WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(pausedAt, pausedAt, id, tenantId, tenantId).run();
  } catch {
    try {
      await db.prepare(
        'UPDATE subscriptions SET status = \'paused\', updated_at = ? WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
      ).bind(pausedAt, id, tenantId, tenantId).run();
    } catch (err) {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({ success: false, error: 'Tenant-scoped subscription pause failed', detail: (err as Error).message }, 500);
      }
      try {
        await db.prepare(
          'UPDATE subscriptions SET status = \'paused\', paused_at = ?, updated_at = ? WHERE id = ?'
        ).bind(pausedAt, pausedAt, id).run();
      } catch {
        await db.prepare(
          'UPDATE subscriptions SET status = \'paused\', updated_at = ? WHERE id = ?'
        ).bind(pausedAt, id).run();
      }
    }
  }

  await updateMRRSnapshot(db, effectiveSubTenant);
  return c.json({ success: true, message: 'Subscription paused' });
}

export async function resumeSubscription(c: Context<{ Bindings: Env }>) {
  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const adminErr = await requireAdmin(c);
  if (adminErr) {
    return adminErr;
  }

  const rawTenantId = getTenantId(c).trim() || 'default';
  const tenantId = rawTenantId.toLowerCase() === 'hq' ? '*' : rawTenantId;
  const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRecord>();
  if (!sub || !matchesTenantRow(sub as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }
  const effectiveSubTenant =
    (sub as unknown as { tenant_id?: string | null }).tenant_id?.trim() ||
    (tenantId === '*' ? 'default' : tenantId);
  if (sub.status !== 'paused') {
    return c.json({ success: false, error: 'Subscription is not paused' }, 400);
  }

  const pauseStart = sub.paused_at ? new Date(sub.paused_at) : new Date(sub.updated_at || sub.created_at);
  const pauseDays = Math.max(0, Math.ceil((Date.now() - pauseStart.getTime()) / 86400000));
  const currentEnd = sub.current_period_end ? new Date(sub.current_period_end) : new Date();
  const newEnd = new Date(currentEnd);
  newEnd.setDate(newEnd.getDate() + pauseDays);
  const newPeriodEnd = newEnd.toISOString().slice(0, 10);

  const resumedAt = nowStr();
  try {
    await db.prepare(
      'UPDATE subscriptions SET status = \'active\', paused_at = NULL, current_period_end = ?, next_billing_date = ?, updated_at = ? WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(newPeriodEnd, newPeriodEnd, resumedAt, id, tenantId, tenantId).run();
  } catch {
    try {
      await db.prepare(
        'UPDATE subscriptions SET status = \'active\', current_period_end = ?, next_billing_date = ?, updated_at = ? WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
      ).bind(newPeriodEnd, newPeriodEnd, resumedAt, id, tenantId, tenantId).run();
    } catch (err) {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({ success: false, error: 'Tenant-scoped subscription resume failed', detail: (err as Error).message }, 500);
      }
      try {
        await db.prepare(
          'UPDATE subscriptions SET status = \'active\', paused_at = NULL, current_period_end = ?, next_billing_date = ?, updated_at = ? WHERE id = ?'
        ).bind(newPeriodEnd, newPeriodEnd, resumedAt, id).run();
      } catch {
        await db.prepare(
          'UPDATE subscriptions SET status = \'active\', current_period_end = ?, next_billing_date = ?, updated_at = ? WHERE id = ?'
        ).bind(newPeriodEnd, newPeriodEnd, resumedAt, id).run();
      }
    }
  }

  await updateMRRSnapshot(db, effectiveSubTenant);
  return c.json({ success: true, message: 'Subscription resumed', new_period_end: newPeriodEnd });
}

export async function deleteSubscription(c: Context<{ Bindings: Env }>) {
  const adminErr = await requireAdmin(c);
  if (adminErr) {
    return adminErr;
  }

  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const tenantId = getTenantId(c).trim() || 'default';

  const sub = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRecord>();
  if (!sub || !matchesTenantRow(sub as unknown as Record<string, unknown>, tenantId)) {
    return c.json({ success: false, error: 'Subscription not found' }, 404);
  }
  if (sub.status === 'active') {
    return c.json({ success: false, error: 'Cannot delete active subscription — use cancel endpoint' }, 400);
  }

  try {
    await db.prepare(
      'DELETE FROM subscription_invoices WHERE subscription_id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(id, tenantId, tenantId).run();
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped invoice deletion failed', detail: (err as Error).message }, 500);
    }
    await db.prepare('DELETE FROM subscription_invoices WHERE subscription_id = ?').bind(id).run();
  }
  try {
    await db.prepare(
      'DELETE FROM subscriptions WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(id, tenantId, tenantId).run();
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped subscription deletion failed', detail: (err as Error).message }, 500);
    }
    await db.prepare('DELETE FROM subscriptions WHERE id = ?').bind(id).run();
  }

  return c.json({ success: true, message: 'Subscription deleted' });
}

export async function deletePlan(c: Context<{ Bindings: Env }>) {
  const adminErr = await requireAdmin(c);
  if (adminErr) {
    return adminErr;
  }

  const db = c.env.AURA_DB;
  const tenantId = getTenantId(c).trim() || 'default';
  const id = c.req.param('id');

  const existing = await db.prepare('SELECT * FROM subscription_plans WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!existing || !matchesTenantRow(existing, tenantId)) {
    return c.json({ success: false, error: 'Plan not found' }, 404);
  }

  try {
    const activeSubs = await db.prepare(
      "SELECT COUNT(*) as count FROM subscriptions WHERE plan_id = ? AND status IN ('active', 'paused') AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
    ).bind(id, tenantId, tenantId).first<{ count: number }>();
    if (activeSubs && Number(activeSubs.count) > 0) {
      return c.json({ success: false, error: 'Cannot delete plan with active or paused subscriptions' }, 409);
    }
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped plan dependency check failed', detail: (err as Error).message }, 500);
    }
  }

  try {
    await db.prepare(
      'DELETE FROM subscription_plans WHERE id = ? AND (? = \'*\' OR COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ?)'
    ).bind(id, tenantId, tenantId).run();
  } catch (err) {
    if (tenantId !== 'default' && tenantId !== '*') {
      return c.json({ success: false, error: 'Tenant-scoped plan deletion failed', detail: (err as Error).message }, 500);
    }
    await db.prepare('DELETE FROM subscription_plans WHERE id = ?').bind(id).run();
  }
  return c.json({ success: true, message: 'Plan deleted' });
}

export const createSubscriptionHandler = createSubscription;
export const cancelSubscriptionHandler = cancelSubscription;
