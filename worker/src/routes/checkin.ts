/**
 * Checkin Routes — /api/checkin
 * Check-in rewards with staff approval flow.
 *
 * Multi-tenant isolation: every customer, checkin, and cashback wallet query is
 * scoped to the caller's resolved `tenant_id` (with `default` legacy fallback
 * only when `tenant_id` column is absent on default-tenant schemas).
 */

import { Hono } from 'hono';
import { resolvePilotStore } from '../lib/pilot-store';
import { checkinSchema } from '../lib/validators';
import type { Env } from '../types/env';
import { requireAuth, optionalAuth } from '../middleware/auth';
import { getTenantId as getCanonicalTenantId, resolvePublicTenantId, isHQSuperAdmin } from '../middleware/tenant';
import { rateLimitMiddleware, CHECKIN_RATE_LIMIT } from '../middleware/rate-limit';

const CHECKIN_APPROVE_ROLES = ['owner', 'manager', 'supervisor', 'admin'];
const CHECKIN_VIEW_ROLES = ['owner', 'manager', 'supervisor', 'admin', 'staff', 'waiter', 'cashier'];
const CHECKIN_UNMASKED_PHONE_ROLES = ['owner', 'manager', 'supervisor', 'admin'];

function staffAuthMiddleware(allowedRoles: string[]): import('hono').MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const existingUser = c.get('user' as never) as { role?: string } | undefined;
    if (existingUser) {
      const role = String(existingUser.role ?? '').trim().toLowerCase();
      if (!role || !allowedRoles.includes(role)) {
        return c.json({ success: false, error: 'Insufficient permissions' }, 403);
      }
      return next();
    }
    return requireAuth(allowedRoles)(c, next);
  };
}

function hasStaffTenantMismatch(
  c: { req: { query?: (k: string) => string | undefined; header: (k: string) => string | undefined } },
  user: { role?: string; tenantId?: string; tenant_id?: string } | undefined,
  tenantId: string
): boolean {
  const candidateOverrides = [
    typeof c.req.query === 'function' ? c.req.query('tenant_id') : undefined,
    typeof c.req.query === 'function' ? c.req.query('tenantId') : undefined,
    typeof c.req.query === 'function' ? c.req.query('store_id') : undefined,
    typeof c.req.query === 'function' ? c.req.query('storeId') : undefined,
    c.req.header('x-tenant-id'),
    c.req.header('X-Tenant-ID'),
    c.req.header('x-store-id'),
    c.req.header('X-Store-ID'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (new Set(candidateOverrides).size > 1) return true;
  if (!user || isHQSuperAdmin(user as any)) return false;
  const rawUserTenant = user.tenantId ?? user.tenant_id;
  const userTenant = typeof rawUserTenant === 'string' && rawUserTenant.trim() ? rawUserTenant.trim() : 'default';
  if (userTenant === '*' || userTenant.toLowerCase() === 'hq') return true;
  const requestedTenant = candidateOverrides[0] || '';
  if (requestedTenant === '*' || requestedTenant.toLowerCase() === 'hq') return true;
  return Boolean(userTenant !== tenantId || (requestedTenant && requestedTenant !== userTenant));
}


/** CSPRNG-suffixed checkin ID — replaces Math.random() (predictable / collidable) */
function makeCheckinId(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return (`ci_${Date.now().toString(36)}${rand}`);
}

function makeWalletId(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `wal_${Date.now().toString(36)}${rand}`;
}

function getTenantId(c: {
  env: Env;
  req: { query?: (k: string) => string | undefined; header: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): string {
  if (typeof c?.get === 'function' && (c.get('user') || c.get('tenantId'))) {
    const resolved = getCanonicalTenantId(c as Parameters<typeof getCanonicalTenantId>[0]);
    const normalized = resolved.toLowerCase() === 'hq' ? '*' : resolved;
    if (normalized === '*' && isHQSuperAdmin(c as unknown as Parameters<typeof isHQSuperAdmin>[0])) {
      const requestedOverride = (
        c.req.query?.('tenant_id') ||
        c.req.query?.('tenantId') ||
        c.req.query?.('store_id') ||
        c.req.query?.('storeId') ||
        c.req.header('X-Tenant-ID') ||
        c.req.header('x-tenant-id') ||
        c.req.header('X-Store-ID') ||
        c.req.header('x-store-id') ||
        ''
      ).trim();
      if (requestedOverride && requestedOverride !== '*' && requestedOverride.toLowerCase() !== 'hq') {
        return requestedOverride;
      }
    }
    return normalized;
  }
  if (typeof resolvePublicTenantId === 'function') {
    try {
      return resolvePublicTenantId(c as Parameters<typeof resolvePublicTenantId>[0]);
    } catch {
      // fall through to pilot store resolution
    }
  }
  if (!c.env?.PILOT_TENANT_ID) {
    const hdr = c.req.header('X-Tenant-ID');
    if (hdr && hdr.trim() && hdr.trim() !== '*') return hdr.trim();
  }
  try {
    return resolvePilotStore(c.env);
  } catch {
    return 'default';
  }
}

function matchesTenantRow(row: unknown, tenantId: string): boolean {
  if (tenantId === '*' || tenantId.toLowerCase() === 'hq') return true;
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  const raw = r.customer_tenant_id ?? r.tenant_id;
  if (raw === undefined) return tenantId === 'default';
  const rowTenant = typeof raw === 'string' && raw.trim() ? raw.trim() : 'default';
  return rowTenant === tenantId;
}

interface CheckinRecord {
  id: string;
  customer_id: string;
  customer_name: string;
  checkin_date: string;
  checkin_time: string;
  reward_amount: number;
  status: 'pending' | 'approved' | 'rejected';
  staff_id: string | null;
  created_at: string;
}


export const checkinRouter = new Hono<{ Bindings: Env }>();

// POST /api/checkin — customer checks in (creates pending reward)
checkinRouter.post('/', rateLimitMiddleware(CHECKIN_RATE_LIMIT),
  async (c, next) => {
    if (!c.get('user' as never) && c.req.header('Authorization') && typeof optionalAuth === 'function') {
      return optionalAuth()(c, next);
    }
    await next();
  },
  async(c) => {
  const db = c.env.AURA_DB;
  const tenantId = getTenantId(c as unknown as Parameters<typeof getTenantId>[0]);
  const authUser = (typeof c.get === 'function' ? c.get('user' as never) : undefined) as
    | { id?: string; sub?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  if (authUser && hasStaffTenantMismatch(c, authUser, tenantId)) {
    return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
  }
  const authCustomerId =
    authUser && (!authUser.role || authUser.role === 'customer')
      ? String(authUser.id || authUser.sub || '').trim()
      : '';
  const body = await c.req.json() as Record<string, unknown>;
  const parsed = checkinSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }
  const data = parsed.data;
  const staffRoles = ['owner', 'manager', 'supervisor', 'admin', 'staff', 'cashier', 'waiter', 'barista'];
  const isStaffCheckin = Boolean(authUser?.role && staffRoles.includes(authUser.role));
  const normalizedPhone = String(data.phone || data.customer_phone || '').replace(/\s+/g, '');
  const hasKioskIdentity = Boolean(data.customer_name || normalizedPhone);
  if (!authCustomerId && !isStaffCheckin && !hasKioskIdentity) {
    return c.json({ success: false, error: 'Authentication required' }, 401);
  }
  if (authCustomerId && data.customer_id && data.customer_id !== authCustomerId) {
    return c.json({ success: false, error: 'Forbidden: cannot check in for another customer' }, 403);
  }
  if (!authCustomerId && !isStaffCheckin) {
    if (data.customer_id && !normalizedPhone) {
      return c.json(
        { success: false, error: 'Authentication or matching customer phone is required for customer_id check-in' },
        403
      );
    }
    if (!data.customer_id && !normalizedPhone) {
      return c.json(
        { success: false, error: 'Phone number or authenticated customer identity is required for check-in' },
        400
      );
    }
  }
  let resolvedCustomerId = authCustomerId || data.customer_id || '';
  let resolvedPhoneCustomerName: string | undefined;
  let resolvedPhoneCustomerTenant: string | null | undefined;
  let preverifiedCustomer: { id: string; name: string; phone?: string | null; tenant_id?: string | null } | null = null;

  if (!authCustomerId && !isStaffCheckin && data.customer_id) {
    try {
      preverifiedCustomer = await db.prepare(
        'SELECT id, name, phone, tenant_id FROM customers WHERE id = ?'
      ).bind(resolvedCustomerId).first<{ id: string; name: string; phone?: string | null; tenant_id?: string | null }>();
    } catch {
      try {
        preverifiedCustomer = await db.prepare(
          'SELECT id, name, tenant_id FROM customers WHERE id = ?'
        ).bind(resolvedCustomerId).first<{ id: string; name: string; tenant_id?: string | null }>();
      } catch {
        if (tenantId === 'default' || tenantId === '*') {
          preverifiedCustomer = await db.prepare(
            'SELECT id, name, phone FROM customers WHERE id = ?'
          ).bind(resolvedCustomerId).first<{ id: string; name: string; phone?: string | null }>().catch(() => null);
        }
      }
    }
    if (preverifiedCustomer && !matchesTenantRow(preverifiedCustomer, tenantId)) {
      return c.json({ success: false, error: 'Customer not found' }, 404);
    }
    const customerPhone = String(preverifiedCustomer?.phone || '').replace(/\s+/g, '');
    if (!preverifiedCustomer || !customerPhone || customerPhone !== normalizedPhone) {
      return c.json(
        { success: false, error: 'Authentication or matching customer phone is required for customer_id check-in' },
        403
      );
    }
  }

  if (!resolvedCustomerId && normalizedPhone) {
    const rawPhone = normalizedPhone;
    const orderTenant = tenantId === '*' ? 'default' : tenantId;
    let byPhone: { id: string; name: string; tenant_id?: string | null } | null = null;
    try {
      byPhone = await db.prepare(
        "SELECT id, name, tenant_id FROM customers WHERE phone = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      ).bind(rawPhone, orderTenant).first<{ id: string; name: string; tenant_id?: string | null }>();
    } catch (lookupErr) {
      const errMsg = lookupErr instanceof Error ? lookupErr.message : String(lookupErr);
      if (orderTenant === 'default' && /no such column/i.test(errMsg)) {
        byPhone = await db.prepare(
          'SELECT id, name FROM customers WHERE phone = ? LIMIT 1'
        ).bind(rawPhone).first<{ id: string; name: string }>().catch(() => null);
      }
    }
    if (byPhone && !matchesTenantRow(byPhone, tenantId)) {
      byPhone = null;
    }
    if (!byPhone) {
      const guestId = `cust_walkin_${orderTenant.replace(/[^a-zA-Z0-9_-]/g, '_')}_${rawPhone}`;
      const guestName = data.customer_name || `Khách vãng lai (${rawPhone.slice(-4)})`;
      const guestNow = new Date().toISOString();
      let insertedGuest = false;
      try {
        await db
          .prepare(
            "INSERT INTO customers (id, tenant_id, name, phone, source, created_at, updated_at) VALUES (?, ?, ?, ?, 'walkin_checkin', ?, ?) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
          )
          .bind(guestId, orderTenant, guestName, rawPhone, guestNow, guestNow)
          .run();
        insertedGuest = true;
      } catch {
        try {
          await db
            .prepare('INSERT OR IGNORE INTO customers (id, tenant_id, name, phone) VALUES (?, ?, ?, ?)')
            .bind(guestId, orderTenant, guestName, rawPhone)
            .run();
          insertedGuest = true;
        } catch {
          if (orderTenant === 'default') {
            try {
              await db
                .prepare('INSERT OR IGNORE INTO customers (id, name, phone) VALUES (?, ?, ?)')
                .bind(guestId, guestName, rawPhone)
                .run();
              insertedGuest = true;
            } catch {
              insertedGuest = false;
            }
          }
        }
      }
      if (!insertedGuest) {
        return c.json({ success: false, error: 'Unable to create customer record for check-in' }, 503);
      }
      const refetched = await db
        .prepare(
          "SELECT id, name, tenant_id FROM customers WHERE phone = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1",
        )
        .bind(rawPhone, orderTenant)
        .first<{ id: string; name: string; tenant_id?: string | null }>()
        .catch(() => null);
      byPhone = (refetched && matchesTenantRow(refetched, tenantId))
        ? refetched
        : { id: guestId, name: guestName, tenant_id: orderTenant };
    }
    resolvedCustomerId = byPhone.id;
    resolvedPhoneCustomerName = byPhone.name;
    resolvedPhoneCustomerTenant = byPhone.tenant_id;
  }

  let customer: { id: string; name: string; tenant_id?: string | null } | null = preverifiedCustomer;
  if ((data.customer_id || authCustomerId) && !customer) {
    try {
      customer = await db.prepare(
        'SELECT id, name, tenant_id FROM customers WHERE id = ?'
      ).bind(resolvedCustomerId).first<{ id: string; name: string; tenant_id?: string | null }>();
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        customer = await db.prepare(
          'SELECT id, name FROM customers WHERE id = ?'
        ).bind(resolvedCustomerId).first<{ id: string; name: string }>();
      }
    }
    if (customer && !matchesTenantRow(customer, tenantId)) {
      return c.json({ success: false, error: 'Customer not found' }, 404);
    }
  } else if (resolvedPhoneCustomerName) {
    customer = { id: resolvedCustomerId, name: resolvedPhoneCustomerName, tenant_id: resolvedPhoneCustomerTenant };
  }

  const rawCustomerTenant = typeof customer?.tenant_id === 'string' ? customer.tenant_id.trim() : '';
  const targetTenant =
    rawCustomerTenant && rawCustomerTenant !== '*' && rawCustomerTenant.toLowerCase() !== 'hq'
      ? rawCustomerTenant
      : (tenantId && tenantId !== '*' && tenantId.toLowerCase() !== 'hq' ? tenantId : 'default');
  const effectiveDuplicateCheckTenant = tenantId === '*' ? targetTenant : tenantId;

  // Prevent duplicate check-in today in Vietnam business timezone (UTC+7), scoped by tenant
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  let existing = await db.prepare(
    'SELECT id FROM checkins WHERE customer_id = ? AND checkin_date = ?'
  ).bind(resolvedCustomerId, today).first<{ id: string; tenant_id?: string | null }>();

  if (existing && effectiveDuplicateCheckTenant !== '*') {
    const fullExisting = ('tenant_id' in existing && existing.tenant_id !== undefined)
      ? existing
      : await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(existing.id).first<Record<string, unknown>>().catch(() => null);
    if (fullExisting && 'tenant_id' in fullExisting && fullExisting.tenant_id !== undefined && !matchesTenantRow(fullExisting, effectiveDuplicateCheckTenant)) {
      const scopedExisting = await db.prepare(
        "SELECT id, tenant_id FROM checkins WHERE customer_id = ? AND checkin_date = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?3)"
      ).bind(resolvedCustomerId, today, effectiveDuplicateCheckTenant).first<{ id: string; tenant_id?: string | null }>().catch(() => null);
      existing = scopedExisting && matchesTenantRow(scopedExisting, effectiveDuplicateCheckTenant) ? scopedExisting : null;
    }
  }

  if (existing) {
    return c.json({ success: false, error: 'Already checked in today' }, 400);
  }

  const id = makeCheckinId();
  const now = new Date().toISOString();

  try {
    await db.prepare(
      'INSERT INTO checkins (id, customer_id, customer_name, checkin_date, checkin_time, reward_amount, status, tenant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      id,
      resolvedCustomerId,
      data.customer_name || customer?.name || 'Unknown',
      today,
      now,
      5000, // Default reward: 5,000 VND
      'pending',
      targetTenant,
      now
    ).run();
  } catch (insertErr) {
    if (targetTenant !== 'default' || !/no such column:\s*tenant_id|no column named\s*tenant_id/i.test(String(insertErr))) {
      throw insertErr;
    }
    await db.prepare(
      'INSERT INTO checkins (id, customer_id, customer_name, checkin_date, checkin_time, reward_amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      id,
      resolvedCustomerId,
      data.customer_name || customer?.name || 'Unknown',
      today,
      now,
      5000,
      'pending',
      now
    ).run();
  }

  const row = await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(id).first<CheckinRecord>();
  return c.json({ success: true, data: row }, 201);
});

// PATCH/POST /api/checkin/:id/approve — manager/supervisor approves check-in reward
const handleApproveCheckin = async(c: import('hono').Context<{ Bindings: Env }>) => {
  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const tenantId = getTenantId(c as unknown as Parameters<typeof getTenantId>[0]);
  const user = c.get('user') as { id?: string; sub?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (user && (!user.role || !CHECKIN_APPROVE_ROLES.includes(String(user.role).toLowerCase()))) {
    return c.json({ success: false, error: 'Insufficient permissions' }, 403);
  }
  if (hasStaffTenantMismatch(c, user, tenantId)) {
    return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
  }
  const staffId = user?.id || user?.sub || null;

  const checkin = await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(id).first<CheckinRecord>();
  if (!checkin) {
    return c.json({ success: false, error: 'Checkin not found' }, 404);
  }
  if ('tenant_id' in (checkin as unknown as Record<string, unknown>) && !matchesTenantRow(checkin, tenantId)) {
    return c.json({ success: false, error: 'Checkin not found' }, 404);
  }
  const rawCheckinTenant = String((checkin as unknown as Record<string, unknown>).tenant_id ?? '').trim();
  let effectiveTenant = rawCheckinTenant
    ? rawCheckinTenant
    : (tenantId && tenantId !== '*' ? tenantId : 'default');
  let custRow: { id: string; tenant_id?: string | null } | null = null;
  if (!rawCheckinTenant && tenantId === '*') {
    custRow = await db
      .prepare('SELECT id, tenant_id FROM customers WHERE id = ?')
      .bind(checkin.customer_id)
      .first<{ id: string; tenant_id?: string | null }>()
      .catch(() => null);
    const derivedTenant = String(custRow?.tenant_id ?? '').trim();
    if (derivedTenant && derivedTenant !== '*' && derivedTenant.toLowerCase() !== 'hq') {
      effectiveTenant = derivedTenant;
    }
  } else {
    custRow = await db
      .prepare(
        "SELECT id FROM customers WHERE id = ? AND (COALESCE(tenant_id, 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2)"
      )
      .bind(checkin.customer_id, effectiveTenant)
      .first<{ id: string }>()
      .catch(() => null);
  }
  if (!custRow && checkin.customer_id && /^\+?\d{8,15}$/.test(String(checkin.customer_id).trim())) {
    const rawPhoneId = String(checkin.customer_id).trim();
    const foreignCust = await db
      .prepare('SELECT id, tenant_id FROM customers WHERE id = ? LIMIT 1')
      .bind(rawPhoneId)
      .first<{ id: string; tenant_id?: string | null }>()
      .catch(() => null);
    if (!foreignCust) {
      const approveNow = new Date().toISOString();
      const guestName = checkin.customer_name || `Khách vãng lai (${rawPhoneId.slice(-4)})`;
      const createdLegacy = await db
        .prepare(
          "INSERT INTO customers (id, tenant_id, name, phone, source, created_at, updated_at) VALUES (?, ?, ?, ?, 'walkin_checkin', ?, ?) ON CONFLICT(id) DO NOTHING",
        )
        .bind(rawPhoneId, effectiveTenant, guestName, rawPhoneId, approveNow, approveNow)
        .run()
        .then(() => true)
        .catch(() =>
          db
            .prepare('INSERT OR IGNORE INTO customers (id, tenant_id, name, phone) VALUES (?, ?, ?, ?)')
            .bind(rawPhoneId, effectiveTenant, guestName, rawPhoneId)
            .run()
            .then(() => true)
            .catch(() => false),
        );
      if (createdLegacy) {
        custRow = { id: rawPhoneId, tenant_id: effectiveTenant };
      }
    }
  }
  if (!custRow) {
    return c.json({ success: false, error: 'Checkin not found' }, 404);
  }
  if (checkin.status !== 'pending') {
    return c.json({ success: false, error: `Already ${checkin.status}` }, 400);
  }

  const now = new Date().toISOString();
  const checkinDay = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const rewardAmount = Number(checkin.reward_amount || 0);
  const pointsEarned = Number((checkin as unknown as { points_earned?: number }).points_earned || 0);

  const getCols = async (table: string): Promise<Set<string> | null> => {
    try {
      const stmt = db.prepare(`PRAGMA table_info(${table})`);
      if (typeof stmt.all !== 'function') return null;
      const res = await stmt.all<{ name: string }>();
      return new Set((res.results ?? []).map(c => c.name));
    } catch {
      return null;
    }
  };

  const [checkinsCols, walletCols, txCols, custCols, laCols, ltxCols] = await Promise.all([
    getCols('checkins'),
    getCols('cashback_wallets'),
    getCols('cashback_transactions'),
    getCols('customers'),
    getCols('loyalty_accounts'),
    getCols('loyalty_transactions'),
  ]);

  const isMockSchema = !checkinsCols || checkinsCols.size === 0;
  const checkinsHasTenant = isMockSchema || checkinsCols.has('tenant_id');
  const checkinsHasStaffId = isMockSchema || checkinsCols.has('staff_id');
  const hasWalletsTable = isMockSchema || !walletCols || walletCols.size > 0;
  const walletHasTenant = isMockSchema || !walletCols || walletCols.has('tenant_id');
  const hasTxTable = !isMockSchema && Boolean(txCols && txCols.size > 0);
  const txHasRefId = isMockSchema || !txCols || txCols.has('reference_id');
  const txHasTenant = isMockSchema || !txCols || txCols.has('tenant_id');
  const hasCustTable = isMockSchema || !custCols || custCols.size > 0;
  const custHasTenant = isMockSchema || !custCols || custCols.has('tenant_id');
  const custHasCashbackBal = !isMockSchema && Boolean(custCols && custCols.has('cashback_balance'));
  const custHasTier = isMockSchema || !custCols || custCols.has('tier');
  const hasLaTable = !isMockSchema && Boolean(laCols && laCols.size > 0);
  const laHasPointsBalance = isMockSchema || !laCols || laCols.has('points_balance');
  const laHasLastCheckin = isMockSchema || !laCols || laCols.has('last_checkin_date');
  const hasLtxTable = !isMockSchema && Boolean(ltxCols && ltxCols.size > 0);
  const ltxHasReason = isMockSchema || !ltxCols || ltxCols.has('reason');

  const checkinTenantCond = checkinsHasTenant
    ? "AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
    : '';
  const checkinTenantArgs = checkinsHasTenant ? [effectiveTenant] : [];

  const existingWallet = checkin.customer_id && hasWalletsTable
    ? await db.prepare(
        walletHasTenant
          ? "SELECT id, balance FROM cashback_wallets WHERE customer_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          : 'SELECT id, balance FROM cashback_wallets WHERE customer_id = ? LIMIT 1'
      ).bind(...(walletHasTenant ? [checkin.customer_id, effectiveTenant] : [checkin.customer_id]))
        .first<{ id: string; balance: number }>()
        .catch(() => null)
    : null;

  const custSnapshot = checkin.customer_id && hasCustTable
    ? await db.prepare(
        custHasTenant
          ? "SELECT * FROM customers WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          : 'SELECT * FROM customers WHERE id = ? LIMIT 1'
      ).bind(...(custHasTenant ? [checkin.customer_id, effectiveTenant] : [checkin.customer_id]))
        .first<{
          loyalty_points?: number;
          lifetime_points?: number;
          loyalty_tier?: string | null;
          tier?: string | null;
        }>()
        .catch(() => null)
    : null;

  const existingLoyaltyAccount = checkin.customer_id && hasLaTable
    ? await db.prepare(
        "SELECT id, current_points, lifetime_points FROM loyalty_accounts WHERE customer_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      ).bind(checkin.customer_id, effectiveTenant).first<{
        id: string;
        current_points?: number;
        lifetime_points?: number;
      }>().catch(() => null)
    : null;

  const walletId = existingWallet?.id || makeWalletId();
  const finalBalance = (Number(existingWallet?.balance) || 0) + rewardAmount;
  const txId = `ctx_checkin_${id}`;
  const txDesc = `Check-in reward approved (${id})`;

  const basePoints = Number(existingLoyaltyAccount?.current_points ?? custSnapshot?.loyalty_points ?? 0);
  const baseLifetime = Number(existingLoyaltyAccount?.lifetime_points ?? custSnapshot?.lifetime_points ?? 0);
  const nextPoints = basePoints + pointsEarned;
  const nextLifetime = baseLifetime + pointsEarned;
  const resolveTierFromLifetime = (pts: number): string => {
    if (pts >= 5000) return 'platinum';
    if (pts >= 2000) return 'gold';
    if (pts >= 500) return 'silver';
    return 'bronze';
  };
  const nextTier = pointsEarned > 0
    ? resolveTierFromLifetime(nextLifetime)
    : ((custSnapshot?.loyalty_tier || custSnapshot?.tier || 'bronze').trim() || 'bronze');

  const loyaltyAccountId = existingLoyaltyAccount?.id || `la_${checkin.customer_id}`;
  const ltxId = `ltx_checkin_${id}`;
  const ltxDesc = `Check-in points approved (${id})`;

  const stmts: D1PreparedStatement[] = [];
  const txGuardClause = hasTxTable ? 'AND NOT EXISTS (SELECT 1 FROM cashback_transactions WHERE id = ?)' : '';
  const txGuardArgs = hasTxTable ? [txId] : [];
  const ltxGuardClause = hasLtxTable ? 'AND NOT EXISTS (SELECT 1 FROM loyalty_transactions WHERE id = ?)' : '';
  const ltxGuardArgs = hasLtxTable ? [ltxId] : [];
  const approvedCheckinExists = `EXISTS (SELECT 1 FROM checkins WHERE id = ? AND status = 'approved' ${checkinTenantCond})`;
  const approvedCheckinArgs = [id, ...checkinTenantArgs];

  if (staffId && checkinsHasStaffId) {
    stmts.push(
      db.prepare(
        `UPDATE checkins SET status = ?, staff_id = ? WHERE id = ? AND status = 'pending' ${checkinTenantCond}`
      ).bind('approved', staffId, id, ...checkinTenantArgs)
    );
  } else {
    stmts.push(
      db.prepare(
        `UPDATE checkins SET status = ? WHERE id = ? AND status = 'pending' ${checkinTenantCond}`
      ).bind('approved', id, ...checkinTenantArgs)
    );
  }

  if (rewardAmount > 0 && checkin.customer_id) {
    if (hasWalletsTable) {
      if (!existingWallet) {
        if (walletHasTenant) {
          stmts.push(
            db.prepare(
              `INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at, tenant_id)
               SELECT ?, ?, ?, ?, 0, ?, ?, ?
               WHERE ${approvedCheckinExists} ${txGuardClause}`
            ).bind(walletId, checkin.customer_id, rewardAmount, rewardAmount, now, now, effectiveTenant, ...approvedCheckinArgs, ...txGuardArgs)
          );
        } else {
          stmts.push(
            db.prepare(
              `INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at)
               SELECT ?, ?, ?, ?, 0, ?, ?
               WHERE ${approvedCheckinExists} ${txGuardClause}`
            ).bind(walletId, checkin.customer_id, rewardAmount, rewardAmount, now, now, ...approvedCheckinArgs, ...txGuardArgs)
          );
        }
      } else {
        const walletTenantCond = walletHasTenant ? "AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
        const walletTenantArgs = walletHasTenant ? [effectiveTenant] : [];
        stmts.push(
          db.prepare(
            `UPDATE cashback_wallets SET balance = balance + ?, total_earned = total_earned + ?, updated_at = ?
             WHERE id = ? ${walletTenantCond}
               AND ${approvedCheckinExists} ${txGuardClause}`
          ).bind(rewardAmount, rewardAmount, now, walletId, ...walletTenantArgs, ...approvedCheckinArgs, ...txGuardArgs)
        );
      }
    }

    if (hasCustTable && custHasCashbackBal) {
      const custTenantCond = custHasTenant ? "AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
      const custTenantArgs = custHasTenant ? [effectiveTenant] : [];
      stmts.push(
        db.prepare(
          `UPDATE customers
             SET cashback_balance = COALESCE(cashback_balance, 0) + ?,
                 updated_at = ?
           WHERE id = ? ${custTenantCond}
             AND ${approvedCheckinExists} ${txGuardClause}`
        ).bind(rewardAmount, now, checkin.customer_id, ...custTenantArgs, ...approvedCheckinArgs, ...txGuardArgs)
      );
    }

    if (hasTxTable) {
      const txInsertCols = ['id', 'wallet_id', 'customer_id', 'type', 'amount', 'balance_after', 'description', ...(txHasRefId ? ['reference_id'] : []), ...(txHasTenant ? ['tenant_id'] : []), 'created_at'];
      const txSelectVals = ['?', '?', '?', "'earn'", '?', '?', '?', ...(txHasRefId ? ['?'] : []), ...(txHasTenant ? ['?'] : []), '?'];
      const txBinds: unknown[] = [txId, walletId, checkin.customer_id, rewardAmount, finalBalance, txDesc, ...(txHasRefId ? [id] : []), ...(txHasTenant ? [effectiveTenant] : []), now, ...approvedCheckinArgs, ...txGuardArgs];
      stmts.push(
        db.prepare(
          `INSERT INTO cashback_transactions (${txInsertCols.join(', ')})
           SELECT ${txSelectVals.join(', ')}
           WHERE ${approvedCheckinExists} ${txGuardClause}`
        ).bind(...txBinds)
      );
    }
  }

  if (pointsEarned > 0 && checkin.customer_id) {
    if (hasCustTable) {
      const custTenantCond = custHasTenant ? "AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?" : '';
      const custTenantArgs = custHasTenant ? [effectiveTenant] : [];
      const tierSet = custHasTier ? 'loyalty_tier = ?, tier = ?,' : 'loyalty_tier = ?,';
      const tierArgs = custHasTier ? [nextTier, nextTier] : [nextTier];
      stmts.push(
        db.prepare(
          `UPDATE customers
             SET loyalty_points = COALESCE(loyalty_points, 0) + ?,
                 lifetime_points = COALESCE(lifetime_points, 0) + ?,
                 ${tierSet}
                 updated_at = ?
           WHERE id = ? ${custTenantCond}
             AND ${approvedCheckinExists} ${ltxGuardClause}`
        ).bind(pointsEarned, pointsEarned, ...tierArgs, now, checkin.customer_id, ...custTenantArgs, ...approvedCheckinArgs, ...ltxGuardArgs)
      );
    }

    if (hasLaTable) {
      if (existingLoyaltyAccount) {
        const laSetParts = [
          'current_points = COALESCE(current_points, 0) + ?',
          ...(laHasPointsBalance ? ['points_balance = COALESCE(points_balance, current_points, 0) + ?'] : []),
          'lifetime_points = COALESCE(lifetime_points, 0) + ?',
          'tier = ?',
          ...(laHasLastCheckin ? ['last_checkin_date = ?'] : []),
          'updated_at = ?',
        ];
        const laBinds: unknown[] = [
          pointsEarned,
          ...(laHasPointsBalance ? [pointsEarned] : []),
          pointsEarned,
          nextTier,
          ...(laHasLastCheckin ? [checkinDay] : []),
          now,
          checkin.customer_id,
          effectiveTenant,
          ...approvedCheckinArgs,
          ...ltxGuardArgs,
        ];
        stmts.push(
          db.prepare(
            `UPDATE loyalty_accounts
               SET ${laSetParts.join(', ')}
             WHERE customer_id = ?
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
               AND ${approvedCheckinExists} ${ltxGuardClause}`
          ).bind(...laBinds)
        );
      } else {
        const laColsList = ['id', 'tenant_id', 'customer_id', 'current_points', ...(laHasPointsBalance ? ['points_balance'] : []), 'lifetime_points', 'tier', ...(laHasLastCheckin ? ['last_checkin_date'] : []), 'created_at', 'updated_at'];
        const laValsList = laColsList.map(() => '?');
        const laBinds: unknown[] = [
          loyaltyAccountId,
          effectiveTenant,
          checkin.customer_id,
          nextPoints,
          ...(laHasPointsBalance ? [nextPoints] : []),
          nextLifetime,
          nextTier,
          ...(laHasLastCheckin ? [checkinDay] : []),
          now,
          now,
          ...approvedCheckinArgs,
          ...ltxGuardArgs,
        ];
        stmts.push(
          db.prepare(
            `INSERT INTO loyalty_accounts (${laColsList.join(', ')})
             SELECT ${laValsList.join(', ')}
             WHERE ${approvedCheckinExists} ${ltxGuardClause}`
          ).bind(...laBinds)
        );
      }
    }

    if (hasLtxTable) {
      const ltxColsList = ['id', 'tenant_id', 'account_id', 'customer_id', 'type', 'points', 'balance_after', 'description', ...(ltxHasReason ? ['reason'] : []), 'created_at'];
      const ltxValsList = ['?', '?', '?', '?', "'earn'", '?', '?', '?', ...(ltxHasReason ? ["'checkin'"] : []), '?'];
      stmts.push(
        db.prepare(
          `INSERT INTO loyalty_transactions (${ltxColsList.join(', ')})
           SELECT ${ltxValsList.join(', ')}
           WHERE ${approvedCheckinExists} ${ltxGuardClause}`
        ).bind(ltxId, effectiveTenant, loyaltyAccountId, checkin.customer_id, pointsEarned, nextPoints, ltxDesc, now, ...approvedCheckinArgs, ...ltxGuardArgs)
      );
    }
  }

  let approveChanges: number | undefined;
  if (typeof db.batch === 'function') {
    const batchResults = await db.batch(stmts);
    approveChanges = (batchResults[0] as { meta?: { changes?: number } } | undefined)?.meta?.changes;
  } else {
    const firstRes = await stmts[0].run();
    approveChanges = (firstRes as { meta?: { changes?: number } } | undefined)?.meta?.changes;
    if (approveChanges !== 0) {
      for (let i = 1; i < stmts.length; i++) {
        await stmts[i].run();
      }
    }
  }
  if (approveChanges === 0) {
    return c.json({ success: false, error: 'Already processed' }, 409);
  }

  const row = await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(id).first<CheckinRecord>();
  return c.json({ success: true, data: row });
};

checkinRouter.patch('/:id/approve', staffAuthMiddleware(CHECKIN_APPROVE_ROLES), handleApproveCheckin);
checkinRouter.post('/:id/approve', staffAuthMiddleware(CHECKIN_APPROVE_ROLES), handleApproveCheckin);

// PATCH/POST /api/checkin/:id/reject — manager/supervisor rejects check-in
const handleRejectCheckin = async(c: import('hono').Context<{ Bindings: Env }>) => {
  const db = c.env.AURA_DB;
  const id = c.req.param('id');
  const tenantId = getTenantId(c as unknown as Parameters<typeof getTenantId>[0]);
  const user = c.get('user') as { id?: string; sub?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (user && (!user.role || !CHECKIN_APPROVE_ROLES.includes(String(user.role).toLowerCase()))) {
    return c.json({ success: false, error: 'Insufficient permissions' }, 403);
  }
  if (hasStaffTenantMismatch(c, user, tenantId)) {
    return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
  }
  const staffId = user?.id || user?.sub || null;

  const checkin = await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(id).first<CheckinRecord>();
  if (!checkin) {
    return c.json({ success: false, error: 'Checkin not found' }, 404);
  }
  if ('tenant_id' in (checkin as unknown as Record<string, unknown>) && !matchesTenantRow(checkin, tenantId)) {
    return c.json({ success: false, error: 'Checkin not found' }, 404);
  }
  const rawCheckinTenant = String((checkin as unknown as Record<string, unknown>).tenant_id ?? '').trim();
  let effectiveTenant = rawCheckinTenant
    ? rawCheckinTenant
    : (tenantId && tenantId !== '*' ? tenantId : 'default');
  try {
    const custRow = await db.prepare('SELECT id, tenant_id FROM customers WHERE id = ?').bind(checkin.customer_id).first<{ id: string; tenant_id?: string | null }>();
    if (!rawCheckinTenant && tenantId === '*' && custRow?.tenant_id) {
      const derivedTenant = String(custRow.tenant_id).trim();
      if (derivedTenant && derivedTenant !== '*' && derivedTenant.toLowerCase() !== 'hq') {
        effectiveTenant = derivedTenant;
      }
    }
    if (custRow ? !matchesTenantRow(custRow, tenantId) : (tenantId !== 'default' && tenantId !== '*' && !('tenant_id' in (checkin as unknown as Record<string, unknown>)))) {
      return c.json({ success: false, error: 'Checkin not found' }, 404);
    }
  } catch {
    if (tenantId !== 'default' && tenantId !== '*' && !('tenant_id' in (checkin as unknown as Record<string, unknown>))) {
      return c.json({ success: false, error: 'Checkin not found' }, 404);
    }
  }
  if (checkin.status !== 'pending') {
    return c.json({ success: false, error: `Already ${checkin.status}` }, 400);
  }

  let updateRes: unknown;
  if (staffId) {
    try {
      updateRes = await db.prepare("UPDATE checkins SET status = ?, staff_id = ? WHERE id = ? AND status = 'pending' AND (COALESCE(tenant_id, 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4)").bind('rejected', staffId, id, effectiveTenant).run();
    } catch {
      if (effectiveTenant === 'default') {
        try {
          updateRes = await db.prepare("UPDATE checkins SET status = ?, staff_id = ? WHERE id = ? AND status = 'pending'").bind('rejected', staffId, id).run();
        } catch {
          updateRes = await db.prepare("UPDATE checkins SET status = ? WHERE id = ? AND status = 'pending'").bind('rejected', id).run();
        }
      } else {
        updateRes = { meta: { changes: 0 } };
      }
    }
  } else {
    try {
      updateRes = await db.prepare("UPDATE checkins SET status = ? WHERE id = ? AND status = 'pending' AND (COALESCE(tenant_id, 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?3)").bind('rejected', id, effectiveTenant).run();
    } catch {
      if (effectiveTenant === 'default') {
        updateRes = await db.prepare("UPDATE checkins SET status = ? WHERE id = ? AND status = 'pending'").bind('rejected', id).run();
      } else {
        updateRes = { meta: { changes: 0 } };
      }
    }
  }
  const changes = (updateRes as { meta?: { changes?: number } })?.meta?.changes ?? 1;
  if (changes === 0) {
    return c.json({ success: false, error: 'Already processed' }, 409);
  }

  const row = await db.prepare('SELECT * FROM checkins WHERE id = ?').bind(id).first<CheckinRecord>();
  return c.json({ success: true, data: row });
};

checkinRouter.patch('/:id/reject', staffAuthMiddleware(CHECKIN_APPROVE_ROLES), handleRejectCheckin);
checkinRouter.post('/:id/reject', staffAuthMiddleware(CHECKIN_APPROVE_ROLES), handleRejectCheckin);

// GET /api/checkin — list checkins (filterable)
checkinRouter.get(
  '/',
  staffAuthMiddleware(CHECKIN_VIEW_ROLES),
  async(c) => {
  const db = c.env.AURA_DB;
  const user = c.get('user' as never) as { id?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (user && (!user.role || !CHECKIN_VIEW_ROLES.includes(String(user.role).toLowerCase()))) {
    return c.json({ success: false, error: 'Insufficient permissions' }, 403);
  }
  const tenantId = getTenantId(c as unknown as Parameters<typeof getTenantId>[0]);
  if (hasStaffTenantMismatch(c, user, tenantId)) {
    return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
  }
  const status = c.req.query('status');
  const date = c.req.query('date');
  const customerId = c.req.query('customer_id');

  const params: unknown[] = [];
  let filterClauses = '';

  if (status) {
    filterClauses += ' AND status = ?'; params.push(status);
  }
  if (date) {
    filterClauses += ' AND checkin_date = ?'; params.push(date);
  }
  if (customerId) {
    filterClauses += ' AND customer_id = ?'; params.push(customerId);
  }

  let rows: Array<CheckinRecord & { customer_phone?: string; phone?: string; customer_tenant_id?: string | null }> = [];
  const joinFilter = filterClauses.replace(/\bstatus\b/g, 'ci.status').replace(/\bcheckin_date\b/g, 'ci.checkin_date').replace(/\bcustomer_id\b/g, 'ci.customer_id');
  const tenantJoinClause =
    tenantId !== '*'
      ? " AND COALESCE(NULLIF(TRIM(COALESCE(c.tenant_id, ci.tenant_id)), ''), 'default') = ?"
      : '';
  const tenantJoinParams = tenantId !== '*' ? [...params, tenantId] : params;
  try {
    const query = `SELECT ci.*, c.phone as customer_phone, c.tenant_id as customer_tenant_id FROM checkins ci LEFT JOIN customers c ON c.id = ci.customer_id WHERE 1=1${joinFilter}${tenantJoinClause} ORDER BY ci.created_at DESC LIMIT 200`;
    const { results } = await db.prepare(query).bind(...tenantJoinParams).all<any>();
    rows = results || [];
  } catch {
    try {
      const custTenantClause = tenantId !== '*' ? " AND COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default') = ?" : '';
      const query = `SELECT ci.*, c.phone as customer_phone, c.tenant_id as customer_tenant_id FROM checkins ci LEFT JOIN customers c ON c.id = ci.customer_id WHERE 1=1${joinFilter}${custTenantClause} ORDER BY ci.created_at DESC LIMIT 200`;
      const { results } = await db.prepare(query).bind(...tenantJoinParams).all<any>();
      rows = results || [];
    } catch {
      try {
        const query = `SELECT ci.*, c.phone as customer_phone FROM checkins ci LEFT JOIN customers c ON c.id = ci.customer_id WHERE 1=1${joinFilter} ORDER BY ci.created_at DESC LIMIT 200`;
        const { results } = await db.prepare(query).bind(...params).all<any>();
        rows = results || [];
      } catch {
        try {
          const fallbackQuery = `SELECT * FROM checkins WHERE 1=1${filterClauses} ORDER BY created_at DESC LIMIT 200`;
          const { results } = await db.prepare(fallbackQuery).bind(...params).all<any>();
          rows = results || [];
        } catch {
          rows = [];
        }
      }
    }
  }

  rows = rows.filter((r) => matchesTenantRow(r, tenantId)).slice(0, 100);

  const canViewPhone = Boolean(user?.role && CHECKIN_UNMASKED_PHONE_ROLES.includes(String(user.role).toLowerCase()));
  const checkins = rows.map((r) => {
    const rawPhone = r.customer_phone || r.phone || '';
    const maskedPhone = rawPhone ? null : (r.customer_phone ?? null);
    return {
      ...r,
      customer_phone: canViewPhone ? (r.customer_phone ?? r.phone ?? null) : maskedPhone,
      ...('phone' in r && !canViewPhone ? { phone: null } : {}),
      memberId: r.customer_id,
      memberName: r.customer_name || 'Khách hàng',
      memberPhone: canViewPhone
        ? (rawPhone || '—')
        : (rawPhone ? `***${String(rawPhone).slice(-3)}` : '—'),
      submittedAt: r.checkin_time || r.created_at,
    };
  });
  return c.json({ success: true, data: checkins, checkins });
});
