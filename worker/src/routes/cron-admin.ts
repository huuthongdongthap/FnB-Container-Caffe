/**
 * Cron + admin debug routes — extracted from src/index.ts so the entry
 * module stays a thin router table instead of a 600-line handler dump.
 *
 * All handlers are secret-protected (cron) or owner-only (debug).
 */

import type { Hono } from 'hono';
import { timingSafeEqual } from '@aura/domain-security';
import type { Env } from '../types/env';
import { requireAuth } from '../middleware/auth';
import { audit } from '../middleware/audit-log';
import { createLogger } from '../middleware/logger';
import { getTenantId, matchesTenantRow } from '../lib/db';
import { createAlertDispatcher } from '../lib/alert-dispatcher';
import { notifyTelegram } from '@aura/domain-order';
import { sendZNS } from './zalo';
import { sendCashbackExpiryWarnings, checkInventoryAlerts } from './cron';

const log = createLogger({ route: 'cron-admin' });

async function checkCronSecret(c: {
  env: Env;
  req: { query: (_k: string) => string | undefined; header: (_k: string) => string | undefined };
}): Promise<boolean> {

  if (!c.env.CRON_SECRET) {
    return false;
  } // not configured — fail-closed
  const secret = c.req.header('X-Cron-Secret');
  if (!secret) {
    return false;
  }
  return timingSafeEqual(secret, c.env.CRON_SECRET);
}

async function sendTelegram(
  env: Env,
  msg: string,
  _sev?: string,
): Promise<void> {
  const tgToken = env.TELEGRAM_BOT_TOKEN;
  const tgChatId = env.TELEGRAM_CHAT_ID;
  if (!tgToken || !tgChatId) {
    return;
  }
  const res = await fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: tgChatId, text: msg, parse_mode: 'Markdown' }),
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) {
    log.error('telegram_send_failed', { status: res.status });
    throw new Error(`Telegram API returned ${res.status}`);
  }
}

function extractCronAdminTenantOverride(c: {
  req: { query: (_k: string) => string | undefined; header: (_k: string) => string | undefined };
}): string {
  const candidates = [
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
  if (new Set(candidates).size > 1) {
    return '__CONFLICT__';
  }
  return candidates[0] || '';
}

function hasCrossTenantOverride(c: {
  get?: (_k: string) => unknown;
  req: { query: (_k: string) => string | undefined; header: (_k: string) => string | undefined };
}): boolean {
  const headerOrQueryTenant = extractCronAdminTenantOverride(c);
  if (headerOrQueryTenant === '__CONFLICT__') return true;
  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as
    | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  if (!user) return false;
  const userTenant = (user.tenantId ?? user.tenant_id ?? '').trim();
  const isOwnerOrAdmin = user.role === 'owner' || user.role === 'admin';
  const isStrictHq =
    isOwnerOrAdmin && (userTenant.toLowerCase() === 'hq' || userTenant === '*' || user.id === 'own-hq');
  if (isStrictHq) return false;
  if (userTenant === '*' || userTenant.toLowerCase() === 'hq') return true;
  if (!headerOrQueryTenant) return false;
  if (headerOrQueryTenant === '*' || headerOrQueryTenant.toLowerCase() === 'hq') return true;
  const boundTenant = userTenant || 'default';
  return headerOrQueryTenant !== boundTenant;
}

function resolveCronAdminTenant(c: {
  get?: (_k: string) => unknown;
  req: { query: (_k: string) => string | undefined; header: (_k: string) => string | undefined };
}): string {
  const user = (typeof c.get === 'function' ? c.get('user') : undefined) as
    | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  const userTenant = (user?.tenantId ?? user?.tenant_id ?? '').trim();
  const isStrictHq =
    (user?.role === 'owner' || user?.role === 'admin') &&
    (userTenant.toLowerCase() === 'hq' || userTenant === '*');
  const headerOrQueryTenant = extractCronAdminTenantOverride(c);
  const getSafeTenantId = () => getTenantId(c as unknown as Parameters<typeof getTenantId>[0]);
  const raw =
    (headerOrQueryTenant && headerOrQueryTenant !== '__CONFLICT__' ? headerOrQueryTenant : '') ||
    (isStrictHq ? (getSafeTenantId() || '*') : (userTenant || getSafeTenantId() || 'default'));
  return raw.toLowerCase() === 'hq' ? '*' : raw;
}

export function registerCronAdminRoutes(app: Hono<{ Bindings: Env }>): void {
  // ── Cron: Alert dispatch (protected by shared secret) ──
  app.get('/cron/alerts', async(c) => {
    if (!(await checkCronSecret(c))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const rawTenant = extractCronAdminTenantOverride(c);
    if (rawTenant === '__CONFLICT__') {
      return c.json({ error: 'Cross-tenant access denied' }, 403);
    }
    const scopedTenant = rawTenant ? (rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant) : undefined;
    const inventoryAlerts = await checkInventoryAlerts(
      c.env as unknown as Record<string, unknown>,
      scopedTenant || '*'
    ).catch(() => 0);
    const fired = await createAlertDispatcher(c.env.AURA_DB, scopedTenant).dispatchAlerts((msg, sev) =>
      sendTelegram(c.env, msg, sev)
    );
    return c.json({ fired, inventory_alerts: inventoryAlerts, at: new Date().toISOString() });
  });

  // ── Cron: Inventory low-stock alert scan (protected by shared secret) ──
  app.get('/cron/inventory-alerts', async(c) => {
    if (!(await checkCronSecret(c))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const rawTenant = extractCronAdminTenantOverride(c);
    if (rawTenant === '__CONFLICT__') {
      return c.json({ error: 'Cross-tenant access denied' }, 403);
    }
    const scopedTenant = rawTenant ? (rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant) : '*';
    const notified = await checkInventoryAlerts(c.env as unknown as Record<string, unknown>, scopedTenant);
    return c.json({ ok: true, notified, at: new Date().toISOString() });
  });

  // ── Cron: Daily digest (triggered hourly, dispatched only at 21:00 ICT) ──
  app.get('/cron/digest', async(c) => {
    if (!(await checkCronSecret(c))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const ictHour = parseInt(
      new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hour12: false }),
      10
    );
    if (ictHour !== 21) {
      return c.json({ skipped: true, reason: 'Not digest time', ictHour });
    }
    const rawTenant = extractCronAdminTenantOverride(c);
    if (rawTenant === '__CONFLICT__') {
      return c.json({ error: 'Cross-tenant access denied' }, 403);
    }
    const scopedTenant = rawTenant ? (rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant) : undefined;
    const businessDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
    const digestTenantKey = scopedTenant || 'default';
    const digestIdempotencyKey = `cron:digest:${digestTenantKey}:${businessDate}`;
    const kv = c.env.AUTH_KV ?? c.env.AURA_KV;
    if (kv && typeof kv.get === 'function') {
      const alreadySent = await kv.get(digestIdempotencyKey).catch(() => null);
      if (alreadySent) {
        return c.json({ skipped: true, reason: 'Digest already dispatched for business date', businessDate, tenantId: digestTenantKey });
      }
    }
    await createAlertDispatcher(c.env.AURA_DB, scopedTenant).dispatchDigest((msg) => sendTelegram(c.env, msg));
    if (kv && typeof kv.put === 'function') {
      await kv.put(digestIdempotencyKey, new Date().toISOString(), { expirationTtl: 86400 }).catch(() => {});
    }
    return c.json({ ok: true, at: new Date().toISOString(), businessDate });
  });

  // ── Dev: Simulate PayOS webhook + Telegram (owner/admin, disabled in production) ──
  app.post('/api/test/telegram-sim', requireAuth(['owner', 'admin']), audit('test_telegram_sim'), async(c) => {
    if (String(c.env.ENVIRONMENT || '').trim().toLowerCase() === 'production') {
      return c.json({ error: 'Not found' }, 404);
    }
    try {
      if (hasCrossTenantOverride(c)) {
        return c.json({ error: 'Cross-tenant access denied' }, 403);
      }
      const body = await c.req.json<{ order_id?: string }>();
      if (!body.order_id) {
        return c.json({ error: 'Missing order_id' }, 400);
      }
      const tenantId = resolveCronAdminTenant(c);
      const order = await (
        tenantId && tenantId !== '*'
          ? c.env.AURA_DB.prepare(
              "SELECT * FROM orders WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
            ).bind(body.order_id, tenantId).first<Record<string, unknown>>().catch(() =>
              tenantId === 'default'
                ? c.env.AURA_DB.prepare('SELECT * FROM orders WHERE id = ?').bind(body.order_id).first<Record<string, unknown>>()
                : Promise.resolve(null)
            )
          : c.env.AURA_DB.prepare('SELECT * FROM orders WHERE id = ?').bind(body.order_id).first<Record<string, unknown>>()
      );
      if (!order || !matchesTenantRow(order, tenantId)) {
        return c.json({ error: 'Order not found' }, 404);
      }
      let parsedItems: unknown[] = [];
      try {
        const raw = JSON.parse((order.items as string) || '[]');
        parsedItems = Array.isArray(raw) ? raw : [];
      } catch {
        parsedItems = [];
      }
      const tgPromise = notifyTelegram(c.env as unknown as Record<string, unknown>, {
        id: order.id as string,
        items: parsedItems,
        total: order.total as number,
        customer_name: order.customer_name as string,
        customer_phone: order.customer_phone as string,
        customer_address: order.customer_address as string,
        payment_method: order.payment_method as string,
        notes: order.notes as string
      }).catch((e: Error) => log.error('Telegram test error:', { message: e.message }));
      let waitUntilScheduled = false;
      try {
        if (c.executionCtx?.waitUntil) {
          c.executionCtx.waitUntil(tgPromise);
          waitUntilScheduled = true;
        }
      } catch {
        waitUntilScheduled = false;
      }
      if (!waitUntilScheduled) {
        await tgPromise;
      }
      return c.json({ ok: true, message: 'Telegram sent' });
    } catch (err) {
      log.error('telegram_sim_error', { message: (err as Error).message });
      return c.json({ error: 'Failed to simulate Telegram notification' }, 500);
    }
  });

  // ── Admin: Test Zalo ZNS (owner/admin, disabled in production) ──
  app.post('/api/test/zalo-zns', requireAuth(['owner', 'admin']), audit('test_zalo_zns'), async(c) => {
    if (String(c.env.ENVIRONMENT || '').trim().toLowerCase() === 'production') {
      return c.json({ error: 'Not found' }, 404);
    }
    try {
      if (hasCrossTenantOverride(c)) {
        return c.json({ error: 'Cross-tenant access denied' }, 403);
      }
      const { phone, template } = await c.req.json<{ phone?: string; template?: string }>();
      if (!phone || !template) {
        return c.json({ error: 'phone and template required' }, 400);
      }
      const tenantId = resolveCronAdminTenant(c);
      const result = await sendZNS(c.env as unknown as Record<string, unknown>, {
        phone,
        template_key: template,
        data: { name: 'Test Member', member_id: 'AC000001', balance: 50000, amount: 12000, order_id: 'test123', days: 7 },
        tenantId
      });
      return c.json(result);
    } catch (err) {
      log.error('zalo_zns_test_error', { message: (err as Error).message });
      return c.json({ error: 'Failed to send test Zalo ZNS' }, 500);
    }
  });

  // ── Admin: Manual cashback expiry warning run ──
  app.post('/api/admin/zalo/send-expiry-warnings', requireAuth(['owner', 'admin', 'manager', 'supervisor']), audit('send_expiry_warnings'), async(c) => {
    if (hasCrossTenantOverride(c)) {
      return c.json({ error: 'Cross-tenant access denied' }, 403);
    }
    const result = await sendCashbackExpiryWarnings(c.env as unknown as Record<string, unknown>, resolveCronAdminTenant(c));
    return c.json({ ok: true, ...result });
  });

  // ── Admin: Manual inventory alert scan ──
  app.post('/api/admin/inventory/check-alerts', requireAuth(['owner', 'admin', 'manager', 'supervisor']), audit('check_inventory_alerts'), async(c) => {
    if (hasCrossTenantOverride(c)) {
      return c.json({ error: 'Cross-tenant access denied' }, 403);
    }
    const notified = await checkInventoryAlerts(c.env as unknown as Record<string, unknown>, resolveCronAdminTenant(c));
    return c.json({ ok: true, notified });
  });
}
