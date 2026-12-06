/**
 * Reviews Routes — /api/reviews
 */

import { Hono } from 'hono';
import { verifyGuestOrderToken } from '../../../packages/domain/customer/policies/order-ownership-policy';
import { resolvePilotStore } from '../lib/pilot-store';
import { createReviewSchema } from '../lib/validators';
import { optionalAuth } from '../middleware/auth';
import { getTenantId as getCanonicalTenantId, isHQSuperAdmin } from '../middleware/tenant';
import type { Env } from '../types/env';

function makeReviewId(): string {
  const bytes = new Uint8Array(3);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `rev_${Date.now().toString(36)}${rand}`;
}

function getTenantId(c: {
  env: Env;
  req: { query?: (k: string) => string | undefined; header: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): string {
  // Use session-derived tenant when authenticated; fall back to deployment-bound store only.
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
  // Guests resolve from the middleware-verified Host first (custom domain /
  // platform subdomain / /s/:slug), then the deployment-bound pilot store.
  const hostTenant = typeof c?.get === 'function' ? String(c.get('hostTenantId') ?? '').trim() : '';
  if (hostTenant && hostTenant !== '*' && hostTenant.toLowerCase() !== 'hq') {
    return hostTenant;
  }
  try {
    return resolvePilotStore(c.env);
  } catch {
    return 'default';
  }
}

function resolveReviewTenant(c: {
  env: Env;
  req: { query?: (k: string) => string | undefined; header: (k: string) => string | undefined };
  get: (k: string) => unknown;
}): { ok: true; tenantId: string } | { ok: false; status: 403; error: string } {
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
    return { ok: false, status: 403, error: 'Forbidden: cross-tenant review access denied' };
  }
  const requestedTenant = candidateOverrides[0] || '';
  if (user && !isHQSuperAdmin(user)) {
    const rawUserTenant = String(user.tenantId || user.tenant_id || '').trim();
    const ctxTenant = typeof c?.get === 'function' ? String(c.get('tenantId') || '').trim() : '';
    const userTenant = rawUserTenant || ctxTenant || 'default';
    if (
      rawUserTenant === '*' ||
      rawUserTenant.toLowerCase() === 'hq' ||
      ctxTenant === '*' ||
      ctxTenant.toLowerCase() === 'hq' ||
      (rawUserTenant && ctxTenant && ctxTenant !== rawUserTenant) ||
      requestedTenant === '*' ||
      requestedTenant.toLowerCase() === 'hq' ||
      (requestedTenant && requestedTenant !== userTenant)
    ) {
      return { ok: false, status: 403, error: 'Forbidden: cross-tenant review access denied' };
    }
    return { ok: true, tenantId: userTenant };
  }
  if (!user && (requestedTenant === '*' || requestedTenant.toLowerCase() === 'hq')) {
    return { ok: false, status: 403, error: 'Forbidden: cross-tenant review access denied' };
  }
  const resolved = getTenantId(c);
  return { ok: true, tenantId: resolved.toLowerCase() === 'hq' ? '*' : resolved };
}

function matchesTenantRow(row: unknown, tenantId: string): boolean {
  if (tenantId === '*' || tenantId.toLowerCase() === 'hq') return true;
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  const rawOrderTenant = typeof r.order_tenant_id === 'string' && r.order_tenant_id.trim() ? r.order_tenant_id.trim() : null;
  const rawReviewTenant = typeof r.tenant_id === 'string' && r.tenant_id.trim() ? r.tenant_id.trim() : null;
  const raw = rawOrderTenant ?? rawReviewTenant;
  if (raw === null) return tenantId === 'default';
  return raw === tenantId;
}

interface ReviewRecord {
  id: string;
  order_id: string;
  rating: number;
  comment: string;
  customer_name: string;
  helpful_count?: number;
  created_at: string;
}

export const reviewsRouter = new Hono<{ Bindings: Env }>();
reviewsRouter.use('*', async (c, next) => {
  if (!c.get('user' as never) && (c.req.header('Authorization') || c.req.header('Cookie'))) {
    return optionalAuth()(c, next);
  }
  await next();
});

// POST /api/reviews — submit a review
reviewsRouter.post('/', optionalAuth(), async(c) => {
  const db = c.env.AURA_DB;
  const tenantRes = resolveReviewTenant(c as unknown as Parameters<typeof resolveReviewTenant>[0]);
  if (!tenantRes.ok) {
    return c.json({ success: false, error: tenantRes.error }, tenantRes.status);
  }
  const tenantId = tenantRes.tenantId;
  const auth = c.get('user' as never) as { id?: string; role?: string } | undefined;

  // Rate limit: 5 reviews per hour per IP
  const kv = c.env.AUTH_KV as { get: (k: string) => Promise<string | null>; put: (k: string, v: string, opts?: { expirationTtl?: number }) => Promise<void> } | undefined;
  if (kv) {
    const ip = c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
    const rlKey = `rl:review:${ip}`;
    const cur = parseInt(await kv.get(rlKey) || '0', 10);
    if (cur >= 5) {
      return c.json({ success: false, error: 'Too many reviews, please try again later' }, 429);
    }
    await kv.put(rlKey, String(cur + 1), { expirationTtl: 3600 });
  }

  const body = await c.req.json() as Record<string, unknown>;
  const reviewSubmissionSchema = createReviewSchema.extend({
    order_id: createReviewSchema.shape.order_id.optional().or(createReviewSchema.shape.order_id.transform((v) => v.trim())).optional(),
  });
  const normalizedBody = {
    ...body,
    order_id: typeof body.order_id === 'string' && body.order_id.trim() ? body.order_id.trim() : undefined,
  };
  const parsed = reviewSubmissionSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
  }
  const data = parsed.data;
  const rating = data.rating;

  // Require either auth or a valid order_id
  if (!auth?.id && !data.order_id) {
    return c.json({ success: false, error: 'Authentication required' }, 401);
  }
  const isStaff = Boolean(auth?.role && ['owner', 'manager', 'supervisor', 'admin'].includes(auth.role));
  if (auth?.role && !isStaff && auth.role !== 'customer') {
    return c.json({ success: false, error: 'Forbidden: role cannot submit customer reviews' }, 403);
  }

  // If order_id provided, verify order exists, belongs to tenant, and caller is authorized
  let resolvedOrderTenant: string | undefined;
  if (data.order_id) {
    const cleanOrderId = data.order_id.trim().replace(/^#/, '');
    let orderRow: {
      id: string;
      customer_id?: string | null;
      customer_phone?: string | null;
      status?: string | null;
      tenant_id?: string | null;
    } | null = null;
    try {
      if (tenantId !== '*') {
        orderRow = await db
          .prepare(
            "SELECT id, customer_id, customer_phone, status, tenant_id FROM orders WHERE (id = ?1 OR UPPER(order_number) = UPPER(?1)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2 LIMIT 1"
          )
          .bind(cleanOrderId, tenantId)
          .first<{
            id: string;
            customer_id?: string | null;
            customer_phone?: string | null;
            status?: string | null;
            tenant_id?: string | null;
          }>()
          .catch(() => null);
        if (!orderRow) {
          orderRow = await db
            .prepare(
              "SELECT id, customer_id, customer_phone, status, tenant_id FROM orders WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
            )
            .bind(cleanOrderId, tenantId)
            .first<{
              id: string;
              customer_id?: string | null;
              customer_phone?: string | null;
              status?: string | null;
              tenant_id?: string | null;
            }>()
            .catch(() => null);
        }
      }
      if (!orderRow && (tenantId === '*' || tenantId === 'default')) {
        orderRow = await db
          .prepare('SELECT id, customer_id, customer_phone, status, tenant_id FROM orders WHERE id = ?1 OR UPPER(order_number) = UPPER(?1)')
          .bind(cleanOrderId)
          .first<{
            id: string;
            customer_id?: string | null;
            customer_phone?: string | null;
            status?: string | null;
            tenant_id?: string | null;
          }>()
          .catch(() => null);
      }
      if (!orderRow) {
        orderRow = await db
          .prepare('SELECT id, customer_id, customer_phone, status, tenant_id FROM orders WHERE id = ?')
          .bind(cleanOrderId)
          .first<{
            id: string;
            customer_id?: string | null;
            customer_phone?: string | null;
            status?: string | null;
            tenant_id?: string | null;
          }>()
          .catch(() => null);
      }
      if (!orderRow) {
        orderRow = await db
          .prepare('SELECT id, customer_id, tenant_id FROM orders WHERE id = ?')
          .bind(cleanOrderId)
          .first<{ id: string; customer_id?: string | null; tenant_id?: string | null }>()
          .catch(() =>
            tenantId === 'default' || tenantId === '*'
              ? db
                  .prepare('SELECT id, customer_id FROM orders WHERE id = ?')
                  .bind(cleanOrderId)
                  .first<{ id: string; customer_id?: string | null; tenant_id?: string | null }>()
                  .catch(() =>
                    db
                      .prepare('SELECT id, tenant_id FROM orders WHERE id = ?')
                      .bind(cleanOrderId)
                      .first<{ id: string; customer_id?: string | null; tenant_id?: string | null }>()
                  )
              : null
          );
      }
      if (orderRow?.id) {
        data.order_id = orderRow.id;
      }
    } catch {
      orderRow = null;
    }

    if (!orderRow) {
      const countRow = await db
        .prepare('SELECT COUNT(*) as cnt FROM orders')
        .first<{ cnt?: number }>()
        .catch(() => null);
      const hasOrdersTable = Boolean(countRow && typeof countRow.cnt === 'number');
      if (hasOrdersTable || auth?.id || (tenantId !== 'default' && tenantId !== '*')) {
        return c.json({ success: false, error: 'Order not found' }, 404);
      }
    } else {
      if (!matchesTenantRow(orderRow, tenantId)) {
        return c.json({ success: false, error: 'Order not found' }, 404);
      }
      const rawOrderTenant = typeof orderRow.tenant_id === 'string' ? orderRow.tenant_id.trim() : '';
      if (rawOrderTenant && rawOrderTenant !== '*' && rawOrderTenant.toLowerCase() !== 'hq') {
        resolvedOrderTenant = rawOrderTenant;
      }
      if (
        orderRow.status &&
        ['cancelled', 'canceled', 'failed', 'pending', 'rejected', 'expired', 'refunded'].includes(
          String(orderRow.status).trim().toLowerCase()
        )
      ) {
        return c.json({ success: false, error: 'Order cannot be reviewed in its current status' }, 400);
      }
      if (orderRow.customer_id && !isStaff && (!auth?.id || orderRow.customer_id !== auth.id)) {
        return c.json({ success: false, error: 'Forbidden: not your order' }, 403);
      }
      if (!orderRow.customer_id && !isStaff) {
        const suppliedOrderToken = String(
          c.req.header('X-Order-Token') ||
            c.req.header('x-order-token') ||
            c.req.query('order_token') ||
            body.order_token ||
            body.orderToken ||
            '',
        ).trim();
        let guestTokenVerified = false;
        if (suppliedOrderToken) {
          const tokenRow = await db
            .prepare('SELECT guest_token_hash FROM orders WHERE id = ?')
            .bind(data.order_id)
            .first<{ guest_token_hash?: string | null }>()
            .catch(() => null);
          const storedHash = typeof tokenRow?.guest_token_hash === 'string' ? tokenRow.guest_token_hash.trim() : '';
          if (storedHash) {
            guestTokenVerified = await verifyGuestOrderToken(storedHash, suppliedOrderToken);
          }
          if (!guestTokenVerified) {
            return c.json({ success: false, error: 'Forbidden: invalid guest order token' }, 403);
          }
        }
        if (!guestTokenVerified) {
          return c.json(
            { success: false, error: 'Forbidden: guest order token required to review guest order' },
            403,
          );
        }
      }
    }

    let existingReview: { id: string; order_id?: string; tenant_id?: string | null } | null = null;
    let usedUnscopedReviewFallback = false;
    try {
      existingReview = await db
        .prepare(
          "SELECT id, order_id, tenant_id FROM reviews WHERE order_id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) LIMIT 1"
        )
        .bind(data.order_id, tenantId, tenantId)
        .first<{ id: string; order_id?: string; tenant_id?: string | null }>();
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        usedUnscopedReviewFallback = true;
        existingReview = await db
          .prepare('SELECT id, order_id FROM reviews WHERE order_id = ? LIMIT 1')
          .bind(data.order_id)
          .first<{ id: string; order_id?: string; tenant_id?: string | null }>()
          .catch(() => null);
      }
    }
    const existingMatchesTenant = existingReview
      ? ('tenant_id' in existingReview || usedUnscopedReviewFallback
        ? matchesTenantRow(existingReview, tenantId)
        : true)
      : false;
    if (existingReview && existingMatchesTenant && (!existingReview.order_id || existingReview.order_id === data.order_id)) {
      return c.json({ success: false, error: 'Order has already been reviewed' }, 409);
    }
  }

  const id = makeReviewId();
  const now = new Date().toISOString();
  const effectiveTenant =
    resolvedOrderTenant ||
    (tenantId && tenantId.trim() && tenantId.trim() !== '*' && tenantId.trim().toLowerCase() !== 'hq'
      ? tenantId.trim()
      : 'default');

  const persistedOrderId = data.order_id || null;
  try {
    await db.prepare(
      'INSERT INTO reviews (id, order_id, rating, comment, customer_name, tenant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, persistedOrderId, rating, data.comment || '', data.customer_name || 'Anonymous', effectiveTenant, now).run();
  } catch {
    if (!persistedOrderId && effectiveTenant !== 'default') {
      return c.json({ success: false, error: 'Tenant-scoped standalone reviews require tenant_id column' }, 503);
    }
    await db.prepare(
      'INSERT INTO reviews (id, order_id, rating, comment, customer_name, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(id, persistedOrderId, rating, data.comment || '', data.customer_name || 'Anonymous', now).run();
  }

  const REVIEW_PUBLIC_COLS = 'id, order_id, rating, comment, customer_name, tenant_id, created_at';
  const REVIEW_PUBLIC_COLS_LEGACY = 'id, order_id, rating, comment, customer_name, created_at';
  const row = await db
    .prepare(`SELECT ${REVIEW_PUBLIC_COLS} FROM reviews WHERE id = ?`)
    .bind(id)
    .first<ReviewRecord>()
    .catch(() =>
      db
        .prepare(`SELECT ${REVIEW_PUBLIC_COLS_LEGACY} FROM reviews WHERE id = ?`)
        .bind(id)
        .first<ReviewRecord>()
    );
  return c.json({ success: true, data: row }, 201);
});

// GET /api/reviews — paginated list
reviewsRouter.get('/', async(c) => {
  const db = c.env.AURA_DB;
  const tenantRes = resolveReviewTenant(c as unknown as Parameters<typeof resolveReviewTenant>[0]);
  if (!tenantRes.ok) {
    return c.json({ success: false, error: tenantRes.error }, tenantRes.status);
  }
  const tenantId = tenantRes.tenantId;
  // Guest tenant comes from the Host, so shared caches must key on it too.
  c.header('Vary', 'Host, Authorization, X-Tenant-ID');
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10));
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '20', 10)), 100);
  const ratingFilter = c.req.query('rating');
  let parsedRating: number | undefined;
  if (ratingFilter !== undefined && ratingFilter !== '') {
    const n = Number(ratingFilter);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      return c.json({ success: false, error: 'Rating phải là số nguyên từ 1 đến 5' }, 400);
    }
    parsedRating = n;
  }
  const offset = (page - 1) * limit;
  const REVIEW_SELECT_ALIASED = 'r.id, r.order_id, r.rating, r.comment, r.customer_name, r.tenant_id, COALESCE(r.helpful_count, 0) as helpful_count, r.created_at';
  const REVIEW_SELECT_ALIASED_NO_HELPFUL = 'r.id, r.order_id, r.rating, r.comment, r.customer_name, r.tenant_id, r.created_at';
  const REVIEW_SELECT_ALIASED_LEGACY = 'r.id, r.order_id, r.rating, r.comment, r.customer_name, r.created_at';
  const REVIEW_SELECT = 'id, order_id, rating, comment, customer_name, tenant_id, COALESCE(helpful_count, 0) as helpful_count, created_at';
  const REVIEW_SELECT_LEGACY = 'id, order_id, rating, comment, customer_name, created_at';

  try {
    let joinQuery = `SELECT ${REVIEW_SELECT_ALIASED}, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id WHERE 1=1`;
    const params: unknown[] = [];
    if (parsedRating !== undefined) {
      joinQuery += ' AND r.rating = ?';
      params.push(parsedRating);
    }
    joinQuery += " AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), NULLIF(TRIM(r.tenant_id), ''), 'default') = ?)";
    params.push(tenantId, tenantId);
    joinQuery += ' ORDER BY r.created_at DESC LIMIT 1000';
    let results: Array<ReviewRecord & { order_tenant_id?: string | null }> | undefined;
    try {
      const res = await db.prepare(joinQuery).bind(...params).all<ReviewRecord & { order_tenant_id?: string | null }>();
      results = res.results;
    } catch {
      const noHelpfulQuery = joinQuery.replace(REVIEW_SELECT_ALIASED, REVIEW_SELECT_ALIASED_NO_HELPFUL);
      const noHelpfulRes = await db
        .prepare(noHelpfulQuery)
        .bind(...params)
        .all<ReviewRecord & { order_tenant_id?: string | null }>()
        .catch(() => null);
      if (noHelpfulRes) {
        results = noHelpfulRes.results;
      } else {
        let fallbackJoinQuery = `SELECT ${REVIEW_SELECT_ALIASED_LEGACY}, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id WHERE 1=1`;
        const fallbackParams: unknown[] = [];
        if (parsedRating !== undefined) {
          fallbackJoinQuery += ' AND r.rating = ?';
          fallbackParams.push(parsedRating);
        }
        fallbackJoinQuery += " AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)";
        fallbackParams.push(tenantId, tenantId);
        fallbackJoinQuery += ' ORDER BY r.created_at DESC LIMIT 1000';
        const res = await db
          .prepare(fallbackJoinQuery)
          .bind(...fallbackParams)
          .all<ReviewRecord & { order_tenant_id?: string | null }>()
          .catch(async () => {
            if (tenantId !== 'default' && tenantId !== '*') {
              return { results: [] as Array<ReviewRecord & { order_tenant_id?: string | null }> };
            }
            let legacyJoinQuery = `SELECT ${REVIEW_SELECT_ALIASED_LEGACY}, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id WHERE 1=1`;
            const legacyParams: unknown[] = [];
            if (parsedRating !== undefined) {
              legacyJoinQuery += ' AND r.rating = ?';
              legacyParams.push(parsedRating);
            }
            legacyJoinQuery += ' ORDER BY r.created_at DESC LIMIT 1000';
            return db.prepare(legacyJoinQuery).bind(...legacyParams).all<ReviewRecord & { order_tenant_id?: string | null }>();
          });
        results = res.results;
      }
    }
    const filtered = (results || [])
      .filter((r) => matchesTenantRow(r, tenantId))
      .map(({ order_tenant_id: _ignored, ...rest }) => rest);
    const total = filtered.length;
    const paged = filtered.slice(offset, offset + limit);
    return c.json({
      success: true,
      data: paged,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    });
  } catch {
    try {
      let countQuery = 'SELECT COUNT(*) as total FROM reviews WHERE 1=1';
      let dataQuery = `SELECT ${REVIEW_SELECT} FROM reviews WHERE 1=1`;
      const params: unknown[] = [];

      if (parsedRating !== undefined) {
        countQuery += ' AND rating = ?';
        dataQuery += ' AND rating = ?';
        params.push(parsedRating);
      }

      countQuery += " AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)";
      dataQuery += " AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)";
      params.push(tenantId, tenantId);
      dataQuery += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';

      const { results: countResults } = await db.prepare(countQuery).bind(...params).all<{ total: number }>();
      const total = countResults?.[0]?.total || 0;

      const { results } = await db.prepare(dataQuery).bind(...params, limit, offset).all<ReviewRecord>();
      const filtered = (results || []).filter((r) => !('tenant_id' in r) || matchesTenantRow(r, tenantId));

      return c.json({
        success: true,
        data: filtered,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
      });
    } catch {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({
          success: true,
          data: [],
          pagination: { page, limit, total: 0, totalPages: 0 }
        });
      }
      let countQuery = 'SELECT COUNT(*) as total FROM reviews WHERE 1=1';
      let dataQuery = `SELECT ${REVIEW_SELECT_LEGACY} FROM reviews WHERE 1=1`;
      const params: unknown[] = [];

      if (ratingFilter) {
        countQuery += ' AND rating = ?';
        dataQuery += ' AND rating = ?';
        params.push(parseInt(ratingFilter, 10));
      }

      dataQuery += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';

      const { results: countResults } = await db.prepare(countQuery).bind(...params).all<{ total: number }>();
      const total = countResults?.[0]?.total || 0;

      const { results } = await db.prepare(dataQuery).bind(...params, limit, offset).all<ReviewRecord>();
      const filtered = (results || []).filter((r) => matchesTenantRow(r, tenantId));

      return c.json({
        success: true,
        data: filtered,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
      });
    }
  }
});

// POST /api/reviews/:id/helpful — idempotent helpful vote per customer_id or IP
reviewsRouter.post('/:id/helpful', optionalAuth(), async (c) => {
  const db = c.env.AURA_DB;
  const tenantRes = resolveReviewTenant(c as unknown as Parameters<typeof resolveReviewTenant>[0]);
  if (!tenantRes.ok) {
    return c.json({ success: false, error: tenantRes.error }, tenantRes.status);
  }
  const tenantId = tenantRes.tenantId === '*' ? 'default' : tenantRes.tenantId;
  const reviewId = (c.req.param('id') || '').trim();
  if (!reviewId) {
    return c.json({ success: false, error: 'Missing review id' }, 400);
  }

  const review = await db
    .prepare(
      "SELECT id, tenant_id, COALESCE(helpful_count, 0) as helpful_count FROM reviews WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) LIMIT 1"
    )
    .bind(reviewId, tenantRes.tenantId, tenantRes.tenantId)
    .first<{ id: string; tenant_id?: string | null; helpful_count?: number }>()
    .catch(() =>
      db
        .prepare('SELECT id FROM reviews WHERE id = ? LIMIT 1')
        .bind(reviewId)
        .first<{ id: string; tenant_id?: string | null; helpful_count?: number }>()
        .catch(() => null)
    );

  if (!review || !matchesTenantRow(review, tenantRes.tenantId)) {
    return c.json({ success: false, error: 'Review not found' }, 404);
  }

  const auth = c.get('user' as never) as { id?: string } | undefined;
  const ip =
    c.req.header('CF-Connecting-IP') ||
    c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown';
  const voterKey = auth?.id ? `customer:${auth.id}` : `ip:${ip}`;
  const effectiveTenant =
    (typeof review.tenant_id === 'string' && review.tenant_id.trim()) || tenantId;

  try {
    const existingVote = await db
      .prepare(
        'SELECT review_id FROM review_helpful_votes WHERE tenant_id = ? AND review_id = ? AND voter_key = ? LIMIT 1'
      )
      .bind(effectiveTenant, reviewId, voterKey)
      .first<{ review_id: string }>();

    if (existingVote) {
      return c.json({
        success: true,
        data: {
          review_id: reviewId,
          helpful_count: Number(review.helpful_count ?? 0),
          already_voted: true,
        },
      });
    }

    const insertRes = await db
      .prepare(
        'INSERT OR IGNORE INTO review_helpful_votes (tenant_id, review_id, voter_key) VALUES (?, ?, ?)'
      )
      .bind(effectiveTenant, reviewId, voterKey)
      .run();

    const insertedChanges = Number((insertRes as { meta?: { changes?: number }; changes?: number } | undefined)?.meta?.changes ?? (insertRes as { changes?: number } | undefined)?.changes ?? 0);
    if (insertedChanges > 0) {
      // Atomic update: recompute count from vote table, scoped to tenant
      await db
        .prepare(`UPDATE reviews SET helpful_count = (SELECT COUNT(*) FROM review_helpful_votes WHERE tenant_id = ? AND review_id = ?) WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
        .bind(effectiveTenant, reviewId, reviewId, effectiveTenant)
        .run();
    }

    const updated = await db
      .prepare('SELECT COALESCE(helpful_count, 0) as helpful_count FROM reviews WHERE id = ?')
      .bind(reviewId)
      .first<{ helpful_count: number }>();

    return c.json({
      success: true,
      data: {
        review_id: reviewId,
        helpful_count: Number(updated?.helpful_count ?? 0),
        already_voted: false,
      },
    });
  } catch {
    return c.json({ success: false, error: 'Failed to record helpful vote' }, 500);
  }
});

// GET /api/reviews/stats — aggregate statistics
reviewsRouter.get('/stats', async(c) => {
  const db = c.env.AURA_DB;
  const tenantRes = resolveReviewTenant(c as unknown as Parameters<typeof resolveReviewTenant>[0]);
  if (!tenantRes.ok) {
    return c.json({ success: false, error: tenantRes.error }, tenantRes.status);
  }
  const tenantId = tenantRes.tenantId;
  // Guest tenant comes from the Host, so shared caches must key on it too.
  c.header('Vary', 'Host, Authorization, X-Tenant-ID');
  try {
    let results: Array<{ rating: number; tenant_id?: string | null; order_tenant_id?: string | null }> | undefined;
    try {
      const res = await db
        .prepare(
          "SELECT r.rating, r.tenant_id, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id WHERE (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), NULLIF(TRIM(r.tenant_id), ''), 'default') = ?) LIMIT 1000"
        )
        .bind(tenantId, tenantId)
        .all<{ rating: number; tenant_id?: string | null; order_tenant_id?: string | null }>();
      results = res.results;
    } catch {
      try {
        const res = await db
          .prepare(
            "SELECT r.rating, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id WHERE (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?) LIMIT 1000"
          )
          .bind(tenantId, tenantId)
          .all<{ rating: number; order_tenant_id?: string | null }>();
        results = res.results;
      } catch {
        if (tenantId === 'default' || tenantId === '*') {
          const res = await db
            .prepare('SELECT r.rating, o.tenant_id as order_tenant_id FROM reviews r LEFT JOIN orders o ON o.id = r.order_id LIMIT 1000')
            .all<{ rating: number; order_tenant_id?: string | null }>();
          results = res.results;
        } else {
          throw new Error('reviews_stats_fallback_required');
        }
      }
    }
    const filtered = (results || []).filter((r) => matchesTenantRow(r, tenantId));
    const totalReviews = filtered.length;
    const avg = totalReviews > 0
      ? filtered.reduce((acc, r) => acc + Number(r.rating || 0), 0) / totalReviews
      : 0;
    return c.json({
      success: true,
      data: {
        total_reviews: totalReviews,
        average_rating: Math.round(avg * 10) / 10
      }
    });
  } catch {
    try {
      const row = await db.prepare(
        "SELECT COUNT(*) as total_reviews, COALESCE(AVG(rating), 0) as average_rating FROM reviews WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
      ).bind(tenantId, tenantId).first<{ total_reviews: number; average_rating: number }>();

      return c.json({
        success: true,
        data: {
          total_reviews: row?.total_reviews || 0,
          average_rating: row ? Math.round(row.average_rating * 10) / 10 : 0
        }
      });
    } catch {
      if (tenantId !== 'default' && tenantId !== '*') {
        return c.json({
          success: true,
          data: {
            total_reviews: 0,
            average_rating: 0
          }
        });
      }
      const row = await db.prepare(
        'SELECT COUNT(*) as total_reviews, COALESCE(AVG(rating), 0) as average_rating FROM reviews'
      ).first<{ total_reviews: number; average_rating: number }>();

      return c.json({
        success: true,
        data: {
          total_reviews: row?.total_reviews || 0,
          average_rating: row ? Math.round(row.average_rating * 10) / 10 : 0
        }
      });
    }
  }
});
