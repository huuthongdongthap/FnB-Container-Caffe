/**
 * F&B Caffe Container — Cloudflare Worker
 * Unified Hono router — all routes mounted here
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { errorHandler } from './middleware/error-handler';
import { correlationId } from './middleware/correlation-id';
import { requestMetrics } from './middleware/request-metrics';
import { securityHeaders } from './middleware/security-headers';
import { orderBodyLimit, authBodyLimit, paymentBodyLimit, defaultBodyLimit } from './middleware/body-limit';
import { optionalAuth, requireAuth } from './middleware/auth';
import { tenantMiddleware } from './middleware/tenant';
import { hostTenantMiddleware } from './middleware/host-tenant';
import { saasWriteGuard } from './middleware/saas-write-guard';
import { withPrimarySession } from './lib/db';
import { OrderBroadcaster } from './do/OrderBroadcaster';
import { handleScheduled } from './scheduled';
import type { Env } from './types/env';

// ── Sub-Routers ──
import { customerMenuRouter } from './routes/customer-menu';
import { authEndpointsRouter } from './routes/auth-endpoints';
import { staffMobileRouter } from './routes/staff-mobile';
import { ordersUnifiedRouter } from './routes/orders-unified';
import { kdsOrdersRouter } from './routes/kds-orders';
import { COD_COLLECTION_ROLES, KDS_ROLES } from './routes/orders-hono-handlers/kds-handlers';
import { handleRealtimeChannel } from './routes/realtime-orders';
import { kdsStreamRouter } from '@aura/domain-kitchen';
import { registerFeatureRoutes } from './routes/features-router';
import { registerIntegrationRoutes } from './routes/integrations-router';
import { subscriptionsRouter } from './routes/subscriptions';
import { leadsRouter } from './routes/leads';

// ── OpenAPI & Docs ──
import { openApiApp } from './lib/openapi';
import { openApiTableZonesRouter } from './routes/openapi-tables';
import { openApiSopRouter } from './routes/openapi-sop';
import { sopMobileRouter } from './routes/sop-mobile';

const app = new Hono<{ Bindings: Env }>();

// ── CORS allowlist ──
const ALLOWED_ORIGIN_PATTERNS = [
  /^https:\/\/fnb-caffe-container\.pages\.dev$/,
  /^https:\/\/[a-z0-9-]+\.fnb-caffe-container\.pages\.dev$/,
  /^https:\/\/(www\.)?auraspace\.cafe$/,
  /^https:\/\/[a-z0-9-]+\.auraspace\.cafe$/,
  /^https:\/\/(www\.)?auracafe\.vn$/,
  /^https:\/\/[a-z0-9-]+\.auracafe\.vn$/
];

const DEV_LOCALHOST_ORIGIN_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/
];

const customDomainCorsCache = new Map<string, { allowed: boolean; expiresAt: number }>();
const CUSTOM_DOMAIN_CORS_TTL_MS = 60_000;
const CUSTOM_DOMAIN_CORS_CACHE_MAX_ENTRIES = 500;

function cacheCustomDomainCorsResult(hostname: string, allowed: boolean): void {
  const now = Date.now();
  for (const [key, entry] of customDomainCorsCache) {
    if (entry.expiresAt <= now) customDomainCorsCache.delete(key);
  }
  while (customDomainCorsCache.size >= CUSTOM_DOMAIN_CORS_CACHE_MAX_ENTRIES) {
    const oldestKey = customDomainCorsCache.keys().next().value;
    if (!oldestKey) break;
    customDomainCorsCache.delete(oldestKey);
  }
  customDomainCorsCache.set(hostname, { allowed, expiresAt: now + CUSTOM_DOMAIN_CORS_TTL_MS });
}

async function isVerifiedCustomDomainOrigin(origin: string, env: Env | undefined): Promise<boolean> {
  if (!origin.startsWith('https://')) return false;
  let hostname = '';
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!hostname) return false;
  const cached = customDomainCorsCache.get(hostname);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.allowed;
  }
  const db = env?.AURA_DB ?? (env as unknown as Record<string, unknown> | undefined)?.DB as Env['AURA_DB'] | undefined;
  if (!db) return false;
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM tenant_domains d JOIN saas_tenants t ON t.id = d.tenant_id WHERE LOWER(d.domain) = ? AND d.status = 'verified' AND t.status IN ('active', 'trial') LIMIT 1")
      .bind(hostname)
      .first<{ ok: number }>();
    const allowed = Boolean(row?.ok);
    cacheCustomDomainCorsResult(hostname, allowed);
    return allowed;
  } catch {
    return false;
  }
}

const requestCorsAllowedOrigin = new WeakMap<Request, string>();

app.use('/*', async (c, next) => {
  const origin = c.req.header('Origin') || '';
  if (
    origin &&
    !ALLOWED_ORIGIN_PATTERNS.some((rx) => rx.test(origin)) &&
    origin.startsWith('https://')
  ) {
    if (await isVerifiedCustomDomainOrigin(origin, c.env)) {
      requestCorsAllowedOrigin.set(c.req.raw, origin);
    }
  }
  await next();
});

app.use('/*', cors({
  origin: (origin: string, c) => {
    if (!origin) return false;
    if (ALLOWED_ORIGIN_PATTERNS.some((rx) => rx.test(origin))) {
      return origin;
    }
    if (requestCorsAllowedOrigin.get(c.req.raw) === origin) {
      return origin;
    }
    const envName = String((c.env as Record<string, unknown> | undefined)?.ENVIRONMENT || '').toLowerCase();
    if ((envName === 'development' || envName === 'test') && DEV_LOCALHOST_ORIGIN_PATTERNS.some((rx) => rx.test(origin))) {
      return origin;
    }
    return false;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: [
    'Content-Type',
    'Authorization',
    'X-Session-ID',
    'X-Reset-Key',
    'X-Request-ID',
    'Idempotency-Key',
    'X-Tenant-ID',
    'X-Tenant-Slug',
    'X-Order-Token',
    'X-Local-ID',
    'X-Edge-Telemetry-Secret',
    'If-Match'
  ],
  exposeHeaders: ['X-Request-ID'],
  credentials: true,
  maxAge: 86400
} as Parameters<typeof cors>[0]));

// ── Global Middleware ──
app.use('*', async (c, next) => {
  if (typeof c.env?.AURA_DB?.withSession === 'function') {
    const pinned = withPrimarySession(c.env.AURA_DB);
    if (pinned !== c.env.AURA_DB) {
      const envProto = Object.getPrototypeOf(c.env) ?? Object.prototype;
      const clonedEnv = Object.assign(Object.create(envProto), c.env, {
        AURA_DB: pinned,
        ...((c.env as unknown as Record<string, unknown>).DB === c.env.AURA_DB ? { DB: pinned } : {}),
      });
      c.env = clonedEnv;
    }
  }
  await next();
});
app.use('*', correlationId());
app.use('*', securityHeaders());
app.use('*', requestMetrics());
app.use('*', hostTenantMiddleware);
// Body ceilings MUST run before saasWriteGuard so oversized payloads are rejected
// with 413 before any middleware or route handler parses JSON.
app.use('/api/orders/*', orderBodyLimit());
app.use('/api/orders', orderBodyLimit());
app.use('/api/kds/orders/*', orderBodyLimit());
app.use('/api/auth/*', authBodyLimit());
app.use('/mobile/*', authBodyLimit());
app.use('/api/webhooks/*', paymentBodyLimit());
app.use('/api/webhook/*', paymentBodyLimit());
app.use('/api/payments/*', paymentBodyLimit());
app.use('/api/payment/*', paymentBodyLimit());
app.use('/api/*', defaultBodyLimit());
app.use('*', saasWriteGuard);
app.onError(errorHandler);

// ── Menu & Unified Orders Router (Single Runtime Owner) ──
app.route('/api/menu', customerMenuRouter);

// ── Orders KDS & Realtime ──

app.use('/api/orders/kds', requireAuth(KDS_ROLES));
app.use('/api/orders/kds/*', requireAuth(KDS_ROLES));
app.use('/api/orders/kds', tenantMiddleware);
app.use('/api/orders/kds/*', tenantMiddleware);
app.use('/api/kds/orders', requireAuth(KDS_ROLES));
app.use('/api/kds/orders/*', requireAuth(KDS_ROLES));
app.use('/api/kds/orders', tenantMiddleware);
app.use('/api/kds/orders/*', tenantMiddleware);
app.use('/api/orders/:id/mark-cod-paid', requireAuth(COD_COLLECTION_ROLES));
app.use('/api/orders/:id/mark-cod-paid', tenantMiddleware);
app.route('/api/orders', ordersUnifiedRouter);
// Mount the static SSE endpoint before the dynamic /:id order routes.
app.route('/api/kds/orders', kdsStreamRouter);
// The KDS queue is the only other consumer of this prefix, so it gets its own
// router instead of re-mounting the whole unified orders surface here.
app.route('/api/kds/orders', kdsOrdersRouter);
app.get('/api/realtime/:channelId', optionalAuth(), tenantMiddleware, (c) => {
  const user = c.get('user');
  if (user) {
    const channelId = c.req.param('channelId');
    const rawUserTenant = (user as { tenantId?: string; tenant_id?: string }).tenantId ??
      (user as { tenantId?: string; tenant_id?: string }).tenant_id;
    const tenantId = (rawUserTenant && String(rawUserTenant).trim()) || 'default';
    const role = String(user.role || '').trim().toLowerCase();
    const isHq = (role === 'owner' || role === 'admin') && (tenantId === 'hq' || tenantId === '*');
    const requestedTenant = (
      c.req.query('tenant_id') ||
      c.req.query('tenantId') ||
      c.req.query('store_id') ||
      c.req.query('storeId') ||
      c.req.header('X-Tenant-ID') ||
      c.req.header('x-tenant-id') ||
      ''
    ).trim();
    if (!isHq && (tenantId === '*' || (requestedTenant && requestedTenant !== tenantId))) {
      return c.json({ success: false, error: 'Không đủ quyền truy cập kênh thời gian thực của cửa hàng khác' }, 403);
    }
    const effectiveTenant = isHq ? (requestedTenant || c.get('tenantId') || tenantId) : tenantId;
    const isDefaultStoreUnprefixed = effectiveTenant === 'default' && !channelId.includes(':');
    if (
      effectiveTenant !== '*' &&
      channelId !== effectiveTenant &&
      !channelId.startsWith(`${effectiveTenant}:`) &&
      !isDefaultStoreUnprefixed
    ) {
      return c.json({ success: false, error: 'Không đủ quyền truy cập kênh thời gian thực của cửa hàng khác' }, 403);
    }
  }
  return handleRealtimeChannel(c);
});

// ── Auth & Mobile ──
app.route('/api/auth', authEndpointsRouter);
app.route('/mobile', staffMobileRouter);
app.route('/api/sop', sopMobileRouter);
app.get('/sw-mobile.js', (c) => c.text('/* Service Worker at /sw-mobile.js — managed by public/sw-mobile.js */', 200, { 'Content-Type': 'application/javascript' }));

// ── Domain Features & External Integrations ──
app.route('/api/subscriptions', subscriptionsRouter);
app.route('/api/leads', leadsRouter);
registerFeatureRoutes(app);
registerIntegrationRoutes(app);

// ── OpenAPI Sub-Routers & Docs ──
// Mount only non-overlapping zone + SOP routes; all other OpenAPI sub-routers are mounted inside openApiApp.
app.route('/', openApiTableZonesRouter);
app.route('/', openApiSopRouter);
app.route('/', openApiApp);

// ── API v1 alias ──
// Rewrite `/api/v1` to `/api` before dispatch so global middlewares (CORS, rate limits,
// CSRF, SaaS write guard) execute once per request and request bodies are never consumed twice.
const rawAppFetch = app.fetch.bind(app);
const dispatchRequest = (
  request: Request,
  env?: Env,
  ctx?: ExecutionContext
): Response | Promise<Response> => {
  const url = new URL(request.url);
  if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) {
    url.pathname = url.pathname.replace(/^\/api\/v1/, '/api');
    return rawAppFetch(new Request(url.toString(), request), env, ctx);
  }
  return rawAppFetch(request, env, ctx);
};
app.fetch = dispatchRequest as typeof app.fetch;

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => dispatchRequest(request, env, ctx),
  scheduled: handleScheduled,
};
export { app };
export { handleScheduled as scheduled };
export { OrderBroadcaster };
