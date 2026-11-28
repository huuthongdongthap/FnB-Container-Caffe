/**
 * External Integration Routers (ERPNext, Mautic, Mixpost, Zalo, Home Assistant, TastyIgniter, Frigate)
 */

import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth';
import { getTenantId } from '../middleware/tenant';
import { handleErpnextRequest } from './erpnext';
import { handleErpnextPosRequest } from './erpnext-pos';
import { handleErpnextInvoicesRequest } from './erpnext-invoices';
import { erpnextSyncRoutes } from './erpnext-sync';
import { customerRoutes } from './erpnext/customers';
import { vendorRoutes } from './erpnext/vendors';
import { expenseRoutes } from './erpnext/expenses';
import { handleMauticBridgeRequest } from './mautic-bridge';
import { handleMixpostRequest, mixpostRouter } from './mixpost';
import { createHARouter } from './homeassistant';
import { createTIRoutes } from './integrations/tastyigniter';
import { createFrigateRoutes } from './integrations/frigate';
import { createWifiRoutes } from './wifi';
import type { Env } from '../types/env';

/**
 * Public integration endpoints are reachable without a session, so the tenant
 * must come from the Host verified by `hostTenantMiddleware` instead of the
 * session resolver (which would silently fall back to the flagship store).
 */
function resolveGuestTenant(c: import('hono').Context<{ Bindings: Env }>): string | undefined {
  const hostTenant = String(c.get('hostTenantId' as never) ?? '').trim();
  if (hostTenant && hostTenant !== '*' && hostTenant.toLowerCase() !== 'hq') return hostTenant;
  return undefined;
}

export function registerIntegrationRoutes(app: Hono<{ Bindings: Env }>): void {
  // ERPNext Integration (register specific sub-routes before catch-all /api/erpnext/*)
  app.use('/api/erpnext/*', requireAuth(['owner', 'manager', 'supervisor', 'staff', 'admin']));
  erpnextSyncRoutes(app);
  customerRoutes(app);
  vendorRoutes(app);
  expenseRoutes(app);
  app.all('/api/erpnext/*', (c) => handleErpnextRequest(c.req.raw, c.env as unknown as Record<string, unknown>, getTenantId(c)));
  const erpnextPosAuth = requireAuth(['owner', 'manager', 'supervisor', 'staff', 'admin']);
  app.use('/api/erpnext-pos/*', async (c, next) => {
    if (c.req.path === '/api/erpnext-pos/webhook' || c.req.path.endsWith('/erpnext-pos/webhook')) {
      return next();
    }
    return erpnextPosAuth(c, next);
  });
  app.all('/api/erpnext-pos/*', (c) =>
    handleErpnextPosRequest(
      c.req.raw,
      c.env as unknown as Record<string, unknown>,
      c.get('user') ? getTenantId(c) : resolveGuestTenant(c),
    )
  );
  app.use('/api/erpnext-invoices/*', requireAuth(['owner', 'manager', 'supervisor', 'staff', 'admin']));
  app.all('/api/erpnext-invoices/*', (c) => handleErpnextInvoicesRequest(c.req.raw, c.env as unknown as Record<string, unknown>, getTenantId(c)));
  app.get('/api/public/products/:productId/availability', async (c) => {
    const productId = String(c.req.param('productId') || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(productId)) {
      return c.json({ success: false, error: 'Invalid product ID' }, 400);
    }
    const safeProductId = encodeURIComponent(productId);
    const response = await handleErpnextPosRequest(
      new Request(`https://internal/api/erpnext-pos/products/${safeProductId}/availability`, c.req.raw),
      c.env as unknown as Record<string, unknown>,
      c.get('user') ? getTenantId(c) : resolveGuestTenant(c)
    );
    // Tenant depends on the Host, so shared caches must key on it as well.
    const headers = new Headers(response.headers);
    const existingVary = headers.get('Vary');
    headers.set('Vary', existingVary ? `${existingVary}, Host` : 'Host');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });

  // Mixpost, Mautic, Zalo, Integrations
  app.use('/api/mixpost/*', requireAuth(['owner', 'manager', 'supervisor', 'staff', 'admin']));
  app.route('/api/mixpost', mixpostRouter as unknown as Hono<{ Bindings: Env }>);
  app.all('/api/mixpost/*', (c) => handleMixpostRequest(c.req.raw, c.env as unknown as Record<string, unknown>, getTenantId(c)));
  app.use('/api/mautic-bridge/*', requireAuth(['owner', 'manager', 'supervisor', 'admin']));
  app.all('/api/mautic-bridge/*', (c) => handleMauticBridgeRequest(c.req.raw, c.env as unknown as Record<string, unknown>, getTenantId(c)));
  app.all('/api/zalo/*', requireAuth(['owner', 'manager', 'supervisor', 'admin']), async (c) => {
    const { handleZaloRequest } = await import('./zalo');
    return handleZaloRequest(c.req.raw, c.env as unknown as Record<string, unknown>, getTenantId(c));
  });
  app.route('/api/ha', createHARouter());
  app.route('/api/integrations/tastyigniter', createTIRoutes());
  app.use('/api/integrations/frigate/*', requireAuth(['owner', 'manager', 'supervisor', 'staff', 'admin']));
  app.route('/api/integrations/frigate', createFrigateRoutes());
  app.route('/api/wifi', createWifiRoutes());
}
