import type { Hono } from 'hono';
import { optionalAuth, requireAuth } from '../../middleware/auth';
import { getTenantId, isHQSuperAdmin, matchesTenantRow } from '../../middleware/tenant';
import type { Env } from '../../types/env';
import {
  findPromoForTenant,
  isPubliclyActivePromotion,
  resolvePromoReadTenantId,
  resolvePromoWriteTenantId,
  validatePromotionNumericAndDateBounds,
} from './helpers';
import {
  normalizePromotionDiscountType,
  normalizePromotionDiscountValue,
} from './promotion-schema-normalize';
import type { CreatePromotionInput } from './types';

const PROMO_ADMIN_ROLES = ['owner', 'manager', 'admin'];
const PROMO_READ_STAFF_ROLES = ['owner', 'manager', 'supervisor', 'admin', 'staff', 'cashier', 'waiter'];
const PROMO_PUBLIC_READ_ROLES = [...PROMO_READ_STAFF_ROLES, 'customer'];

function isStaffPromoReader(c: { get?: (k: string) => unknown }): boolean {
  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as { role?: string } | undefined;
  const role = String(user?.role || '').trim().toLowerCase();
  return Boolean(role && PROMO_READ_STAFF_ROLES.includes(role));
}

function verifyPromoCallerTenant(
  c: Parameters<typeof getTenantId>[0] & { json: (data: unknown, status?: number) => Response },
  allowedRoles: string[],
  requireUser: boolean,
): Response | null {
  const candidateOverrides = [
    c.req?.query?.('tenant_id'),
    c.req?.query?.('tenantId'),
    c.req?.query?.('store_id'),
    c.req?.query?.('storeId'),
    c.req?.header?.('X-Tenant-ID'),
    c.req?.header?.('x-tenant-id'),
    c.req?.header?.('X-Store-ID'),
    c.req?.header?.('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  if (new Set(candidateOverrides).size > 1) {
    return c.json({ success: false, error: 'Không đủ quyền truy cập chi nhánh khác' }, 403);
  }
  const reqTenant = candidateOverrides[0] || '';
  const pinnedPilotTenant = String(
    ((c as unknown as { env?: Record<string, unknown> }).env?.PILOT_TENANT_ID as string | undefined) ?? '',
  ).trim();

  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as
    | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  if (!user || !user.role) {
    if (requireUser) {
      return c.json({ success: false, error: 'Unauthorized — vui lòng đăng nhập' }, 401);
    }
    if (reqTenant === '*' || reqTenant.toLowerCase() === 'hq') {
      return c.json({ success: false, error: 'Không đủ quyền truy cập chi nhánh khác' }, 403);
    }
    if (
      pinnedPilotTenant &&
      pinnedPilotTenant !== '*' &&
      pinnedPilotTenant.toLowerCase() !== 'hq' &&
      reqTenant &&
      reqTenant !== pinnedPilotTenant
    ) {
      return c.json({ success: false, error: 'Không đủ quyền truy cập chi nhánh khác' }, 403);
    }
    return null;
  }
  const role = String(user.role).toLowerCase();
  if (!allowedRoles.includes(role)) {
    return c.json({ success: false, error: 'Không đủ quyền truy cập' }, 403);
  }
  const userTenant = (user.tenantId || user.tenant_id || '').trim();
  const isWildcardHQ = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
  const hqAdmin = isHQSuperAdmin(c as Parameters<typeof isHQSuperAdmin>[0]) || isHQSuperAdmin(user) || isWildcardHQ;
  const boundTenant = userTenant || 'default';
  const ctxTenant = (typeof c.get === 'function' ? (c.get('tenantId') as string | undefined) : undefined)?.trim() || '';
  const resolvedTenant = getTenantId(c).trim() || 'default';

  if (!hqAdmin) {
    if (
      boundTenant === '*' ||
      boundTenant.toLowerCase() === 'hq' ||
      reqTenant === '*' ||
      reqTenant.toLowerCase() === 'hq' ||
      (reqTenant && reqTenant !== boundTenant) ||
      (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== boundTenant)) ||
      resolvedTenant !== boundTenant
    ) {
      return c.json({ success: false, error: 'Không đủ quyền truy cập chi nhánh khác' }, 403);
    }
  } else if (!isWildcardHQ && ctxTenant && ctxTenant !== '*' && ctxTenant.toLowerCase() !== 'hq' && ctxTenant !== boundTenant && !reqTenant) {
    return c.json({ success: false, error: 'Không đủ quyền truy cập chi nhánh khác' }, 403);
  }
  return null;
}

const requirePromoAdminAuth: import('hono').MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!c.get('user')) {
    return requireAuth(PROMO_ADMIN_ROLES)(c, async () => {
      const check = verifyPromoCallerTenant(c, PROMO_ADMIN_ROLES, true);
      if (check) {
        c.res = check;
        return;
      }
      await next();
    });
  }
  const check = verifyPromoCallerTenant(c, PROMO_ADMIN_ROLES, true);
  if (check) return check;
  await next();
};

export function registerPromotionAdminHandlers(router: Hono<{ Bindings: Env }>): void {
  router.get('/', optionalAuth(), async (c) => {
    const tenantCheck = verifyPromoCallerTenant(c, PROMO_PUBLIC_READ_ROLES, false);
    if (tenantCheck) return tenantCheck;

    const db = c.env.AURA_DB;
    const tenantId = resolvePromoReadTenantId(c);
    const staffCaller = isStaffPromoReader(c);
    let results: unknown[] = [];
    if (tenantId !== '*') {
      try {
        const scopedRes = await db.prepare(
          "SELECT * FROM promotions WHERE (tenant_id = ? OR (? = 'default' AND (tenant_id IS NULL OR TRIM(tenant_id) = ''))) ORDER BY created_at DESC"
        ).bind(tenantId, tenantId).all();
        results = scopedRes.results || [];
      } catch {
        if (tenantId === 'default') {
          const res = await db.prepare('SELECT * FROM promotions ORDER BY created_at DESC').all().catch(() =>
            db.prepare('SELECT * FROM promotions').all().catch(() => ({ results: [] }))
          );
          results = res.results || [];
        }
      }
      results = (results as Array<Record<string, unknown>>).filter((r) => matchesTenantRow(r, tenantId));
    } else {
      const res = await db.prepare('SELECT * FROM promotions ORDER BY created_at DESC').all().catch(() =>
        db.prepare('SELECT * FROM promotions').all().catch(() => ({ results: [] }))
      );
      results = res.results || [];
    }
    if (!staffCaller) {
      const nowMs = Date.now();
      results = (results as Array<Record<string, unknown>>).filter((r) => isPubliclyActivePromotion(r, nowMs));
    }
    return c.json({ success: true, data: results, promotions: results });
  });

  router.get('/:code', optionalAuth(), async (c, next) => {
    const code = c.req.param('code').toUpperCase();
    if (code === 'SUMMARY') {
      await next();
      return;
    }
    const tenantCheck = verifyPromoCallerTenant(c, PROMO_PUBLIC_READ_ROLES, false);
    if (tenantCheck) return tenantCheck;

    const db = c.env.AURA_DB;
    const tenantId = resolvePromoReadTenantId(c);
    const staffCaller = isStaffPromoReader(c);
    let promo = await findPromoForTenant(db, code, tenantId);
    if (!promo && code === 'WELCOME') {
      promo = {
        id: 'promo_welcome', code: 'WELCOME', percent: 10, max_discount: 30000,
        min_order: 0, usage_limit: 0, usage_count: 0, starts_at: null, expires_at: null, is_active: 1,
      };
    }
    if (!promo || (!staffCaller && !isPubliclyActivePromotion(promo))) {
      return c.json({ success: false, error: 'Không tìm thấy khuyến mãi' }, 404);
    }
    return c.json({ success: true, data: promo, promotion: promo });
  });

  router.post('/', requirePromoAdminAuth, async (c) => {
    const db = c.env.AURA_DB;
    const rawTenantId = resolvePromoWriteTenantId(c);
    const writeTenant = rawTenantId === '*' ? 'default' : rawTenantId;
    const body = await c.req.json() as CreatePromotionInput;
    const code = (body.code || '').trim().toUpperCase();
    if (!code) return c.json({ success: false, error: 'Mã khuyến mãi là bắt buộc' }, 400);
    const validationErr = validatePromotionNumericAndDateBounds(body, null, true);
    if (validationErr) return c.json({ success: false, error: validationErr }, 400);

    const existing = await findPromoForTenant(db, code, writeTenant);
    if (existing && Number(existing.is_active ?? 1) !== 0) {
      return c.json({ success: false, error: 'Mã khuyến mãi đã tồn tại' }, 409);
    }

    const rawBody = body as unknown as Record<string, unknown>;
    const isFixed = normalizePromotionDiscountType(rawBody) === 'fixed';
    const normType = isFixed ? 'fixed' : 'percent';
    const normDiscountType = isFixed ? 'fixed_amount' : 'percentage';
    const rawValue = Number(rawBody.discount_value ?? rawBody.value ?? body.percent ?? 0);
    const effectivePercent = isFixed ? 0 : rawValue;
    const effectiveMaxDiscount = Number(body.max_discount ?? rawBody.max_discount_value ?? 0);
    const effectiveMinOrder = Number(body.min_order ?? rawBody.min_order_value ?? 0);
    const effectiveUsageLimit = Number(body.usage_limit ?? rawBody.max_uses ?? 0);
    const effectiveStartsAt = (body.starts_at ?? rawBody.valid_from ?? null) as string | null;
    const effectiveExpiresAt = (body.expires_at ?? rawBody.valid_to ?? null) as string | null;
    const usageLimitPerCustomer = Number(rawBody.usage_limit_per_customer ?? 0) || 0;
    const p = [code, effectivePercent, effectiveMaxDiscount, effectiveMinOrder, effectiveUsageLimit];
    const active = body.is_active ?? 1;
    if (existing) {
      await db.prepare(
        `UPDATE promotions
         SET percent = ?, max_discount = ?, max_discount_value = ?, min_order = ?, min_order_value = ?,
             usage_limit = ?, max_uses = ?, usage_limit_per_customer = ?,
             usage_count = 0, current_uses = 0,
             type = ?, discount_type = ?, value = ?, discount_value = ?,
             starts_at = ?, valid_from = ?, expires_at = ?, valid_to = ?, is_active = ?
         WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(
        effectivePercent, effectiveMaxDiscount, effectiveMaxDiscount, effectiveMinOrder, effectiveMinOrder,
        effectiveUsageLimit, effectiveUsageLimit, usageLimitPerCustomer,
        normType, normDiscountType, rawValue, rawValue,
        effectiveStartsAt, effectiveStartsAt, effectiveExpiresAt, effectiveExpiresAt, active, code, writeTenant,
      ).run().catch(async () => {
        await db.prepare(
          `UPDATE promotions
           SET percent = ?, max_discount = ?, min_order = ?, usage_limit = ?, max_uses = ?, usage_limit_per_customer = ?,
               usage_count = 0, current_uses = 0,
               type = ?, discount_type = ?, value = ?, discount_value = ?,
               starts_at = ?, expires_at = ?, is_active = ?
           WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
        ).bind(
          ...p.slice(1), effectiveUsageLimit, usageLimitPerCustomer, normType, normDiscountType, rawValue, rawValue,
          effectiveStartsAt, effectiveExpiresAt, active, code, writeTenant,
        ).run().catch(async () => {
          await db.prepare(
            `UPDATE promotions
             SET percent = ?, max_discount = ?, min_order = ?, usage_limit = ?,
                 usage_count = 0, type = ?, discount_type = ?, value = ?, discount_value = ?,
                 starts_at = ?, expires_at = ?, is_active = ?
             WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          ).bind(
            ...p.slice(1), normType, normDiscountType, rawValue, rawValue,
            effectiveStartsAt, effectiveExpiresAt, active, code, writeTenant,
          ).run().catch(async () => {
            await db.prepare(
              `UPDATE promotions
               SET percent = ?, max_discount = ?, min_order = ?, usage_limit = ?,
                   usage_count = 0, type = ?, value = ?, starts_at = ?, expires_at = ?, is_active = ?
               WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            ).bind(
              ...p.slice(1), normType, rawValue, effectiveStartsAt, effectiveExpiresAt, active, code, writeTenant,
            ).run().catch(async () => {
              await db.prepare(
                "UPDATE promotions SET percent = ?, max_discount = ?, min_order = ?, usage_limit = ?, usage_count = 0, starts_at = ?, expires_at = ?, is_active = ? WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
              ).bind(...p.slice(1), effectiveStartsAt, effectiveExpiresAt, active, code, writeTenant).run().catch(async () => {
                if (writeTenant === 'default') {
                  await db.prepare(
                    'UPDATE promotions SET percent = ?, max_discount = ?, min_order = ?, usage_limit = ?, usage_count = 0, expires_at = ?, is_active = ? WHERE UPPER(code) = ?'
                  ).bind(...p.slice(1), effectiveExpiresAt, active, code).run();
                }
              });
            });
          });
        });
      });
      await db.prepare(
        "UPDATE promotions SET used_count = 0 WHERE UPPER(code) = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(code, writeTenant).run().catch(() => {});
      const revived = await findPromoForTenant(db, code, writeTenant);
      return c.json({ success: true, data: revived }, 201);
    }
    const promoId = `promo_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    try {
      await db.prepare(
        `INSERT INTO promotions
          (id, code, percent, max_discount, max_discount_value, min_order, min_order_value,
           usage_limit, max_uses, usage_limit_per_customer, usage_count, current_uses,
           type, discount_type, value, discount_value, starts_at, valid_from, expires_at, valid_to, is_active, tenant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        promoId, code, effectivePercent, effectiveMaxDiscount, effectiveMaxDiscount, effectiveMinOrder, effectiveMinOrder,
        effectiveUsageLimit, effectiveUsageLimit, usageLimitPerCustomer,
        normType, normDiscountType, rawValue, rawValue,
        effectiveStartsAt, effectiveStartsAt, effectiveExpiresAt, effectiveExpiresAt, active, writeTenant,
      ).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO promotions
            (id, code, percent, max_discount, min_order, usage_limit, usage_limit_per_customer, usage_count, type, discount_type, value, discount_value, starts_at, expires_at, is_active, tenant_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          promoId, ...p, usageLimitPerCustomer, normType, normDiscountType, rawValue, rawValue,
          effectiveStartsAt, effectiveExpiresAt, active, writeTenant,
        ).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO promotions
              (id, code, percent, max_discount, min_order, usage_limit, usage_count, type, discount_type, value, discount_value, starts_at, expires_at, is_active, tenant_id)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            promoId, ...p, normType, normDiscountType, rawValue, rawValue,
            effectiveStartsAt, effectiveExpiresAt, active, writeTenant,
          ).run();
        } catch {
          try {
            await db.prepare(
              `INSERT INTO promotions
                (id, code, percent, max_discount, min_order, usage_limit, usage_count, type, value, starts_at, expires_at, is_active, tenant_id)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
            ).bind(
              promoId, ...p, normType, rawValue,
              effectiveStartsAt, effectiveExpiresAt, active, writeTenant,
            ).run();
          } catch {
            try {
              await db.prepare(
                'INSERT INTO promotions (id, code, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active, tenant_id) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)'
              ).bind(promoId, ...p, effectiveStartsAt, effectiveExpiresAt, active, writeTenant).run();
            } catch {
              if (writeTenant !== 'default') return c.json({ success: false, error: 'Failed to create promotion' }, 500);
              await db.prepare(
                'INSERT INTO promotions (code, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)'
              ).bind(...p, effectiveStartsAt, effectiveExpiresAt, active).run().catch(() =>
                db.prepare(
                  'INSERT INTO promotions (code, percent, max_discount, min_order, usage_limit, usage_count, expires_at, is_active) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
                ).bind(...p, effectiveExpiresAt, active).run()
              );
            }
          }
        }
      }
    }

    const created = await findPromoForTenant(db, code, writeTenant);
    return c.json({ success: true, data: created }, 201);
  });

  router.patch('/:code', requirePromoAdminAuth, async (c) => {
    const db = c.env.AURA_DB;
    const rawTenantId = resolvePromoWriteTenantId(c, true);
    const rawParam = c.req.param('code');
    const code = rawParam.toUpperCase();
    const body = await c.req.json() as Partial<CreatePromotionInput>;

    const existing = await findPromoForTenant(db, code, rawTenantId);
    if (!existing) return c.json({ success: false, error: 'Không tìm thấy khuyến mãi' }, 404);
    const writeTenant =
      rawTenantId === '*'
        ? (typeof existing.tenant_id === 'string' && existing.tenant_id.trim()) || 'default'
        : rawTenantId;

    const validationErr = validatePromotionNumericAndDateBounds(body, existing, false);
    if (validationErr) return c.json({ success: false, error: validationErr }, 400);

    const rawPatchBody = body as Record<string, unknown>;
    const rawPerCustomer = rawPatchBody.usage_limit_per_customer;
    let usageLimitPerCustomerPatch: number | null = null;
    if (rawPerCustomer !== undefined && rawPerCustomer !== null) {
      const parsedPerCustomer = Number(rawPerCustomer);
      if (!Number.isFinite(parsedPerCustomer) || parsedPerCustomer < 0) {
        return c.json({ success: false, error: 'Giới hạn lượt dùng mỗi khách phải >= 0' }, 400);
      }
      usageLimitPerCustomerPatch = parsedPerCustomer;
    }

    const hasTypePatch = rawPatchBody.discount_type !== undefined || rawPatchBody.type !== undefined;
    const effectiveIsFixed = hasTypePatch
      ? normalizePromotionDiscountType(rawPatchBody) === 'fixed'
      : normalizePromotionDiscountType(existing) === 'fixed';
    const rawDiscountValPatch =
      rawPatchBody.discount_value !== undefined
        ? Number(rawPatchBody.discount_value)
        : rawPatchBody.value !== undefined
          ? Number(rawPatchBody.value)
          : body.percent !== undefined
            ? Number(body.percent)
            : null;
    const hasValueOrTypePatch = hasTypePatch || rawDiscountValPatch !== null;
    const syncedValuePatch = hasValueOrTypePatch
      ? (rawDiscountValPatch !== null ? rawDiscountValPatch : normalizePromotionDiscountValue(existing))
      : null;
    const nextPercentPatch = hasValueOrTypePatch ? (effectiveIsFixed ? 0 : syncedValuePatch) : null;
    const nextTypePatch = hasTypePatch ? (effectiveIsFixed ? 'fixed' : 'percent') : null;
    const nextDiscountTypePatch = hasTypePatch ? (effectiveIsFixed ? 'fixed_amount' : 'percentage') : null;
    const nextMaxDiscountPatch = (body.max_discount ?? (rawPatchBody.max_discount_value as number | null | undefined) ?? null);
    const nextMinOrderPatch = (body.min_order ?? (rawPatchBody.min_order_value as number | null | undefined) ?? null);
    const nextUsageLimitPatch = (body.usage_limit ?? (rawPatchBody.max_uses as number | null | undefined) ?? null);
    const nextStartsAtPatch = (body.starts_at ?? (rawPatchBody.valid_from as string | null | undefined) ?? null);
    const nextExpiresAtPatch = (body.expires_at ?? (rawPatchBody.valid_to as string | null | undefined) ?? null);

    const whereClause = "WHERE (id = ? OR code = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
    const whereArgs = [rawParam, code, writeTenant];
    const baseFields = [nextPercentPatch, nextMaxDiscountPatch, nextMinOrderPatch, nextUsageLimitPatch];
    const setCols = 'percent = COALESCE(?, percent), max_discount = COALESCE(?, max_discount), min_order = COALESCE(?, min_order), usage_limit = COALESCE(?, usage_limit)';
    const setColsWithPerCustomer = `${setCols}, usage_limit_per_customer = COALESCE(?, usage_limit_per_customer)`;
    const baseFieldsWithPerCustomer = [...baseFields, usageLimitPerCustomerPatch];

    try {
      await db.prepare(
        `UPDATE promotions SET percent = COALESCE(?, percent),
             value = COALESCE(?, value),
             discount_value = COALESCE(?, discount_value),
             type = COALESCE(?, type),
             discount_type = COALESCE(?, discount_type),
             max_discount = COALESCE(?, max_discount),
             max_discount_value = COALESCE(?, max_discount_value),
             min_order = COALESCE(?, min_order),
             min_order_value = COALESCE(?, min_order_value),
             usage_limit = COALESCE(?, usage_limit),
             max_uses = COALESCE(?, max_uses),
             usage_limit_per_customer = COALESCE(?, usage_limit_per_customer),
             starts_at = COALESCE(?, starts_at),
             valid_from = COALESCE(?, valid_from),
             expires_at = COALESCE(?, expires_at),
             valid_to = COALESCE(?, valid_to),
             is_active = COALESCE(?, is_active),
             updated_at = CURRENT_TIMESTAMP
         ${whereClause}`
      ).bind(
        nextPercentPatch, syncedValuePatch, syncedValuePatch, nextTypePatch, nextDiscountTypePatch,
        nextMaxDiscountPatch, nextMaxDiscountPatch, nextMinOrderPatch, nextMinOrderPatch,
        nextUsageLimitPatch, nextUsageLimitPatch, usageLimitPerCustomerPatch,
        nextStartsAtPatch, nextStartsAtPatch, nextExpiresAtPatch, nextExpiresAtPatch,
        body.is_active ?? null, ...whereArgs,
      ).run();
    } catch {
      try {
        await db.prepare(
          `UPDATE promotions
           SET percent = COALESCE(?, percent),
               value = COALESCE(?, value),
               discount_value = COALESCE(?, discount_value),
               type = COALESCE(?, type),
               discount_type = COALESCE(?, discount_type),
               max_discount = COALESCE(?, max_discount),
               min_order = COALESCE(?, min_order),
               usage_limit = COALESCE(?, usage_limit),
               usage_limit_per_customer = COALESCE(?, usage_limit_per_customer),
               starts_at = COALESCE(?, starts_at),
               expires_at = COALESCE(?, expires_at),
               is_active = COALESCE(?, is_active)
           ${whereClause}`
        ).bind(
          nextPercentPatch, syncedValuePatch, syncedValuePatch, nextTypePatch, nextDiscountTypePatch,
          nextMaxDiscountPatch, nextMinOrderPatch, nextUsageLimitPatch, usageLimitPerCustomerPatch,
          nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs,
        ).run();
      } catch {
        try {
          await db.prepare(
            `UPDATE promotions
             SET percent = COALESCE(?, percent),
                 value = COALESCE(?, value),
                 discount_value = COALESCE(?, discount_value),
                 type = COALESCE(?, type),
                 discount_type = COALESCE(?, discount_type),
                 max_discount = COALESCE(?, max_discount),
                 min_order = COALESCE(?, min_order),
                 usage_limit = COALESCE(?, usage_limit),
                 starts_at = COALESCE(?, starts_at),
                 expires_at = COALESCE(?, expires_at),
                 is_active = COALESCE(?, is_active)
             ${whereClause}`
          ).bind(
            nextPercentPatch, syncedValuePatch, syncedValuePatch, nextTypePatch, nextDiscountTypePatch,
            nextMaxDiscountPatch, nextMinOrderPatch, nextUsageLimitPatch,
            nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs,
          ).run();
        } catch {
          try {
            await db.prepare(
              `UPDATE promotions
               SET percent = COALESCE(?, percent),
                   value = COALESCE(?, value),
                   type = COALESCE(?, type),
                   max_discount = COALESCE(?, max_discount),
                   min_order = COALESCE(?, min_order),
                   usage_limit = COALESCE(?, usage_limit),
                   starts_at = COALESCE(?, starts_at),
                   expires_at = COALESCE(?, expires_at),
                   is_active = COALESCE(?, is_active)
               ${whereClause}`
            ).bind(
              nextPercentPatch, syncedValuePatch, nextTypePatch,
              nextMaxDiscountPatch, nextMinOrderPatch, nextUsageLimitPatch,
              nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs,
            ).run();
          } catch {
            try {
              await db.prepare(
                `UPDATE promotions SET ${setColsWithPerCustomer}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active), updated_at = CURRENT_TIMESTAMP ${whereClause}`
              ).bind(...baseFieldsWithPerCustomer, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs).run();
            } catch {
          try {
            await db.prepare(
              `UPDATE promotions SET ${setColsWithPerCustomer}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) ${whereClause}`
            ).bind(...baseFieldsWithPerCustomer, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs).run();
          } catch {
            try {
              await db.prepare(
                `UPDATE promotions SET ${setCols}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active), updated_at = CURRENT_TIMESTAMP ${whereClause}`
              ).bind(...baseFields, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs).run();
            } catch {
              try {
                await db.prepare(
                  `UPDATE promotions SET ${setCols}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) ${whereClause}`
                ).bind(...baseFields, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs).run();
              } catch {
                try {
                  await db.prepare(
                    `UPDATE promotions SET ${setCols}, expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) ${whereClause}`
                  ).bind(...baseFields, nextExpiresAtPatch, body.is_active ?? null, ...whereArgs).run();
                } catch {
                  if (writeTenant === 'default') {
                    await db.prepare(
                      `UPDATE promotions SET ${setColsWithPerCustomer}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) WHERE (id = ? OR code = ?)`
                    ).bind(...baseFieldsWithPerCustomer, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, rawParam, code).run().catch(() =>
                      db.prepare(
                        `UPDATE promotions SET ${setCols}, starts_at = COALESCE(?, starts_at), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) WHERE (id = ? OR code = ?)`
                      ).bind(...baseFields, nextStartsAtPatch, nextExpiresAtPatch, body.is_active ?? null, rawParam, code).run().catch(() =>
                        db.prepare(
                          `UPDATE promotions SET ${setCols}, expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) WHERE (id = ? OR code = ?)`
                        ).bind(...baseFields, nextExpiresAtPatch, body.is_active ?? null, rawParam, code).run().catch(() => {})
                      )
                    );
                  }
                }
              }
            }
          }
        }
      }
      }
      }
    }

    const updated = await findPromoForTenant(db, code, writeTenant);
    return c.json({ success: true, data: updated });
  });

  router.delete('/:code', requirePromoAdminAuth, async (c) => {
    const db = c.env.AURA_DB;
    const rawTenantId = resolvePromoWriteTenantId(c, true);
    const rawParam = c.req.param('code');
    const code = rawParam.toUpperCase();
    const existing = await findPromoForTenant(db, code, rawTenantId);
    const isWelcomeTarget = code === 'WELCOME' || String(existing?.code || '').toUpperCase() === 'WELCOME';
    if (!existing && !isWelcomeTarget) {
      return c.json({ success: false, error: 'Không tìm thấy khuyến mãi' }, 404);
    }
    const writeTenant =
      rawTenantId === '*'
        ? (typeof existing?.tenant_id === 'string' && existing.tenant_id.trim()) || 'default'
        : rawTenantId;

    if (isWelcomeTarget) {
      if (existing) {
        await db.prepare(
          "UPDATE promotions SET is_active = 0 WHERE (id = ? OR UPPER(code) = 'WELCOME') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        )
          .bind(rawParam, writeTenant)
          .run()
          .catch(() => {
            if (writeTenant === 'default') {
              return db.prepare("UPDATE promotions SET is_active = 0 WHERE (id = ? OR UPPER(code) = 'WELCOME')").bind(rawParam).run();
            }
            return null;
          });
      } else {
        const tombstoneId = writeTenant === 'default' ? 'promo_welcome' : `promo_welcome_${writeTenant}`;
        await db.prepare(
          'INSERT INTO promotions (id, code, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active, tenant_id) VALUES (?, ?, 10, 30000, 0, 0, 0, NULL, NULL, 0, ?)'
        )
          .bind(tombstoneId, 'WELCOME', writeTenant)
          .run()
          .catch(() => {
            if (writeTenant === 'default') {
              return db
                .prepare('INSERT INTO promotions (code, percent, max_discount, min_order, usage_limit, usage_count, is_active) VALUES (?, 10, 30000, 0, 0, 0, 0)')
                .bind('WELCOME')
                .run();
            }
            return null;
          });
      }
      return c.json({ success: true, data: null });
    }

    await db.prepare(
      "DELETE FROM promotions WHERE (id = ? OR code = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
    )
      .bind(rawParam, code, writeTenant)
      .run()
      .catch(() => {
        if (writeTenant === 'default') {
          return db.prepare('DELETE FROM promotions WHERE (id = ? OR code = ?)').bind(rawParam, code).run();
        }
        return null;
      });
    return c.json({ success: true, data: null });
  });
}
