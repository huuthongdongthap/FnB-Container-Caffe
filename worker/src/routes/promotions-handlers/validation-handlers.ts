import type { Hono } from 'hono';
import type { D1Database } from '@cloudflare/workers-types';
import { validatePromotionSchema, redeemPromotionSchema } from '../../lib/validators';
import { optionalAuth } from '../../middleware/auth';
import { isHQSuperAdmin, matchesTenantRow, resolvePublicTenantId } from '../../middleware/tenant';
import { verifyGuestOrderToken } from '../../../../packages/domain/customer/policies/order-ownership-policy';
import {
  findLoyaltyVoucherByCode,
  validateLoyaltyVoucher,
} from '../../../../packages/domain/order/loyalty-voucher';
import type { Env } from '../../types/env';
import { isPlaceholderPhone, normalizePromoPhone } from './helpers';
import {
  normalizePromotionDiscountType,
  normalizePromotionDiscountValue,
  normalizePromotionMaxDiscount,
  normalizePromotionMinOrder,
} from './promotion-schema-normalize';
import type { PromotionCode } from './types';

/**
 * Tenant-first promotion lookup. A same-code row from another tenant must
 * never answer the query, not even transiently: scope by tenant first and only
 * fall back to an unscoped scan when the scoped statement fails on legacy
 * schemas, then re-check tenant ownership on the row.
 */
async function findPromotionByCodeForTenant(
  db: D1Database,
  upperCode: string,
  tenantId: string,
): Promise<(PromotionCode & { tenant_id?: string | null; type?: string }) | null> {
  if (tenantId !== '*') {
    const scoped = await db
      .prepare(
        "SELECT * FROM promotions WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      )
      .bind(upperCode, tenantId)
      .first<PromotionCode & { tenant_id?: string | null; type?: string }>()
      .catch(() => undefined);
    if (scoped !== undefined) {
      return scoped && matchesTenantRow(scoped as unknown as Record<string, unknown>, tenantId) ? scoped : null;
    }
  }
  const row = await db
    .prepare('SELECT * FROM promotions WHERE UPPER(code) = ?')
    .bind(upperCode)
    .first<PromotionCode & { tenant_id?: string | null; type?: string }>();
  return row && matchesTenantRow(row as unknown as Record<string, unknown>, tenantId) ? row : null;
}

function getTenantId(c: {
  env: Env;
  req: { header: (k: string) => string | undefined; query?: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): string {
  const user = c.get('user') as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  const userTenant = (user?.tenantId || user?.tenant_id || '').trim();
  const role = (user?.role || '').trim().toLowerCase();
  const hq =
    isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) ||
    isHQSuperAdmin(user) ||
    ((role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq'));
  const reqTenant = (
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
  if (hq && reqTenant) {
    return reqTenant === '*' || reqTenant.toLowerCase() === 'hq' ? '*' : reqTenant;
  }
  const raw = resolvePublicTenantId(c as Parameters<typeof resolvePublicTenantId>[0]).trim() || 'default';
  const resolved = raw.toLowerCase() === 'hq' ? '*' : raw;
  if (resolved === '*' && !hq) {
    return 'default';
  }
  return resolved;
}

function hasPromotionTenantMismatch(c: {
  req: { header: (k: string) => string | undefined; query?: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): boolean {
  const user = c.get('user') as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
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
  if (!user?.role) {
    return reqTenant === '*' || reqTenant.toLowerCase() === 'hq';
  }
  const userTenant = (user.tenantId || user.tenant_id || '').trim();
  const role = (user.role || '').trim().toLowerCase();
  const hq =
    isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) ||
    isHQSuperAdmin(user) ||
    ((role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq'));
  if (hq) return false;
  const boundTenant = userTenant || 'default';
  if (boundTenant === '*' || boundTenant.toLowerCase() === 'hq') return true;
  if (reqTenant === '*' || reqTenant.toLowerCase() === 'hq') return true;
  if (reqTenant && reqTenant !== boundTenant) return true;
  const ctxTenant = (c.get('tenantId') as string | undefined)?.trim();
  if (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== boundTenant)) return true;
  return false;
}

function normalizePhone(phone: string | null | undefined): string {
  return phone ? phone.replace(/[\s\-().]/g, '') : '';
}

function computePromotionDiscountAmount(
  promoRow: Record<string, unknown>,
  orderTotal: number,
  percentFallback: number,
  maxDiscountCap: number,
): number {
  const isFixed = normalizePromotionDiscountType(promoRow) === 'fixed';
  const fixedValue = normalizePromotionDiscountValue(promoRow);
  const rawDiscount = isFixed
    ? Math.max(0, Math.round(fixedValue))
    : Math.max(0, Math.round((orderTotal * percentFallback) / 100));
  const capped = maxDiscountCap > 0 ? Math.min(rawDiscount, maxDiscountCap) : rawDiscount;
  return orderTotal > 0 ? Math.min(capped, orderTotal) : capped;
}

const DEFAULT_WELCOME_PROMO: PromotionCode = {
  id: 'promo_welcome',
  code: 'WELCOME',
  percent: 10,
  max_discount: 30000,
  min_order: 0,
  starts_at: null,
  expires_at: null,
  usage_limit: 0,
  usage_count: 0,
  is_active: 1
};

export async function checkWelcomeNewCustomerEligibility(
  db: D1Database,
  opts: {
    customer_id?: string;
    customer_phone?: string;
    customer_name?: string;
    is_new_customer?: boolean;
    tenant_id?: string;
  }
): Promise<{ eligible: boolean; reason?: string }> {
  if (opts.is_new_customer === false) {
    return { eligible: false, reason: 'Mã WELCOME chỉ áp dụng cho khách hàng mới lần đầu đến quán' };
  }
  const hasCustomerContext = Boolean(opts.customer_id || opts.customer_phone || opts.customer_name !== undefined);
  if (!hasCustomerContext) {
    return { eligible: true };
  }

  const normalizedPhone = normalizePhone(opts.customer_phone);
  if (!opts.customer_id && opts.customer_name !== undefined && (!opts.customer_name.trim() || !normalizedPhone)) {
    return {
      eligible: false,
      reason: 'Mã WELCOME yêu cầu khách hàng mới để lại thông tin đăng ký (họ tên và số điện thoại)'
    };
  }

  const targetTenant = opts.tenant_id && opts.tenant_id !== '*' ? opts.tenant_id : null;

  if (opts.customer_id) {
    try {
      const cust = await db.prepare(
        'SELECT id, total_orders, tenant_id FROM customers WHERE id = ? LIMIT 1'
      ).bind(opts.customer_id).first<{ id: string; total_orders?: number; tenant_id?: string | null }>().catch(() =>
        db.prepare('SELECT id, total_orders FROM customers WHERE id = ? LIMIT 1').bind(opts.customer_id).first<{ id: string; total_orders?: number }>()
      );
      if (cust && (!targetTenant || matchesTenantRow(cust as unknown as Record<string, unknown>, targetTenant)) && Number(cust.total_orders ?? 0) > 0) {
        return { eligible: false, reason: 'Mã WELCOME chỉ áp dụng cho khách hàng mới chưa từng có đơn hàng' };
      }
      const priorOrder = await (targetTenant
        ? db.prepare(
            "SELECT COUNT(*) AS cnt FROM orders WHERE customer_id = ? AND status NOT IN ('cancelled', 'failed') AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2)"
          ).bind(opts.customer_id, targetTenant).first<{ cnt?: number }>().catch(() =>
            db.prepare(
              "SELECT COUNT(*) AS cnt FROM orders WHERE customer_id = ? AND status NOT IN ('cancelled', 'failed')"
            ).bind(opts.customer_id).first<{ cnt?: number }>()
          )
        : db.prepare(
            "SELECT COUNT(*) AS cnt FROM orders WHERE customer_id = ? AND status NOT IN ('cancelled', 'failed')"
          ).bind(opts.customer_id).first<{ cnt?: number }>()
      );
      if (Number(priorOrder?.cnt ?? 0) > 0) {
        return { eligible: false, reason: 'Mã WELCOME chỉ áp dụng cho khách hàng mới chưa từng có đơn hàng' };
      }
    } catch {
      // Partial schema fallback
    }
  }

  if (normalizedPhone) {
    try {
      const custByPhone = await (targetTenant
        ? db.prepare(
            "SELECT id, total_orders, tenant_id FROM customers WHERE phone = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) LIMIT 1"
          ).bind(normalizedPhone, targetTenant).first<{ id: string; total_orders?: number; tenant_id?: string | null }>().catch(() =>
            db.prepare('SELECT id, total_orders FROM customers WHERE phone = ? LIMIT 1').bind(normalizedPhone).first<{ id: string; total_orders?: number }>()
          )
        : db.prepare(
            'SELECT id, total_orders FROM customers WHERE phone = ? LIMIT 1'
          ).bind(normalizedPhone).first<{ id: string; total_orders?: number }>()
      );
      if (custByPhone && (!targetTenant || matchesTenantRow(custByPhone as unknown as Record<string, unknown>, targetTenant)) && Number(custByPhone.total_orders ?? 0) > 0) {
        return { eligible: false, reason: 'Mã WELCOME chỉ áp dụng cho khách hàng mới chưa từng có đơn hàng' };
      }
      const priorByPhone = await (targetTenant
        ? db.prepare(
            "SELECT COUNT(*) AS cnt FROM orders WHERE customer_phone = ? AND status NOT IN ('cancelled', 'failed') AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2)"
          ).bind(normalizedPhone, targetTenant).first<{ cnt?: number }>().catch(() =>
            db.prepare(
              "SELECT COUNT(*) AS cnt FROM orders WHERE customer_phone = ? AND status NOT IN ('cancelled', 'failed')"
            ).bind(normalizedPhone).first<{ cnt?: number }>()
          )
        : db.prepare(
            "SELECT COUNT(*) AS cnt FROM orders WHERE customer_phone = ? AND status NOT IN ('cancelled', 'failed')"
          ).bind(normalizedPhone).first<{ cnt?: number }>()
      );
      if (Number(priorByPhone?.cnt ?? 0) > 0) {
        return { eligible: false, reason: 'Mã WELCOME chỉ áp dụng cho khách hàng mới chưa từng có đơn hàng' };
      }
    } catch {
      // Partial schema fallback
    }
  }

  return { eligible: true };
}

export function registerPromotionValidationHandlers(router: Hono<{ Bindings: Env }>): void {
  // POST /api/promotions/validate — validate discount code
  router.post('/validate', optionalAuth(), async (c) => {
    if (hasPromotionTenantMismatch(c)) {
      return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
    }
    const db = c.env.AURA_DB;
    const body = await c.req.json() as Record<string, unknown>;
    const parsed = validatePromotionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
    }
    const data = parsed.data;
    const upperCode = data.code.trim().toUpperCase();
    const isWelcome = upperCode === 'WELCOME';

    const tenantId = getTenantId(c);
    let promo = await findPromotionByCodeForTenant(db, upperCode, tenantId);

    if (promo && Number(promo.is_active ?? 1) === 0) {
      promo = null;
    } else if (!promo && isWelcome) {
      promo = DEFAULT_WELCOME_PROMO;
    }

    if (!promo) {
      const loyaltyVoucher = await findLoyaltyVoucherByCode(db, upperCode, tenantId);
      if (loyaltyVoucher) {
        const authUser = c.get('user' as never) as {
          id?: string;
          sub?: string;
          customerId?: string;
          role?: string;
        } | undefined;
        const role = String(authUser?.role ?? '').trim().toLowerCase();
        const isStaff = ['staff', 'cashier', 'waiter', 'barista', 'supervisor', 'manager', 'admin', 'owner'].includes(role);
        const callerCustomerId = isStaff
          ? (data.customer_id || null)
          : (authUser?.customerId || authUser?.id || authUser?.sub || null);
        const check = validateLoyaltyVoucher(loyaltyVoucher, {
          customerId: callerCustomerId,
          allowStaffOverride: isStaff,
          orderTotal: data.order_total,
        });
        if (!check.valid) {
          return c.json({ success: true, data: { valid: false, reason: check.reason } });
        }
        return c.json({
          success: true,
          data: {
            valid: true,
            code: loyaltyVoucher.code,
            source: 'loyalty_voucher',
            title: loyaltyVoucher.title,
            discount_type: loyaltyVoucher.discount_type,
            percent: loyaltyVoucher.discount_type === 'percent' ? loyaltyVoucher.discount_value : 0,
            discount_value: loyaltyVoucher.discount_value,
            max_discount: loyaltyVoucher.max_discount,
            min_order: loyaltyVoucher.min_order,
            ...(check.discountAmount !== undefined ? { discount_amount: check.discountAmount } : {}),
          },
        });
      }
      return c.json({ success: true, data: { valid: false, reason: 'Mã không tồn tại hoặc đã bị vô hiệu hoá' } });
    }

    const validatePromoRow = promo as unknown as Record<string, unknown>;
    const validateStartsAt = promo.starts_at ?? (validatePromoRow.valid_from as string | null | undefined);
    if (validateStartsAt && new Date(validateStartsAt) > new Date()) {
      return c.json({ success: true, data: { valid: false, reason: 'Chương trình chưa bắt đầu' } });
    }

    const validateExpiresAt = promo.expires_at ?? (validatePromoRow.valid_to as string | null | undefined);
    if (validateExpiresAt && new Date(validateExpiresAt) < new Date()) {
      return c.json({ success: true, data: { valid: false, reason: 'Code has expired' } });
    }

    // Check usage limit
    const validateMaxUses = Math.max(
      Number(promo.usage_limit ?? 0) > 0 ? Number(promo.usage_limit) : 0,
      Number(validatePromoRow.max_uses ?? 0) > 0 ? Number(validatePromoRow.max_uses) : 0,
    );
    const validateCurrentUses = Math.max(
      Number(promo.usage_count ?? 0),
      Number(validatePromoRow.current_uses ?? validatePromoRow.used_count ?? 0),
    );
    if (validateMaxUses > 0 && validateCurrentUses >= validateMaxUses) {
      return c.json({ success: true, data: { valid: false, reason: 'Mã đã hết lượt sử dụng' } });
    }

    // Check min order
    const validateMinOrder = normalizePromotionMinOrder(validatePromoRow);
    if (data.order_total !== undefined && data.order_total < validateMinOrder) {
      return c.json({
        success: true,
        data: {
          valid: false,
          reason: `Minimum order ${validateMinOrder.toLocaleString('vi-VN')}đ required`
        }
      });
    }

    const isWelcomePromo = isWelcome || (promo as { type?: string }).type === 'welcome_new_customer';
    const user = c.get('user' as never) as {
      id?: string;
      sub?: string;
      customerId?: string;
      phone?: string;
      name?: string;
      role?: string;
    } | undefined;
    const validateCustomerId = data.customer_id || user?.customerId || user?.id || user?.sub;

    if (isWelcomePromo) {
      const effectiveCustomerId = validateCustomerId;
      const effectiveCustomerPhone = data.customer_phone || user?.phone;
      const welcomeCheck = await checkWelcomeNewCustomerEligibility(db, {
        customer_id: effectiveCustomerId,
        customer_phone: effectiveCustomerPhone,
        customer_name: data.customer_name,
        is_new_customer: data.is_new_customer,
        tenant_id: tenantId,
      });
      if (!welcomeCheck.eligible) {
        return c.json({
          success: true,
          data: { valid: false, reason: welcomeCheck.reason }
        });
      }
    }

    const validatePerCustomerLimit = Number(
      validatePromoRow.usage_limit_per_customer ?? validatePromoRow.max_uses_per_customer ?? validatePromoRow.per_customer_limit ?? 0
    );
    const validateRawPhone = data.customer_phone || user?.phone;
    const validateNormalizedPhone = validateRawPhone && !isPlaceholderPhone(validateRawPhone)
      ? normalizePromoPhone(validateRawPhone)
      : '';
    const validatePhoneKey = validateNormalizedPhone ? `phone:${validateNormalizedPhone}` : '';
    const validatePerCustomerKey = validateCustomerId || validatePhoneKey;
    const validateSecondaryKey = validateCustomerId && validatePhoneKey && validateCustomerId !== validatePhoneKey ? validatePhoneKey : '';
    if (validatePerCustomerLimit > 0 && validatePerCustomerKey) {
      try {
        const scopedTenant = tenantId === '*' ? 'default' : tenantId;
        const custRedemptions = await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM promotion_redemptions WHERE (promotion_id = ? OR UPPER(code) = ?) AND (customer_id = ? OR (? != '' AND customer_id = ?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          )
          .bind(promo.id ?? promo.code, upperCode, validatePerCustomerKey, validateSecondaryKey, validateSecondaryKey, scopedTenant)
          .first<{ cnt?: number }>()
          .catch(() =>
            db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM promotion_redemptions WHERE (promotion_id = ? OR UPPER(code) = ?) AND (customer_id = ? OR (? != '' AND customer_id = ?))"
              )
              .bind(promo.id ?? promo.code, upperCode, validatePerCustomerKey, validateSecondaryKey, validateSecondaryKey)
              .first<{ cnt?: number }>()
              .catch(() => null)
          );
        const custUsages = await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM promotion_usages WHERE promotion_id = ? AND (customer_id = ? OR (? != '' AND customer_id = ?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          )
          .bind(promo.id ?? promo.code, validatePerCustomerKey, validateSecondaryKey, validateSecondaryKey, scopedTenant)
          .first<{ cnt?: number }>()
          .catch(() =>
            db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM promotion_usages WHERE promotion_id = ? AND (customer_id = ? OR (? != '' AND customer_id = ?))"
              )
              .bind(promo.id ?? promo.code, validatePerCustomerKey, validateSecondaryKey, validateSecondaryKey)
              .first<{ cnt?: number }>()
              .catch(() => null)
          );
        if (Number(custRedemptions?.cnt ?? 0) + Number(custUsages?.cnt ?? 0) >= validatePerCustomerLimit) {
          return c.json({
            success: true,
            data: { valid: false, reason: 'Bạn đã hết lượt sử dụng mã này' }
          });
        }
      } catch {
        // Optional column/table in partial schemas
      }
    }

    const promoRow = promo as unknown as Record<string, unknown>;
    const rawPercent = normalizePromotionDiscountValue(promoRow);
    const percent = isWelcome ? (rawPercent || 10) : rawPercent;
    const rawMaxDiscount = normalizePromotionMaxDiscount(promoRow);
    const maxDiscount = isWelcome ? (rawMaxDiscount || 30000) : rawMaxDiscount;
    const discountAmount = data.order_total !== undefined
      ? computePromotionDiscountAmount(promoRow, data.order_total, percent, maxDiscount)
      : undefined;

    return c.json({
      success: true,
      data: {
        valid: true,
        code: promo.code,
        discount_type: normalizePromotionDiscountType(promoRow),
        discount_value: percent,
        percent,
        max_discount: maxDiscount,
        min_order: validateMinOrder,
        ...(discountAmount !== undefined ? { discount_amount: discountAmount } : {})
      }
    });
  });

  // POST /api/promotions/redeem — redeem discount code
  router.post('/redeem', optionalAuth(), async (c) => {
    if (hasPromotionTenantMismatch(c)) {
      return c.json({ success: false, error: 'Forbidden: tenant mismatch' }, 403);
    }
    const db = c.env.AURA_DB;
    const body = await c.req.json() as Record<string, unknown>;
    const parsed = redeemPromotionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
    }
    const data = parsed.data;
    const upperCode = data.code.trim().toUpperCase();
    const isWelcome = upperCode === 'WELCOME';

    const tenantId = getTenantId(c);
    let promo = await findPromotionByCodeForTenant(db, upperCode, tenantId);

    if (promo && Number(promo.is_active ?? 1) === 0) {
      promo = null;
    } else if (!promo && isWelcome) {
      promo = DEFAULT_WELCOME_PROMO;
    }

    if (!promo) {
      return c.json({ success: false, error: 'Invalid code' }, 400);
    }

    const promoRow = promo as unknown as Record<string, unknown>;
    const redeemStartsAt = promo.starts_at ?? (promoRow.valid_from as string | null | undefined);
    if (redeemStartsAt && new Date(redeemStartsAt) > new Date()) {
      return c.json({ success: false, error: 'Chương trình chưa bắt đầu' }, 400);
    }

    const redeemExpiresAt = promo.expires_at ?? (promoRow.valid_to as string | null | undefined);
    if (redeemExpiresAt && new Date(redeemExpiresAt) < new Date()) {
      return c.json({ success: false, error: 'Code has expired' }, 400);
    }

    const rawPercent = normalizePromotionDiscountValue(promoRow);
    const percent = isWelcome ? (rawPercent || 10) : rawPercent;
    const rawMaxDiscount = normalizePromotionMaxDiscount(promoRow);
    const maxDiscount = isWelcome ? (rawMaxDiscount || 30000) : rawMaxDiscount;
    const minOrder = normalizePromotionMinOrder(promoRow);
    const isWelcomePromo = isWelcome || promo.type === 'welcome_new_customer';

    type RedeemOrderLookupRow = {
      id?: string;
      tenant_id?: string | null;
      status?: string;
      payment_status?: string | null;
      customer_id?: string | null;
      customer_phone?: string | null;
      customer_name?: string | null;
      order_token?: string | null;
      guest_token_hash?: string | null;
      subtotal?: number | null;
      total?: number | null;
      total_amount?: number | null;
    };
    const orderRow = await db.prepare(
      'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, guest_token_hash, subtotal, total, total_amount FROM orders WHERE id = ? LIMIT 1'
    ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
      db.prepare(
        'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, guest_token_hash, subtotal, total FROM orders WHERE id = ? LIMIT 1'
      ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
        db.prepare(
          'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, guest_token_hash, total FROM orders WHERE id = ? LIMIT 1'
        ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
          db.prepare(
            'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, order_token, subtotal, total, total_amount FROM orders WHERE id = ? LIMIT 1'
          ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
            db.prepare(
              'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, order_token, subtotal, total FROM orders WHERE id = ? LIMIT 1'
            ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
              db.prepare(
                'SELECT id, tenant_id, status, payment_status, customer_id, customer_phone, customer_name, subtotal, total FROM orders WHERE id = ? LIMIT 1'
              ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
                db.prepare(
                  'SELECT id, tenant_id, status, customer_id, customer_phone, customer_name, subtotal, total FROM orders WHERE id = ? LIMIT 1'
                ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() =>
                  db.prepare(
                    'SELECT id, tenant_id, status FROM orders WHERE id = ? LIMIT 1'
                  ).bind(data.order_id).first<RedeemOrderLookupRow>().catch(() => null)
                )
              )
            )
          )
        )
      )
    );
    if (orderRow && !matchesTenantRow(orderRow as unknown as Record<string, unknown>, tenantId)) {
      return c.json({ success: false, error: 'Order not found' }, 404);
    }

    const user = c.get('user' as never) as {
      id?: string;
      sub?: string;
      customerId?: string;
      phone?: string;
      name?: string;
      role?: string;
      tenantId?: string;
    } | undefined;
    const isStaffRole = Boolean(
      user?.role && ['owner', 'manager', 'supervisor', 'staff', 'admin', 'super_admin', 'superadmin', 'cashier', 'waiter', 'phuc_vu'].includes(String(user.role).toLowerCase())
    );
    const staffTenant = user?.tenantId ? String(user.tenantId).trim() : '';
    const isPrivilegedStaff = isStaffRole && (
      isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) ||
      staffTenant === '*' ||
      !staffTenant ||
      staffTenant === tenantId
    );
    if (isStaffRole && !isPrivilegedStaff) {
      return c.json({ success: false, error: 'Forbidden' }, 403);
    }
    const disallowedStatuses = ['cancelled', 'completed', 'refunded', 'failed', 'expired'];
    if (orderRow && typeof orderRow.status === 'string' && disallowedStatuses.includes(orderRow.status.trim().toLowerCase())) {
      return c.json({ success: false, error: 'Cannot redeem promotion on an order in its current status' }, 409);
    }
    const disallowedPaymentStatuses = ['paid', 'refunded'];
    if (orderRow && typeof orderRow.payment_status === 'string' && disallowedPaymentStatuses.includes(orderRow.payment_status.trim().toLowerCase())) {
      return c.json({ success: false, error: 'Cannot redeem promotion on a paid or refunded order' }, 409);
    }

    const orderCustomerId = typeof orderRow?.customer_id === 'string' && orderRow.customer_id.trim()
      ? orderRow.customer_id.trim()
      : undefined;
    const rawOrderPhone = typeof orderRow?.customer_phone === 'string' ? orderRow.customer_phone.trim() : '';
    const orderCustomerPhone = rawOrderPhone && !isPlaceholderPhone(rawOrderPhone)
      ? rawOrderPhone
      : undefined;
    const orderCustomerName = typeof orderRow?.customer_name === 'string' && orderRow.customer_name.trim()
      ? orderRow.customer_name.trim()
      : undefined;

    if (!isPrivilegedStaff && orderRow) {
      const ctxCustomerId = (c as unknown as { get?: (k: string) => string | undefined }).get?.('customerId')
        || ((c as unknown as { get?: (k: string) => { id?: string } | undefined }).get?.('customer'))?.id
        || user?.customerId
        || (!isStaffRole ? (user?.sub || user?.id) : undefined);
      const callerIds = [ctxCustomerId, user?.customerId, !isStaffRole ? user?.id : undefined, !isStaffRole ? user?.sub : undefined]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map((v) => v.trim());
      const rawVerifiedPhone = ((c as unknown as { get?: (k: string) => { phone?: string } | undefined }).get?.('customer'))?.phone
        || (c as unknown as { get?: (k: string) => string | undefined }).get?.('customerPhone')
        || user?.phone;
      const verifiedPhone = rawVerifiedPhone && !isPlaceholderPhone(rawVerifiedPhone)
        ? rawVerifiedPhone.trim()
        : undefined;
      const reqOrderToken = (
        (typeof body?.order_token === 'string' ? body.order_token : '') ||
        c.req.header('x-order-token') ||
        c.req.header('X-Order-Token') ||
        c.req.query('order_token') ||
        ''
      ).trim();
      const hashTokenVerified =
        reqOrderToken && typeof orderRow.guest_token_hash === 'string' && orderRow.guest_token_hash.trim()
          ? await verifyGuestOrderToken(orderRow.guest_token_hash, reqOrderToken)
          : false;
      const hasValidOrderToken = Boolean(
        hashTokenVerified ||
          (reqOrderToken && typeof orderRow.order_token === 'string' && orderRow.order_token.trim() === reqOrderToken)
      );

      if (orderCustomerId) {
        if (!hasValidOrderToken && (callerIds.length === 0 || !callerIds.includes(orderCustomerId))) {
          return c.json({ success: false, error: 'Forbidden' }, 403);
        }
        if (data.customer_id && data.customer_id.trim() !== orderCustomerId) {
          return c.json({ success: false, error: 'Forbidden' }, 403);
        }
      }
      if (orderCustomerPhone) {
        const hasMatchingId = Boolean(orderCustomerId && callerIds.includes(orderCustomerId));
        const hasMatchingPhone = Boolean(
          verifiedPhone && normalizePhone(verifiedPhone) === normalizePhone(orderCustomerPhone)
        );
        if (!hasValidOrderToken && !hasMatchingId && !hasMatchingPhone) {
          return c.json({ success: false, error: 'Forbidden' }, 403);
        }
        if (data.customer_phone && normalizePhone(data.customer_phone) !== normalizePhone(orderCustomerPhone)) {
          return c.json({ success: false, error: 'Forbidden' }, 403);
        }
      }
      if (
        !orderCustomerId &&
        !orderCustomerPhone &&
        orderRow.id === data.order_id &&
        !hasValidOrderToken &&
        ('customer_phone' in orderRow || 'order_token' in orderRow || 'guest_token_hash' in orderRow || tenantId !== 'default')
      ) {
        return c.json({ success: false, error: 'Forbidden' }, 403);
      }
    }

    const rawOrderTotalCandidate = orderRow?.subtotal ?? orderRow?.total ?? orderRow?.total_amount;
    const parsedCandidateTotal = Number(rawOrderTotalCandidate);
    const dbSubtotal = Number(orderRow?.subtotal);
    const dbTotal = Number(orderRow?.total);
    const dbTotalAmount = Number(orderRow?.total_amount);
    const dbOrderTotal = Number.isFinite(parsedCandidateTotal) && parsedCandidateTotal > 0
      ? parsedCandidateTotal
      : Number.isFinite(dbSubtotal) && dbSubtotal > 0
        ? dbSubtotal
        : Number.isFinite(dbTotal) && dbTotal > 0
          ? dbTotal
          : Number.isFinite(dbTotalAmount) && dbTotalAmount > 0
            ? dbTotalAmount
            : null;
    const effectiveOrderTotal = dbOrderTotal ?? data.order_total;

    if (minOrder > 0 && effectiveOrderTotal < minOrder) {
      return c.json({
        success: false,
        error: `Minimum order ${minOrder.toLocaleString('vi-VN')}đ required`
      }, 400);
    }

    const effectiveCustomerId = data.customer_id || orderCustomerId || user?.customerId || user?.id || user?.sub;
    const effectiveCustomerPhone = data.customer_phone || orderCustomerPhone || user?.phone;
    const effectiveCustomerName = data.customer_name !== undefined ? data.customer_name : orderCustomerName;

    if (isWelcomePromo) {
      const welcomeCheck = await checkWelcomeNewCustomerEligibility(db, {
        customer_id: effectiveCustomerId,
        customer_phone: effectiveCustomerPhone,
        customer_name: effectiveCustomerName,
        is_new_customer: data.is_new_customer,
        tenant_id: tenantId,
      });
      if (!welcomeCheck.eligible) {
        return c.json({ success: false, error: welcomeCheck.reason || 'Mã WELCOME chỉ áp dụng cho khách hàng mới' }, 400);
      }
    }

    // Idempotent check by order_id after verifying tenant ownership
    try {
      const existingRedemption = await db.prepare(
        'SELECT order_id, discount_amount FROM promotion_redemptions WHERE order_id = ? LIMIT 1'
      ).bind(data.order_id).first<{ order_id?: string; discount_amount?: number }>();
      if (existingRedemption && existingRedemption.order_id === data.order_id && typeof existingRedemption.discount_amount === 'number') {
        return c.json({
          success: true,
          data: {
            code: promo.code,
            percent,
            discount_amount: existingRedemption.discount_amount,
            order_id: data.order_id,
            idempotent: true
          }
        });
      }
    } catch {
      // promotion_redemptions table is optional in partial schemas
    }

    if (!orderRow || !orderRow.id) {
      return c.json({ success: false, error: 'Order not found' }, 404);
    }

    const maxUsesLimit = Math.max(
      Number(promo.usage_limit ?? 0) > 0 ? Number(promo.usage_limit) : 0,
      Number(promoRow.max_uses ?? 0) > 0 ? Number(promoRow.max_uses) : 0,
    );
    const currentUsesCount = Math.max(
      Number(promo.usage_count ?? 0),
      Number(promoRow.current_uses ?? promoRow.used_count ?? 0),
    );
    if (maxUsesLimit > 0 && currentUsesCount >= maxUsesLimit) {
      return c.json({ success: false, error: 'Usage limit reached' }, 400);
    }

    const perCustomerLimit = Number(
      promoRow.usage_limit_per_customer ?? promoRow.max_uses_per_customer ?? promoRow.per_customer_limit ?? 0
    );
    const normalizedCustomerPhone = effectiveCustomerPhone && !isPlaceholderPhone(effectiveCustomerPhone)
      ? normalizePromoPhone(effectiveCustomerPhone)
      : '';
    const phoneCustomerKey = normalizedCustomerPhone ? `phone:${normalizedCustomerPhone}` : '';
    const effectivePerCustomerKey = effectiveCustomerId || phoneCustomerKey;
    const secondaryCustomerKey = effectiveCustomerId && phoneCustomerKey && effectiveCustomerId !== phoneCustomerKey ? phoneCustomerKey : '';
    let priorExternalUsageCount = 0;
    if (perCustomerLimit > 0 && effectivePerCustomerKey) {
      try {
        const scopedTenant = tenantId === '*' ? 'default' : tenantId;
        const custRedemptions = await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM promotion_redemptions WHERE (promotion_id = ? OR UPPER(code) = ?) AND (customer_id = ? OR (? != '' AND customer_id = ?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          )
          .bind(promo.id ?? promo.code, upperCode, effectivePerCustomerKey, secondaryCustomerKey, secondaryCustomerKey, scopedTenant)
          .first<{ cnt?: number }>()
          .catch(() =>
            db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM promotion_redemptions WHERE (promotion_id = ? OR UPPER(code) = ?) AND (customer_id = ? OR (? != '' AND customer_id = ?))"
              )
              .bind(promo.id ?? promo.code, upperCode, effectivePerCustomerKey, secondaryCustomerKey, secondaryCustomerKey)
              .first<{ cnt?: number }>()
              .catch(() => null)
          );
        const custUsages = await db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM promotion_usages WHERE promotion_id = ? AND (customer_id = ? OR (? != '' AND customer_id = ?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          )
          .bind(promo.id ?? promo.code, effectivePerCustomerKey, secondaryCustomerKey, secondaryCustomerKey, scopedTenant)
          .first<{ cnt?: number }>()
          .catch(() =>
            db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM promotion_usages WHERE promotion_id = ? AND (customer_id = ? OR (? != '' AND customer_id = ?))"
              )
              .bind(promo.id ?? promo.code, effectivePerCustomerKey, secondaryCustomerKey, secondaryCustomerKey)
              .first<{ cnt?: number }>()
              .catch(() => null)
          );
        priorExternalUsageCount = Number(custUsages?.cnt ?? 0);
        if (Number(custRedemptions?.cnt ?? 0) + priorExternalUsageCount >= perCustomerLimit) {
          return c.json({ success: false, error: 'Per-customer usage limit reached' }, 400);
        }
      } catch {
        // Optional column/table in partial schemas
      }
    }

    const discountAmount = computePromotionDiscountAmount(promoRow, effectiveOrderTotal, percent, maxDiscount);

    // Increment usage with atomic conditional guard across both legacy usage_limit/usage_count and OpenAPI max_uses/current_uses
    if (maxUsesLimit > 0) {
      let usageRes: { meta?: { changes?: number } } | null = null;
      if (promo.id !== undefined && promo.id !== null) {
        if (tenantId !== '*') {
          try {
            usageRes = await db.prepare(
              "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = ''))) AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND (max_uses IS NULL OR max_uses = 0 OR COALESCE(current_uses, 0) < max_uses) AND COALESCE(usage_count, 0) < ? AND COALESCE(current_uses, 0) < ?"
            ).bind(promo.id, tenantId, tenantId, maxUsesLimit, maxUsesLimit).run();
          } catch {
            try {
              usageRes = await db.prepare(
                "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = ''))) AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?"
              ).bind(promo.id, tenantId, tenantId, maxUsesLimit).run();
            } catch {
              try {
                usageRes = await db.prepare(
                  "UPDATE promotions SET current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = ''))) AND (max_uses IS NULL OR max_uses = 0 OR COALESCE(current_uses, 0) < max_uses) AND COALESCE(current_uses, 0) < ?"
                ).bind(promo.id, tenantId, tenantId, maxUsesLimit).run();
              } catch {
                try {
                  usageRes = await db.prepare(
                    "UPDATE promotions SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = ''))) AND COALESCE(used_count, 0) < ?"
                  ).bind(promo.id, tenantId, tenantId, maxUsesLimit).run();
                } catch {
                  if (tenantId === 'default') {
                    usageRes = await db.prepare(
                      'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ? AND COALESCE(usage_count, 0) < ? AND COALESCE(current_uses, 0) < ?'
                    ).bind(promo.id, maxUsesLimit, maxUsesLimit).run().catch(() =>
                      db.prepare(
                        'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?'
                      ).bind(promo.id, maxUsesLimit).run()
                    );
                  } else {
                    usageRes = { meta: { changes: 0 } };
                  }
                }
              }
            }
          }
        } else {
          usageRes = await db.prepare(
            'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND (max_uses IS NULL OR max_uses = 0 OR COALESCE(current_uses, 0) < max_uses) AND COALESCE(usage_count, 0) < ? AND COALESCE(current_uses, 0) < ?'
          ).bind(promo.id, maxUsesLimit, maxUsesLimit).run().catch(() =>
            db.prepare(
              'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?'
            ).bind(promo.id, maxUsesLimit).run()
          );
        }
      } else if (tenantId !== '*') {
        try {
          usageRes = await db.prepare(
            "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND (max_uses IS NULL OR max_uses = 0 OR COALESCE(current_uses, 0) < max_uses) AND COALESCE(usage_count, 0) < ?3 AND COALESCE(current_uses, 0) < ?3"
          ).bind(promo.code, tenantId, maxUsesLimit).run();
          if ((usageRes?.meta?.changes ?? 1) > 0) {
            await db.prepare(
              "UPDATE promotions SET current_uses = COALESCE(current_uses, 0) + 1 WHERE code = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
            ).bind(promo.code, tenantId).run().catch(() => {});
          }
        } catch {
          try {
            usageRes = await db.prepare(
              "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2) AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?3"
            ).bind(promo.code, tenantId, maxUsesLimit).run();
          } catch {
            if (tenantId === 'default') {
              usageRes = await db.prepare(
                'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?'
              ).bind(promo.code, maxUsesLimit).run();
            } else {
              usageRes = { meta: { changes: 0 } };
            }
          }
        }
      } else {
        usageRes = await db.prepare(
          'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE code = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND (max_uses IS NULL OR max_uses = 0 OR COALESCE(current_uses, 0) < max_uses) AND COALESCE(usage_count, 0) < ? AND COALESCE(current_uses, 0) < ?'
        ).bind(promo.code, maxUsesLimit, maxUsesLimit).run().catch(() =>
          db.prepare(
            'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ? AND (usage_limit IS NULL OR usage_limit = 0 OR COALESCE(usage_count, 0) < usage_limit) AND COALESCE(usage_count, 0) < ?'
          ).bind(promo.code, maxUsesLimit).run()
        );
      }
      if ((usageRes?.meta?.changes ?? 1) === 0) {
        return c.json({ success: false, error: 'Usage limit reached' }, 409);
      }
    } else {
      try {
        if (promo.id !== undefined && promo.id !== null) {
          if (tenantId !== '*') {
            await db.prepare(
              "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = '')))"
            ).bind(promo.id, tenantId, tenantId).run().catch(() =>
              db.prepare(
                "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = '')))"
              ).bind(promo.id, tenantId, tenantId).run()
            );
          } else {
            await db.prepare(
              'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ?'
            ).bind(promo.id).run().catch(() =>
              db.prepare('UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ?').bind(promo.id).run()
            );
          }
        } else if (tenantId !== '*') {
          await db.prepare(
            "UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ? AND (COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2)"
          ).bind(promo.code, tenantId).run();
          await db.prepare(
            "UPDATE promotions SET current_uses = COALESCE(current_uses, 0) + 1 WHERE code = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(promo.code, tenantId).run().catch(() => {});
        } else {
          await db.prepare(
            'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1, current_uses = COALESCE(current_uses, 0) + 1 WHERE code = ?'
          ).bind(promo.code).run().catch(() =>
            db.prepare('UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE code = ?').bind(promo.code).run()
          );
        }
      } catch {
        if (promo.id !== undefined && promo.id !== null) {
          try {
            if (tenantId !== '*') {
              await db.prepare(
                "UPDATE promotions SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ? AND (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = '')))"
              ).bind(promo.id, tenantId, tenantId).run();
            } else {
              await db.prepare(
                'UPDATE promotions SET used_count = COALESCE(used_count, 0) + 1 WHERE id = ?'
              ).bind(promo.id).run();
            }
          } catch {
            if (tenantId === 'default') {
              try {
                await db.prepare(
                  'UPDATE promotions SET usage_count = COALESCE(usage_count, 0) + 1 WHERE id = ?'
                ).bind(promo.id).run();
              } catch {
                await db.prepare(
                  'UPDATE promotions SET used_count = used_count + 1 WHERE id = ?'
                ).bind(promo.id).run().catch(() => {});
              }
            }
          }
        } else if (tenantId === 'default') {
          await db.prepare(
            'UPDATE promotions SET usage_count = usage_count + 1 WHERE code = ?'
          ).bind(promo.code).run().catch(() => {});
        }
      }
    }

    // Undo the usage reservation above with the same row key, counter columns and tenant scope.
    const releaseUsageReservation = async (): Promise<void> => {
      const hasId = promo.id !== undefined && promo.id !== null;
      const keySql = hasId ? 'id = ?' : 'UPPER(code) = UPPER(?)';
      const key = hasId ? promo.id : promo.code;
      const tenantSql = tenantId === '*'
        ? ''
        : " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
      const binds = tenantId === '*' ? [key] : [key, tenantId];
      try {
        const bothRes = await db.prepare(
          `UPDATE promotions SET usage_count = CASE WHEN COALESCE(usage_count, 0) > 0 THEN usage_count - 1 ELSE 0 END, current_uses = CASE WHEN COALESCE(current_uses, 0) > 0 THEN current_uses - 1 ELSE 0 END WHERE ${keySql}${tenantSql}`
        ).bind(...binds).run() as { meta?: { changes?: number } };
        if ((bothRes?.meta?.changes ?? 1) > 0) return;
      } catch {
        // Fall through when either counter column is absent in partial schemas.
      }
      for (const column of ['usage_count', 'current_uses', 'used_count']) {
        try {
          const res = await db.prepare(
            `UPDATE promotions SET ${column} = CASE WHEN COALESCE(${column}, 0) > 0 THEN ${column} - 1 ELSE 0 END WHERE ${keySql}${tenantSql}`
          ).bind(...binds).run() as { meta?: { changes?: number } };
          if ((res?.meta?.changes ?? 1) > 0) return;
        } catch {
          // Column absent in this schema; try the next counter.
        }
      }
    };

    // Log redemption
    const redeemedAtIso = new Date().toISOString();
    const targetTenantId = tenantId === '*'
      ? ((orderRow?.tenant_id ? String(orderRow.tenant_id).trim() : '') || (promo.tenant_id ? String(promo.tenant_id).trim() : '') || 'default')
      : (tenantId || 'default');
    const enforcePerCustomer = perCustomerLimit > 0 && Boolean(effectivePerCustomerKey);
    const storedCustomerKey = effectiveCustomerId || (effectivePerCustomerKey || null);
    let guardedInsert: { meta?: { changes?: number } } | null = null;
    try {
      // The per-customer count is evaluated inside the INSERT so concurrent redemptions cannot both pass.
      guardedInsert = await db.prepare(
        `INSERT INTO promotion_redemptions (promotion_id, code, order_id, customer_id, tenant_id, discount_amount, order_total, redeemed_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ? = 0 OR ((SELECT COUNT(*) FROM promotion_redemptions
           WHERE (promotion_id = ? OR UPPER(code) = ?) AND (customer_id = ? OR (? != '' AND customer_id = ?))
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) + ?) < ?`
      ).bind(
        promo.id ?? promo.code, promo.code, data.order_id, storedCustomerKey, targetTenantId,
        discountAmount, effectiveOrderTotal, redeemedAtIso,
        enforcePerCustomer ? 1 : 0,
        promo.id ?? promo.code, upperCode, storedCustomerKey, secondaryCustomerKey, secondaryCustomerKey, targetTenantId, priorExternalUsageCount, perCustomerLimit,
      ).run() as { meta?: { changes?: number } };
    } catch (insertErr) {
      if (/UNIQUE constraint failed/i.test(String(insertErr))) {
        // A concurrent request already redeemed this order: undo our extra usage reservation and replay.
        await releaseUsageReservation();
        return c.json({
          success: true,
          data: { code: promo.code, percent, discount_amount: discountAmount, order_id: data.order_id, idempotent: true },
        });
      }
      // Partial schemas without the customer/tenant columns keep the legacy two-step write.
      try {
        await db.prepare(
          'INSERT INTO promotion_redemptions (promotion_id, code, order_id, discount_amount, order_total, redeemed_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(promo.id ?? promo.code, promo.code, data.order_id, discountAmount, effectiveOrderTotal, redeemedAtIso).run();
      } catch {
        await db.prepare(
          'INSERT INTO promotion_redemptions (id, promotion_id, order_id, discount_amount, redeemed_at) VALUES (?, ?, ?, ?, ?)'
        ).bind(crypto.randomUUID(), promo.id ?? promo.code, data.order_id, discountAmount, redeemedAtIso).run().catch(() => {});
      }
      await db.prepare(
        'UPDATE promotion_redemptions SET tenant_id = ?, customer_id = ? WHERE order_id = ?'
      ).bind(targetTenantId, storedCustomerKey, data.order_id).run().catch(async () => {
        await db.prepare(
          'UPDATE promotion_redemptions SET tenant_id = ? WHERE order_id = ?'
        ).bind(targetTenantId, data.order_id).run().catch(() => {});
      });
    }
    if (enforcePerCustomer && guardedInsert && (guardedInsert.meta?.changes ?? 1) === 0) {
      await releaseUsageReservation();
      return c.json({ success: false, error: 'Per-customer usage limit reached' }, 409);
    }

    return c.json({
      success: true,
      data: {
        code: promo.code,
        percent,
        discount_amount: discountAmount,
        order_id: data.order_id
      }
    });
  });
}
