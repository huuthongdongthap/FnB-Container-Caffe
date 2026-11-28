import { getTenantId, isHQSuperAdmin, matchesTenantRow, resolvePublicTenantId } from '../../middleware/tenant';
import {
  normalizePromotionDiscountType,
  normalizePromotionUsageCount,
  normalizePromotionUsageLimit,
} from './promotion-schema-normalize';
import type { CreatePromotionInput } from './types';

export function normalizePromoPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('84') && digits.length >= 10) {
    return '0' + digits.slice(2);
  }
  return digits;
}

export function isPlaceholderPhone(phone?: string | null): boolean {
  if (!phone || typeof phone !== 'string') return true;
  const norm = normalizePromoPhone(phone.trim());
  if (norm.length < 8) return true;
  if (/^0+$/.test(norm)) return true;
  return false;
}

export function resolvePromoReadTenantId(c: Parameters<typeof resolvePublicTenantId>[0]): string {
  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as
    | { role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  const userTenant = (user?.tenantId || user?.tenant_id || '').trim();
  const role = String(user?.role || '').toLowerCase();
  const isHq =
    isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) ||
    isHQSuperAdmin(user) ||
    ((role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq'));
  const reqTenant = (
    c.req?.query?.('tenant_id') ||
    c.req?.query?.('tenantId') ||
    c.req?.query?.('store_id') ||
    c.req?.query?.('storeId') ||
    c.req?.header?.('X-Tenant-ID') ||
    c.req?.header?.('x-tenant-id') ||
    c.req?.header?.('X-Store-ID') ||
    c.req?.header?.('x-store-id') ||
    ''
  ).trim();
  if (isHq) {
    if (reqTenant && reqTenant !== '*' && reqTenant.toLowerCase() !== 'hq') {
      return reqTenant;
    }
    const raw = resolvePublicTenantId(c).trim() || '*';
    return raw === 'default' || raw.toLowerCase() === 'hq' ? '*' : raw;
  }
  if (!user?.role) {
    const pinnedPilotTenant = String(
      ((c as unknown as { env?: Record<string, unknown> }).env?.PILOT_TENANT_ID as string | undefined) ?? '',
    ).trim();
    if (
      pinnedPilotTenant &&
      pinnedPilotTenant !== '*' &&
      pinnedPilotTenant.toLowerCase() !== 'hq'
    ) {
      return pinnedPilotTenant;
    }
  }
  const raw = resolvePublicTenantId(c).trim() || 'default';
  return raw === '*' || raw.toLowerCase() === 'hq' ? 'default' : raw;
}

export function isPubliclyActivePromotion(
  promo: Record<string, unknown> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!promo || typeof promo !== 'object') return false;
  if (promo.is_active === false || Number(promo.is_active ?? 1) !== 1) {
    return false;
  }
  const startRaw = promo.starts_at ?? promo.valid_from;
  if (typeof startRaw === 'string' && startRaw.trim()) {
    const startMs = Date.parse(startRaw.trim());
    if (!Number.isNaN(startMs) && startMs > nowMs) return false;
  }
  const endRaw = promo.expires_at ?? promo.valid_to;
  if (typeof endRaw === 'string' && endRaw.trim()) {
    const endMs = Date.parse(endRaw.trim());
    if (!Number.isNaN(endMs) && endMs < nowMs) return false;
  }
  const usageLimit = normalizePromotionUsageLimit(promo);
  const usageCount = normalizePromotionUsageCount(promo);
  if (Number.isFinite(usageLimit) && usageLimit > 0 && usageCount >= usageLimit) {
    return false;
  }
  return true;
}

export function resolvePromoWriteTenantId(
  c: Parameters<typeof getTenantId>[0],
  allowHQWildcard = false,
): string {
  const reqTenant = (
    c.req?.query?.('tenant_id') ||
    c.req?.query?.('tenantId') ||
    c.req?.query?.('store_id') ||
    c.req?.query?.('storeId') ||
    c.req?.header?.('X-Tenant-ID') ||
    c.req?.header?.('x-tenant-id') ||
    c.req?.header?.('X-Store-ID') ||
    c.req?.header?.('x-store-id') ||
    ''
  ).trim();
  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as
    | { role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  const userTenant = (user?.tenantId || user?.tenant_id || '').trim();
  const role = String(user?.role || '').toLowerCase();
  const isWildcardHQ = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
  const hqAdmin =
    isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) ||
    isHQSuperAdmin(user) ||
    isWildcardHQ;
  const rawResolved = (hqAdmin && reqTenant ? reqTenant : getTenantId(c).trim()) || 'default';
  const raw = rawResolved.toLowerCase() === 'hq' ? '*' : rawResolved;
  if (raw === '*') {
    return allowHQWildcard && hqAdmin ? '*' : 'default';
  }
  return raw;
}

export function validatePromotionNumericAndDateBounds(
  body: Partial<CreatePromotionInput>,
  existing?: Record<string, unknown> | null,
  requirePercent = false,
): string | null {
  const raw = body as Record<string, unknown>;
  const hasExplicitType = raw.discount_type !== undefined || raw.type !== undefined;
  const isFixed = hasExplicitType
    ? normalizePromotionDiscountType(raw) === 'fixed'
    : normalizePromotionDiscountType(existing) === 'fixed';
  const rawFixedVal = raw.discount_value ?? raw.value;

  if (isFixed) {
    if (requirePercent || rawFixedVal !== undefined) {
      if (typeof rawFixedVal !== 'number' || !Number.isFinite(rawFixedVal) || rawFixedVal <= 0) {
        return 'Giá trị giảm cố định phải > 0';
      }
    }
    if (body.percent !== undefined && body.percent !== null) {
      if (typeof body.percent !== 'number' || !Number.isFinite(body.percent) || body.percent < 0 || body.percent > 100) {
        return 'Phần trăm giảm phải từ 0-100';
      }
    }
  } else {
    const effectivePercent = body.percent ?? (typeof rawFixedVal === 'number' ? rawFixedVal : undefined);
    if (requirePercent) {
      if (typeof effectivePercent !== 'number' || !Number.isFinite(effectivePercent) || effectivePercent <= 0 || effectivePercent > 100) {
        return 'Phần trăm giảm phải từ 1-100';
      }
    } else if (body.percent !== undefined || rawFixedVal !== undefined) {
      if (typeof effectivePercent !== 'number' || !Number.isFinite(effectivePercent) || effectivePercent <= 0 || effectivePercent > 100) {
        return 'Phần trăm giảm phải từ 1-100';
      }
    }
  }

  const minOrder = body.min_order ?? (raw.min_order_value as number | null | undefined);
  if (minOrder !== undefined && minOrder !== null) {
    if (typeof minOrder !== 'number' || !Number.isFinite(minOrder) || minOrder < 0) {
      return 'Giá trị đơn hàng tối thiểu phải >= 0';
    }
  }

  const maxDiscount = body.max_discount ?? (raw.max_discount_value as number | null | undefined);
  if (maxDiscount !== undefined && maxDiscount !== null) {
    if (typeof maxDiscount !== 'number' || !Number.isFinite(maxDiscount) || maxDiscount < 0) {
      return 'Mức giảm tối đa phải >= 0';
    }
  }

  const usageLimit = body.usage_limit ?? (raw.max_uses as number | null | undefined);
  if (usageLimit !== undefined && usageLimit !== null) {
    if (typeof usageLimit !== 'number' || !Number.isFinite(usageLimit) || usageLimit < 0) {
      return 'Giới hạn lượt dùng phải >= 0';
    }
  }

  const effectiveStartsAt =
    body.starts_at !== undefined
      ? body.starts_at
      : raw.valid_from !== undefined
        ? (raw.valid_from as string | null | undefined)
        : ((existing?.starts_at ?? existing?.valid_from) as string | null | undefined);
  const effectiveExpiresAt =
    body.expires_at !== undefined
      ? body.expires_at
      : raw.valid_to !== undefined
        ? (raw.valid_to as string | null | undefined)
        : ((existing?.expires_at ?? existing?.valid_to) as string | null | undefined);

  if (
    typeof effectiveStartsAt === 'string' &&
    effectiveStartsAt.trim() &&
    typeof effectiveExpiresAt === 'string' &&
    effectiveExpiresAt.trim()
  ) {
    const startMs = Date.parse(effectiveStartsAt.trim());
    const endMs = Date.parse(effectiveExpiresAt.trim());
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) {
      return 'Thời gian bắt đầu phải trước hoặc bằng thời gian hết hạn';
    }
  }

  return null;
}

export async function findPromoForTenant(
  db: import('@cloudflare/workers-types').D1Database,
  code: string,
  tenantId: string,
): Promise<Record<string, unknown> | null> {
  const normTenant = (tenantId || '').trim() || 'default';
  if (normTenant !== '*') {
    let scopedQueryFailed = false;
    let scoped: Record<string, unknown> | null = null;
    try {
      scoped = await db
        .prepare(
          "SELECT * FROM promotions WHERE (id = ? OR UPPER(code) = UPPER(?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        )
        .bind(code, code, normTenant)
        .first<Record<string, unknown>>();
    } catch {
      scopedQueryFailed = true;
    }
    if (!scopedQueryFailed) {
      if (scoped && matchesTenantRow(scoped, normTenant)) return scoped;
      return null;
    }
  }
  const row = await db
    .prepare('SELECT * FROM promotions WHERE code = ? OR id = ?')
    .bind(code, code)
    .first<Record<string, unknown>>()
    .catch(() =>
      db.prepare('SELECT * FROM promotions WHERE code = ?').bind(code).first<Record<string, unknown>>()
    );
  if (row && matchesTenantRow(row, normTenant)) return row;
  return null;
}
