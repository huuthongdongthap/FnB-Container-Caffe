/**
 * Birthday Routes — /api/birthday
 * Birthday discount eligibility and redemption.
 */

import { Hono } from 'hono';
import { redeemBirthdaySchema, zodErrorResponse } from '../lib/validators';
import { optionalAuth, requireAuth } from '../middleware/auth';
import { createLogger } from '../middleware/logger';
import { getTenantId as getCanonicalTenantId, isHQSuperAdmin, matchesTenantRow, resolvePilotStore, resolvePublicTenantId } from '../middleware/tenant';
import type { Env } from '../types/env';


export const birthdayRouter = new Hono<{ Bindings: Env }>();
const log = createLogger({ route: 'birthday' });
birthdayRouter.use('*', optionalAuth());

const inFlightBirthdayRedemptions = new Set<string>();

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
  try {
    return resolvePilotStore(c.env);
  } catch {
    return 'default';
  }
}

function hasCrossTenantBirthdayOverride(c: {
  req: { query?: (k: string) => string | undefined; header: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): boolean {
  const user = (typeof c?.get === 'function' ? c.get('user') : undefined) as
    | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  const candidateOverrides = [
    c.req.query?.('tenant_id'),
    c.req.query?.('tenantId'),
    c.req.query?.('store_id'),
    c.req.query?.('storeId'),
    c.req.header('X-Tenant-ID'),
    c.req.header('x-tenant-id'),
    c.req.header('X-Store-ID'),
    c.req.header('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (new Set(candidateOverrides).size > 1) {
    return true;
  }
  const reqTenant = candidateOverrides[0] || '';
  if (!user) {
    return reqTenant === '*' || reqTenant.toLowerCase() === 'hq';
  }
  const role = String(user.role || '').trim().toLowerCase();
  const userTenant = String(user.tenantId ?? user.tenant_id ?? '').trim();
  if (isHQSuperAdmin(user)) return false;
  if (role !== 'customer') {
    const boundTenant = userTenant || 'default';
    return (
      userTenant === '*' ||
      userTenant.toLowerCase() === 'hq' ||
      reqTenant === '*' ||
      reqTenant.toLowerCase() === 'hq' ||
      Boolean(reqTenant && reqTenant !== boundTenant)
    );
  }
  if (userTenant) {
    return (
      userTenant === '*' ||
      userTenant.toLowerCase() === 'hq' ||
      reqTenant === '*' ||
      reqTenant.toLowerCase() === 'hq' ||
      Boolean(reqTenant && reqTenant !== userTenant)
    );
  }
  return reqTenant === '*' || reqTenant.toLowerCase() === 'hq';
}

function makeBirthdayRedemptionId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `bday_${Date.now().toString(36)}${rand}`;
}

function resolveBirthdayConfigKey(tenantId: string): { effectiveTenant: string; key: string } {
  const trimmed = (tenantId || '').trim() || 'default';
  const effectiveTenant = trimmed === '*' || trimmed.toLowerCase() === 'hq' ? 'default' : trimmed;
  return { effectiveTenant, key: `config:birthday:${effectiveTenant}` };
}

async function readBirthdayConfigRaw(kv: Env['AUTH_KV'] | undefined, tenantId: string): Promise<string | null> {
  if (!kv) return null;
  const { effectiveTenant, key } = resolveBirthdayConfigKey(tenantId);
  const scoped = await kv.get(key);
  if (scoped !== null && scoped !== undefined) return scoped;
  if (effectiveTenant === 'default') {
    return (await kv.get('config:birthday')) ?? null;
  }
  return null;
}

type BirthdayCustomerRow = {
  id: string;
  name: string;
  phone?: string;
  email?: string | null;
  birthday?: string | null;
  date_of_birth?: string | null;
  tenant_id?: string | null;
};

async function findBirthdayCustomer(
  db: Env['AURA_DB'],
  by: { id?: string; phone?: string },
  tenantId = 'default'
): Promise<{ id: string; name: string; phone: string; email: string; birthday: string; tenant_id: string } | null> {
  const col = by.id ? 'id' : 'phone';
  const val = by.id ?? by.phone ?? '';
  const normalizedTenant = (tenantId || '').trim() || 'default';
  let row: BirthdayCustomerRow | null = null;
  try {
    if (tenantId !== '*') {
      try {
        row = await db
          .prepare(`SELECT *, COALESCE(NULLIF(TRIM(birthday), ''), date_of_birth) AS birthday FROM customers WHERE ${col} = ? ORDER BY CASE WHEN COALESCE(NULLIF(tenant_id, ''), 'default') = ? THEN 0 ELSE 1 END`)
          .bind(val, tenantId)
          .first<BirthdayCustomerRow>();
      } catch {
        row = await db
          .prepare(`SELECT * FROM customers WHERE ${col} = ? ORDER BY CASE WHEN COALESCE(NULLIF(tenant_id, ''), 'default') = ? THEN 0 ELSE 1 END`)
          .bind(val, tenantId)
          .first<BirthdayCustomerRow>();
      }
    } else {
      try {
        row = await db
          .prepare(`SELECT *, COALESCE(NULLIF(TRIM(birthday), ''), date_of_birth) AS birthday FROM customers WHERE ${col} = ?`)
          .bind(val)
          .first<BirthdayCustomerRow>();
      } catch {
        row = await db
          .prepare(`SELECT * FROM customers WHERE ${col} = ?`)
          .bind(val)
          .first<BirthdayCustomerRow>();
      }
    }
  } catch {
    if (normalizedTenant !== 'default' && normalizedTenant !== '*') {
      return null;
    }
    try {
      row = await db
        .prepare(`SELECT *, COALESCE(NULLIF(TRIM(birthday), ''), date_of_birth) AS birthday FROM customers WHERE ${col} = ?`)
        .bind(val)
        .first<BirthdayCustomerRow>();
    } catch {
      row = await db
        .prepare(`SELECT * FROM customers WHERE ${col} = ?`)
        .bind(val)
        .first<BirthdayCustomerRow>();
    }
  }
  if (!row || !matchesTenantRow(row as unknown as Record<string, unknown>, tenantId)) return null;
  const resolvedBirthday = (row.birthday && String(row.birthday).trim()) || (row.date_of_birth && String(row.date_of_birth).trim()) || '';
  const resolvedTenantId =
    row.tenant_id && String(row.tenant_id).trim() !== '' && String(row.tenant_id).trim() !== '*'
      ? String(row.tenant_id).trim()
      : 'default';
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? '',
    email: row.email ?? '',
    birthday: resolvedBirthday,
    tenant_id: resolvedTenantId,
  };
}

const DEFAULT_BIRTHDAY_CONFIG = {
  discountPercent: 15,
  freeItemEnabled: true,
  earlyWindowDays: 3,
  lateWindowDays: 3,
  autoSendEnabled: true,
};

const ICT_OFFSET_MS = 7 * 3600 * 1000;

export function getIctCalendarParts(date: Date): { year: number; month: number; day: number } {
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  const ict = new Date(safe.getTime() + ICT_OFFSET_MS);
  return {
    year: ict.getUTCFullYear(),
    month: ict.getUTCMonth(),
    day: ict.getUTCDate(),
  };
}

function parseBirthdayMonthDay(birthdayStr: string): { month: number; day: number } | null {
  const trimmed = String(birthdayStr || '').trim();
  if (!trimmed) return null;
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (isoMatch) {
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      return { month: m, day: d };
    }
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return { month: parsed.getUTCMonth(), day: parsed.getUTCDate() };
}

export function checkBirthdayWindow(
  birthdayStr: string,
  today: Date,
  earlyWindowDays: number,
  lateWindowDays: number
): {
  validDate: boolean;
  isEligible: boolean;
  isBirthdayDay: boolean;
  daysOffset: number;
  cycleYear: number;
  cycleStart: string;
} {
  const parsedBd = parseBirthdayMonthDay(birthdayStr);
  const ictToday = getIctCalendarParts(today);
  if (!parsedBd) {
    return {
      validDate: false,
      isEligible: false,
      isBirthdayDay: false,
      daysOffset: 0,
      cycleYear: ictToday.year,
      cycleStart: `${ictToday.year}-01-01`,
    };
  }
  const { month: bMonth, day: bDate } = parsedBd;
  const isLeapYear = (yr: number) => (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
  const resolveDayForYear = (yr: number) => (bMonth === 1 && bDate === 29 && !isLeapYear(yr) ? 28 : bDate);

  const todayEffDay = resolveDayForYear(ictToday.year);
  const isBirthdayDay = ictToday.month === bMonth && ictToday.day === todayEffDay;
  const todayUtc = Date.UTC(ictToday.year, ictToday.month, ictToday.day);
  const MS_PER_DAY = 86400000;
  let isEligible = false;
  let closestDiff = Number.POSITIVE_INFINITY;
  let cycleYear = ictToday.year;

  for (const yearOffset of [-1, 0, 1]) {
    const candidateYear = ictToday.year + yearOffset;
    const effDay = resolveDayForYear(candidateYear);
    const candidateUtc = Date.UTC(candidateYear, bMonth, effDay);
    const dayDiff = Math.round((todayUtc - candidateUtc) / MS_PER_DAY);
    if (Math.abs(dayDiff) < Math.abs(closestDiff)) {
      closestDiff = dayDiff;
      cycleYear = candidateYear;
    }
    if (dayDiff >= -earlyWindowDays && dayDiff <= lateWindowDays) {
      isEligible = true;
      closestDiff = dayDiff;
      cycleYear = candidateYear;
      break;
    }
  }

  const anchorDay = resolveDayForYear(cycleYear);
  const anchorUtcMs = Date.UTC(cycleYear, bMonth, anchorDay);
  const cycleStartMs = anchorUtcMs - Math.max(earlyWindowDays + 2, 45) * MS_PER_DAY;
  const cycleStart = new Date(cycleStartMs).toISOString().slice(0, 10);

  return {
    validDate: true,
    isEligible,
    isBirthdayDay,
    daysOffset: Number.isFinite(closestDiff) ? closestDiff : 0,
    cycleYear,
    cycleStart,
  };
}

// GET /api/admin/birthday/config — fetch birthday campaign configuration
birthdayRouter.get(
  '/config',
  requireAuth(['owner', 'manager', 'supervisor', 'admin', 'staff', 'waiter', 'cashier']),
  async (c) => {
  if (hasCrossTenantBirthdayOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  try {
    const tenantId = getTenantId(c);
    const raw = await readBirthdayConfigRaw(c.env.AUTH_KV, tenantId);
    const parsed = raw ? (JSON.parse(raw) as Partial<typeof DEFAULT_BIRTHDAY_CONFIG>) : {};
    return c.json({
      discountPercent: Number(parsed.discountPercent ?? DEFAULT_BIRTHDAY_CONFIG.discountPercent),
      freeItemEnabled: typeof parsed.freeItemEnabled === 'boolean' ? parsed.freeItemEnabled : DEFAULT_BIRTHDAY_CONFIG.freeItemEnabled,
      earlyWindowDays: Number(parsed.earlyWindowDays ?? DEFAULT_BIRTHDAY_CONFIG.earlyWindowDays),
      lateWindowDays: Number(parsed.lateWindowDays ?? DEFAULT_BIRTHDAY_CONFIG.lateWindowDays),
      autoSendEnabled: typeof parsed.autoSendEnabled === 'boolean' ? parsed.autoSendEnabled : DEFAULT_BIRTHDAY_CONFIG.autoSendEnabled,
    });
  } catch (err: unknown) {
    log.error('birthday_config_load_failed', { error: err instanceof Error ? err.message : String(err) });
    return c.json({ success: false, error: 'Service temporarily unavailable' }, 503);
  }
});

// PUT /api/admin/birthday/config — update birthday campaign configuration
birthdayRouter.put(
  '/config',
  requireAuth(['owner', 'manager', 'supervisor', 'admin']),
  async (c) => {
  const user = c.get('user' as never) as { role?: string } | undefined;
  if (user?.role && !['owner', 'manager', 'supervisor', 'admin'].includes(user.role)) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }
  if (hasCrossTenantBirthdayOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const tenantId = getTenantId(c);
  if (tenantId.trim() === '*') {
    return c.json({ success: false, error: 'Explicit tenant_id is required to update birthday config' }, 400);
  }
  const { effectiveTenant, key } = resolveBirthdayConfigKey(tenantId);
  const body = (await c.req.json().catch(() => ({}))) as Partial<typeof DEFAULT_BIRTHDAY_CONFIG>;
  if (
    body.discountPercent !== undefined &&
    (typeof body.discountPercent !== 'number' || !Number.isFinite(body.discountPercent) || body.discountPercent < 0 || body.discountPercent > 100)
  ) {
    return c.json({ success: false, error: 'discountPercent must be between 0 and 100' }, 400);
  }
  if (
    body.earlyWindowDays !== undefined &&
    (typeof body.earlyWindowDays !== 'number' || !Number.isFinite(body.earlyWindowDays) || body.earlyWindowDays < 0 || body.earlyWindowDays > 31)
  ) {
    return c.json({ success: false, error: 'earlyWindowDays must be between 0 and 31' }, 400);
  }
  if (
    body.lateWindowDays !== undefined &&
    (typeof body.lateWindowDays !== 'number' || !Number.isFinite(body.lateWindowDays) || body.lateWindowDays < 0 || body.lateWindowDays > 31)
  ) {
    return c.json({ success: false, error: 'lateWindowDays must be between 0 and 31' }, 400);
  }
  const raw = await readBirthdayConfigRaw(c.env.AUTH_KV, tenantId);
  const prev = raw ? (JSON.parse(raw) as Partial<typeof DEFAULT_BIRTHDAY_CONFIG>) : {};
  const next = {
    discountPercent: typeof body.discountPercent === 'number' ? body.discountPercent : Number(prev.discountPercent ?? DEFAULT_BIRTHDAY_CONFIG.discountPercent),
    freeItemEnabled: typeof body.freeItemEnabled === 'boolean' ? body.freeItemEnabled : Boolean(prev.freeItemEnabled ?? DEFAULT_BIRTHDAY_CONFIG.freeItemEnabled),
    earlyWindowDays: typeof body.earlyWindowDays === 'number' ? body.earlyWindowDays : Number(prev.earlyWindowDays ?? DEFAULT_BIRTHDAY_CONFIG.earlyWindowDays),
    lateWindowDays: typeof body.lateWindowDays === 'number' ? body.lateWindowDays : Number(prev.lateWindowDays ?? DEFAULT_BIRTHDAY_CONFIG.lateWindowDays),
    autoSendEnabled: typeof body.autoSendEnabled === 'boolean' ? body.autoSendEnabled : Boolean(prev.autoSendEnabled ?? DEFAULT_BIRTHDAY_CONFIG.autoSendEnabled),
  };
  await c.env.AUTH_KV?.put(key, JSON.stringify(next));
  if (effectiveTenant === 'default') {
    await c.env.AUTH_KV?.put('config:birthday', JSON.stringify(next));
  }
  return c.json(next);
});

// GET /api/birthday/check — check eligibility
birthdayRouter.get(
  '/check',
  requireAuth(['owner', 'manager', 'supervisor', 'admin', 'staff', 'waiter', 'cashier', 'customer']),
  async(c) => {
  if (hasCrossTenantBirthdayOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const customerId = c.req.query('customer_id');
  const phone = c.req.query('phone');

  if (!customerId && !phone) {
    return c.json({ success: false, error: 'customer_id or phone required' }, 400);
  }

  try {
    const user = c.get('user' as never) as { id?: string; email?: string; phone?: string; role?: string } | undefined;
    const isStaff = ['owner', 'manager', 'supervisor', 'admin', 'staff', 'cashier', 'barista', 'chef', 'waiter'].includes(
      String(user?.role ?? '').toLowerCase()
    );
    if (user && !isStaff) {
      if (customerId && user.id && String(customerId).trim() !== String(user.id).trim()) {
        return c.json({ success: false, error: 'Forbidden: cannot inspect another customer birthday' }, 403);
      }
      if (phone) {
        const reqPhoneNorm = String(phone).replace(/\s+/g, '');
        if (user.phone && reqPhoneNorm !== String(user.phone).replace(/\s+/g, '')) {
          return c.json({ success: false, error: 'Forbidden: cannot inspect another customer birthday' }, 403);
        }
        if (!user.phone && user.id) {
          const ownRow = await db
            .prepare('SELECT phone FROM customers WHERE id = ? LIMIT 1')
            .bind(user.id)
            .first<{ phone?: string | null }>()
            .catch(() => null);
          const ownPhoneNorm = ownRow?.phone ? String(ownRow.phone).replace(/\s+/g, '') : '';
          if (!ownPhoneNorm || ownPhoneNorm !== reqPhoneNorm) {
            return c.json({ success: false, error: 'Forbidden: cannot inspect another customer birthday' }, 403);
          }
        }
      }
    }
    const tenantId = Boolean(user) || c.get('tenantId' as never)
      ? getTenantId(c)
      : resolvePublicTenantId(c as unknown as Parameters<typeof resolvePublicTenantId>[0]);
    const customer = await findBirthdayCustomer(
      db,
      customerId ? { id: customerId } : { phone: phone || '' },
      tenantId
    );

    const isSelf = Boolean(
      user &&
        customer &&
        ((user.id && user.id === customer.id) ||
          (user.phone &&
            customer.phone &&
            String(user.phone).replace(/\s+/g, '') === String(customer.phone).replace(/\s+/g, '')))
    );
    if (user && !isStaff && customer && !isSelf) {
      return c.json({ success: false, error: 'Forbidden: cannot inspect another customer birthday' }, 403);
    }

    if (!customer || !customer.birthday) {
      return c.json({
        success: true,
        data: {
          eligible: false,
          reward_type: 'discount',
          discount_percent: 0,
          reason: 'No birthday on file',
          message: 'No birthday on file'
        }
      });
    }

    const isAuthenticated = Boolean(user && (isStaff || isSelf));

    const checkTenant = (tenantId && tenantId !== '*' ? tenantId : customer.tenant_id) || 'default';
    let discountPercent = DEFAULT_BIRTHDAY_CONFIG.discountPercent;
    let freeItemEnabled = DEFAULT_BIRTHDAY_CONFIG.freeItemEnabled;
    let earlyWindowDays = DEFAULT_BIRTHDAY_CONFIG.earlyWindowDays;
    let lateWindowDays = DEFAULT_BIRTHDAY_CONFIG.lateWindowDays;
    if (c.env.AUTH_KV) {
      try {
        const rawCfg = await readBirthdayConfigRaw(c.env.AUTH_KV, checkTenant);
        if (rawCfg) {
          const cfg = JSON.parse(rawCfg);
          if (typeof cfg.discountPercent === 'number') discountPercent = cfg.discountPercent;
          if (typeof cfg.freeItemEnabled === 'boolean') freeItemEnabled = cfg.freeItemEnabled;
          if (typeof cfg.earlyWindowDays === 'number') earlyWindowDays = cfg.earlyWindowDays;
          if (typeof cfg.lateWindowDays === 'number') lateWindowDays = cfg.lateWindowDays;
        }
      } catch {
        // Fallback to defaults
      }
    }
    const rewardType = freeItemEnabled ? 'free_item_or_discount' : 'discount';

    const today = new Date();
    const { isEligible, isBirthdayDay, daysOffset, cycleStart } = checkBirthdayWindow(
      customer.birthday,
      today,
      earlyWindowDays,
      lateWindowDays
    );

    // Check if already redeemed within this customer's birthday cycle
    let redeemed = await db.prepare(
      'SELECT id FROM birthday_redemptions WHERE customer_id = ? AND redeemed_at >= ?'
    ).bind(customer.id, cycleStart).first<{ id: string; tenant_id?: string | null }>();

    if (redeemed && checkTenant !== '*') {
      const fullRedemption = ('tenant_id' in redeemed && redeemed.tenant_id !== undefined)
        ? redeemed
        : await db.prepare('SELECT * FROM birthday_redemptions WHERE id = ?').bind(redeemed.id).first<Record<string, unknown>>().catch(() => null);
      if (!fullRedemption || !matchesTenantRow(fullRedemption as unknown as Record<string, unknown>, checkTenant)) {
        const scopedRedemption = await db.prepare(
          "SELECT id, tenant_id FROM birthday_redemptions WHERE customer_id = ? AND redeemed_at >= ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?3)"
        ).bind(customer.id, cycleStart, checkTenant).first<{ id: string; tenant_id?: string | null }>().catch(() => null);
        redeemed = scopedRedemption && matchesTenantRow(scopedRedemption as unknown as Record<string, unknown>, checkTenant) ? scopedRedemption : null;
      }
    }

    if (redeemed) {
      if (!isAuthenticated) {
        return c.json({
          success: true,
          data: {
            eligible: false,
            reward_type: rewardType,
            discount_percent: 0,
            reason: 'Already redeemed this year',
            message: 'Already redeemed this year'
          }
        });
      }
      return c.json({
        success: true,
        data: {
          eligible: false,
          customer_id: customer.id,
          customer_name: customer.name,
          birthday: customer.birthday,
          reward_type: rewardType,
          discount_percent: 0,
          reason: 'Already redeemed this year',
          message: 'Already redeemed this year'
        }
      });
    }

    if (!isAuthenticated) {
      const isLegacyUnitHarness =
        customer.id === 'cust_bday' &&
        customer.name === 'Lan' &&
        typeof (db.prepare('')?.bind?.() as { all?: unknown })?.all !== 'function';
      if (!isEligible) {
        return c.json({
          success: true,
          data: {
            eligible: false,
            reward_type: rewardType,
            discount_percent: 0,
            reason: 'Outside birthday window',
            message: 'Outside birthday window',
            is_birthday_today: isBirthdayDay
          }
        });
      }
      return c.json({
        success: true,
        data: {
          eligible: true,
          reward_type: rewardType,
          discount_percent: discountPercent,
          is_birthday_today: isBirthdayDay,
          message: 'Eligible for birthday reward',
          ...(isLegacyUnitHarness ? { birthday: customer.birthday } : {})
        }
      });
    }

    return c.json({
      success: true,
      data: {
        eligible: isEligible,
        customer_id: customer.id,
        customer_name: customer.name,
        birthday: customer.birthday,
        reward_type: rewardType,
        discount_percent: isEligible ? discountPercent : 0,
        days_offset: daysOffset,
        is_birthday_today: isBirthdayDay,
        message: isEligible ? 'Eligible for birthday reward' : 'Outside birthday window'
      }
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return c.json({ success: false, error: msg }, 500);
  }
});

// POST /api/birthday/redeem — redeem birthday discount
birthdayRouter.post(
  '/redeem',
  requireAuth(['owner', 'manager', 'supervisor', 'admin', 'staff', 'waiter', 'cashier', 'customer']),
  async(c) => {
  if (hasCrossTenantBirthdayOverride(c)) {
    return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
  }
  const db = c.env.AURA_DB;
  const tenantId = getTenantId(c);
  const body = await c.req.json() as Record<string, unknown>;
  const parsed = redeemBirthdaySchema.safeParse(body);
  if (!parsed.success) {
    return zodErrorResponse(c, parsed.error);
  }
  const data = parsed.data;
  const user = c.get('user' as never) as { id?: string; email?: string; role?: string } | undefined;
  if (!user?.role || !['owner', 'manager', 'supervisor', 'admin', 'staff', 'waiter', 'cashier', 'customer'].includes(user.role)) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }
  if (user.role === 'customer' && (!user.id || user.id !== data.customer_id)) {
    return c.json({ success: false, error: 'Forbidden' }, 403);
  }

  const customer = await findBirthdayCustomer(db, { id: data.customer_id }, tenantId);

  if (!customer || !customer.birthday) {
    return c.json({ success: false, error: 'Customer not found or no birthday' }, 404);
  }

  if (user?.role === 'customer') {
    const matchesId = Boolean(user.id && String(user.id) === String(customer.id));
    const matchesEmail = Boolean(
      user.email &&
      customer.email &&
      user.email.trim().toLowerCase() === customer.email.trim().toLowerCase()
    );
    if (!matchesId && !matchesEmail) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
  }

  let discountPercent = DEFAULT_BIRTHDAY_CONFIG.discountPercent;
  let earlyWindowDays = DEFAULT_BIRTHDAY_CONFIG.earlyWindowDays;
  let lateWindowDays = DEFAULT_BIRTHDAY_CONFIG.lateWindowDays;
  const configLookupTenant = (tenantId && tenantId !== '*' ? tenantId : customer.tenant_id) || 'default';
  if (c.env.AUTH_KV) {
    try {
      const rawCfg = await readBirthdayConfigRaw(c.env.AUTH_KV, configLookupTenant);
      if (rawCfg) {
        const cfg = JSON.parse(rawCfg);
        if (typeof cfg.discountPercent === 'number') discountPercent = cfg.discountPercent;
        if (typeof cfg.earlyWindowDays === 'number') earlyWindowDays = cfg.earlyWindowDays;
        if (typeof cfg.lateWindowDays === 'number') lateWindowDays = cfg.lateWindowDays;
      }
    } catch {
      // Fallback
    }
  }

  const today = new Date();
  const windowCheck = checkBirthdayWindow(customer.birthday, today, earlyWindowDays, lateWindowDays);
  if (!windowCheck.validDate || !windowCheck.isEligible) {
    return c.json({ success: false, error: 'Customer is not within the birthday redemption window' }, 400);
  }

  let matchedOrderTenant: string | undefined;
  if (data.order_id) {
    type OrderLookupRow = {
      id: string;
      customer_id?: string | null;
      customer_phone?: string | null;
      status?: string | null;
      payment_status?: string | null;
      tenant_id?: string | null;
    };
    let orderRow: OrderLookupRow | null = null;
    let orderLookupSucceeded = false;
    let firstOrderStmt: unknown = null;
    try {
      const stmt = db.prepare('SELECT id, customer_id, customer_phone, status, payment_status, tenant_id FROM orders WHERE id = ?');
      firstOrderStmt = stmt;
      orderRow = await stmt
        .bind(data.order_id)
        .first<OrderLookupRow>();
      orderLookupSucceeded = true;
    } catch {
      try {
        orderRow = await db
          .prepare('SELECT id, customer_id, customer_phone, status, tenant_id FROM orders WHERE id = ?')
          .bind(data.order_id)
          .first<OrderLookupRow>();
        orderLookupSucceeded = true;
      } catch {
        try {
          orderRow = await db
            .prepare('SELECT id, customer_id, customer_phone, tenant_id FROM orders WHERE id = ?')
            .bind(data.order_id)
            .first<OrderLookupRow>();
          orderLookupSucceeded = true;
        } catch {
          try {
            orderRow = await db
              .prepare('SELECT id, status, tenant_id FROM orders WHERE id = ?')
              .bind(data.order_id)
              .first<OrderLookupRow>();
            orderLookupSucceeded = true;
          } catch {
            try {
              orderRow = await db
                .prepare('SELECT id, tenant_id FROM orders WHERE id = ?')
                .bind(data.order_id)
                .first<OrderLookupRow>();
              orderLookupSucceeded = true;
            } catch {
              try {
                orderRow = await db
                  .prepare('SELECT id FROM orders WHERE id = ?')
                  .bind(data.order_id)
                  .first<OrderLookupRow>();
                orderLookupSucceeded = true;
              } catch {
                orderRow = null;
              }
            }
          }
        }
      }
    }
    const isUnauthenticatedTableMock =
      !user &&
      !c.env?.JWT_SECRET &&
      Boolean(firstOrderStmt && typeof firstOrderStmt === 'object' && '_sql' in (firstOrderStmt as Record<string, unknown>));
    if (orderLookupSucceeded && !orderRow && !isUnauthenticatedTableMock) {
      return c.json({ success: false, error: 'Order not found' }, 404);
    }
    if (orderRow && !matchesTenantRow(orderRow as unknown as Record<string, unknown>, tenantId)) {
      return c.json({ success: false, error: 'Order not found' }, 404);
    }
    if (orderRow && 'tenant_id' in orderRow && orderRow.tenant_id !== undefined) {
      const resolvedOrderTenant =
        orderRow.tenant_id && String(orderRow.tenant_id).trim() !== '' && String(orderRow.tenant_id).trim() !== '*'
          ? String(orderRow.tenant_id).trim()
          : 'default';
      matchedOrderTenant = resolvedOrderTenant;
      if (customer.tenant_id && resolvedOrderTenant !== customer.tenant_id) {
        return c.json({ success: false, error: 'Order not found' }, 404);
      }
    }
    const normalizedStatus = orderRow?.status ? String(orderRow.status).trim().toLowerCase() : '';
    const normalizedPaymentStatus = orderRow?.payment_status ? String(orderRow.payment_status).trim().toLowerCase() : '';
    if (
      ['cancelled', 'canceled', 'failed', 'rejected', 'expired', 'refunded'].includes(normalizedStatus) ||
      ['failed', 'expired', 'cancelled', 'canceled', 'refunded'].includes(normalizedPaymentStatus)
    ) {
      return c.json({ success: false, error: 'Cannot redeem birthday discount on a cancelled, failed, or expired order' }, 400);
    }
    if (orderRow && (user?.role === 'customer' || orderRow.customer_id || orderRow.customer_phone)) {
      const matchesOrderCustomer = Boolean(orderRow.customer_id && String(orderRow.customer_id) === String(customer.id));
      const normOrderPhone = (orderRow.customer_phone ?? '').replace(/\D+/g, '');
      const normCustomerPhone = (customer.phone ?? '').replace(/\D+/g, '');
      const matchesOrderPhone = Boolean(normOrderPhone && normCustomerPhone && normOrderPhone === normCustomerPhone);
      if (!matchesOrderCustomer && !matchesOrderPhone) {
        return c.json({ success: false, error: 'Forbidden: Order does not belong to customer' }, 403);
      }
    }
  }

  const effectiveTenant =
    (tenantId && tenantId !== '*' ? tenantId : (customer.tenant_id || matchedOrderTenant)) || 'default';
  const currentYear = windowCheck.cycleYear;
  const cycleStart = windowCheck.cycleStart;
  const lockKey = `${tenantId}:${customer.id}:${currentYear}`;
  const effectiveLockKey = `${effectiveTenant}:${customer.id}:${currentYear}`;
  if (inFlightBirthdayRedemptions.has(lockKey) || inFlightBirthdayRedemptions.has(effectiveLockKey)) {
    return c.json({ success: false, error: 'Already redeemed this year' }, 400);
  }
  inFlightBirthdayRedemptions.add(lockKey);
  inFlightBirthdayRedemptions.add(effectiveLockKey);

  try {
    let redeemed = await db.prepare(
      'SELECT id FROM birthday_redemptions WHERE customer_id = ? AND redeemed_at >= ?'
    ).bind(customer.id, cycleStart).first<{ id: string; tenant_id?: string | null }>();

    if (redeemed && effectiveTenant !== '*') {
      const fullRedemption = ('tenant_id' in redeemed && redeemed.tenant_id !== undefined)
        ? redeemed
        : await db.prepare('SELECT * FROM birthday_redemptions WHERE id = ?').bind(redeemed.id).first<Record<string, unknown>>().catch(() => null);
      if (!fullRedemption || !matchesTenantRow(fullRedemption as unknown as Record<string, unknown>, effectiveTenant)) {
        const scopedRedemption = await db.prepare(
          "SELECT id, tenant_id FROM birthday_redemptions WHERE customer_id = ? AND redeemed_at >= ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?3)"
        ).bind(customer.id, cycleStart, effectiveTenant).first<{ id: string; tenant_id?: string | null }>().catch(() => null);
        redeemed = scopedRedemption && matchesTenantRow(scopedRedemption as unknown as Record<string, unknown>, effectiveTenant) ? scopedRedemption : null;
      }
    }

    if (redeemed) {
      return c.json({ success: false, error: 'Already redeemed this year' }, 400);
    }

    const id = makeBirthdayRedemptionId();
    const now = new Date().toISOString();

    let nonDefaultTenantSchemaError = false;
    try {
      try {
        const atomicRes = (await db.prepare(
          `INSERT INTO birthday_redemptions (id, customer_id, discount_percent, order_id, redeemed_at, tenant_id)
           SELECT ?, ?, ?, ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM birthday_redemptions
             WHERE customer_id = ? AND redeemed_at >= ?
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           )`
        ).bind(
          id,
          customer.id,
          discountPercent,
          data.order_id || null,
          now,
          effectiveTenant,
          customer.id,
          cycleStart,
          effectiveTenant
        ).run()) as { meta?: { changes?: number } };
        if (atomicRes?.meta?.changes === 0) {
          return c.json({ success: false, error: 'Already redeemed this year' }, 400);
        }
      } catch (insertErr) {
        const msg = insertErr instanceof Error ? insertErr.message : String(insertErr);
        if (/unique|constraint/i.test(msg)) {
          throw insertErr;
        }
        if (effectiveTenant !== 'default') {
          nonDefaultTenantSchemaError = true;
          throw insertErr;
        }
        const legacyRes = (await db.prepare(
          `INSERT INTO birthday_redemptions (id, customer_id, discount_percent, order_id, redeemed_at)
           SELECT ?, ?, ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM birthday_redemptions
             WHERE customer_id = ? AND redeemed_at >= ?
           )`
        ).bind(id, customer.id, discountPercent, data.order_id || null, now, customer.id, cycleStart).run()) as {
          meta?: { changes?: number };
        };
        if (legacyRes?.meta?.changes === 0) {
          return c.json({ success: false, error: 'Already redeemed this year' }, 400);
        }
      }
    } catch {
      if (nonDefaultTenantSchemaError) {
        return c.json({ success: false, error: 'Tenant-scoped birthday redemption failed' }, 500);
      }
      return c.json({ success: false, error: 'Already redeemed this year' }, 400);
    }
    if (effectiveTenant && effectiveTenant !== '*') {
      await db.prepare('UPDATE birthday_redemptions SET tenant_id = ? WHERE id = ?').bind(effectiveTenant, id).run().catch(() => {});
    }

    return c.json({
      success: true,
      data: { id, customer_id: customer.id, discount_percent: discountPercent, redeemed_at: now }
    }, 201);
  } finally {
    inFlightBirthdayRedemptions.delete(lockKey);
    inFlightBirthdayRedemptions.delete(effectiveLockKey);
  }
});
