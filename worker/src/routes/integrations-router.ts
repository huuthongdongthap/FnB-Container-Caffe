/**
 * External Integration Routers (ERPNext, Mautic, Mixpost, Zalo, Home Assistant, TastyIgniter, Frigate)
 */

import { Hono } from 'hono';
import { convertUnit } from '@aura/domain-inventory';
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

function appendVaryHost(res: Response): Response {
  const headers = new Headers(res.headers);
  const existingVary = headers.get('Vary');
  if (!existingVary) {
    headers.set('Vary', 'Host');
  } else if (!existingVary.split(',').some((v) => v.trim().toLowerCase() === 'host')) {
    headers.set('Vary', `${existingVary}, Host`);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function registerIntegrationRoutes(app: Hono<{ Bindings: Env }>): void {
  // ERPNext Integration (register specific sub-routes before catch-all /api/erpnext/*)
  app.use('/api/erpnext/*', async (c, next) => {
    const path = c.req.path.toLowerCase();
    const isVendorsPath = path === '/api/erpnext/vendors' || path.startsWith('/api/erpnext/vendors/');
    const roles =
      isVendorsPath && c.req.method.toUpperCase() === 'GET'
        ? ['owner', 'manager', 'supervisor', 'staff', 'admin', 'warehouse']
        : ['owner', 'manager', 'supervisor', 'staff', 'admin'];
    return requireAuth(roles)(c, next);
  });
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
    const rawProductId = String(c.req.param('productId') || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(rawProductId)) {
      return appendVaryHost(c.json({ success: false, error: 'Invalid product ID' }, 400));
    }
    const db = c.env.AURA_DB;
    if (!db) {
      return appendVaryHost(c.json({ success: false, error: 'Database not available' }, 503));
    }
    const rawTenant = (c.get('user') ? getTenantId(c) : (resolveGuestTenant(c) ?? 'default')).trim();
    const tenantId = !rawTenant || rawTenant === '*' || rawTenant.toLowerCase() === 'hq' ? 'default' : rawTenant;

    let product: { id: string; available?: number | boolean | null; is_available?: number | boolean | null } | null = null;
    try {
      product = await db
        .prepare(
          "SELECT id, available, is_available FROM products WHERE (id = ? OR slug = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
        )
        .bind(rawProductId, rawProductId, tenantId)
        .first<{ id: string; available?: number | boolean | null; is_available?: number | boolean | null }>();
    } catch {
      if (tenantId === 'default') {
        product = await db
          .prepare('SELECT id, available, is_available FROM products WHERE id = ? OR slug = ? LIMIT 1')
          .bind(rawProductId, rawProductId)
          .first<{ id: string; available?: number | boolean | null; is_available?: number | boolean | null }>()
          .catch(() => null);
      }
    }

    if (!product) {
      try {
        product = await db
          .prepare(
            "SELECT id, available FROM menu_items WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          )
          .bind(rawProductId, tenantId)
          .first<{ id: string; available?: number | boolean | null }>();
      } catch {
        if (tenantId === 'default') {
          product = await db
            .prepare('SELECT id, available FROM menu_items WHERE id = ? LIMIT 1')
            .bind(rawProductId)
            .first<{ id: string; available?: number | boolean | null }>()
            .catch(() => null);
        }
      }
    }

    if (!product) {
      return appendVaryHost(c.json({ success: false, error: 'Product not found' }, 404));
    }

    const baseAvailable =
      (product.is_available !== undefined && product.is_available !== null
        ? Number(product.is_available)
        : Number(product.available ?? 1)) !== 0;

    let stock: number | null = null;
    let bomAvailable = true;
    try {
      type BomRow = {
        required_qty?: number | null;
        recipe_unit?: string | null;
        current_stock?: number | null;
        stock_unit?: string | null;
      };
      let rows: BomRow[] = [];
      try {
        const canonicalRes = await db
          .prepare(
            `SELECT ri.quantity AS required_qty, ri.unit AS recipe_unit,
                    COALESCE(i.current_stock, 0) AS current_stock, i.unit AS stock_unit
             FROM recipes r
             JOIN recipe_items ri ON ri.recipe_id = r.id
             JOIN ingredients i ON i.id = ri.ingredient_id
             WHERE r.product_id = ?
               AND COALESCE(r.is_active, 1) = 1
               AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?
               AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?`
          )
          .bind(product.id, tenantId, tenantId)
          .all<BomRow>();
        rows = (canonicalRes.results || []).filter((r) => Number(r.required_qty ?? 0) > 0);
      } catch {
        // Fallback to recipe_ingredients / flat recipes table below when recipe_items is unavailable
      }
      if (rows.length === 0) {
        try {
          const riRes = await db
            .prepare(
              `SELECT ri.quantity AS required_qty, ri.unit AS recipe_unit,
                      COALESCE(i.current_stock, 0) AS current_stock, i.unit AS stock_unit
               FROM recipe_ingredients ri
               JOIN ingredients i ON i.id = ri.ingredient_id
               LEFT JOIN recipes r ON r.id = ri.recipe_id
               WHERE (ri.product_id = ? OR r.product_id = ?)
                 AND COALESCE(r.is_active, 1) = 1
                 AND COALESCE(NULLIF(TRIM(ri.tenant_id), ''), 'default') = ?
                 AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?`
            )
            .bind(product.id, product.id, tenantId, tenantId)
            .all<BomRow>();
          rows = (riRes.results || []).filter((r) => Number(r.required_qty ?? 0) > 0);
        } catch {
          // recipe_ingredients absent in minimal schemas
        }
      }
      if (rows.length === 0) {
        const flatRes = await db
          .prepare(
            `SELECT r.quantity AS required_qty, COALESCE(i.current_stock, 0) AS current_stock, i.unit AS stock_unit
             FROM recipes r
             JOIN ingredients i ON i.id = COALESCE(r.ingredient_id, r.item_id)
             WHERE r.product_id = ?
               AND COALESCE(r.is_active, 1) = 1
               AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?
               AND COALESCE(NULLIF(TRIM(i.tenant_id), ''), 'default') = ?`
          )
          .bind(product.id, tenantId, tenantId)
          .all<BomRow>();
        rows = (flatRes.results || []).filter((r) => Number(r.required_qty ?? 0) > 0);
      }
      if (rows.length > 0) {
        let minServings = Number.POSITIVE_INFINITY;
        for (const r of rows) {
          let requiredInStockUnit = Number(r.required_qty);
          if (r.recipe_unit && r.stock_unit) {
            try {
              requiredInStockUnit = convertUnit(requiredInStockUnit, r.recipe_unit, r.stock_unit);
            } catch {
              // Keep raw quantity when unit metadata is non-standard
            }
          }
          if (requiredInStockUnit <= 0) continue;
          const servings = Math.floor(Math.max(0, Number(r.current_stock ?? 0)) / requiredInStockUnit);
          if (servings < minServings) minServings = servings;
        }
        stock = Number.isFinite(minServings) ? Math.max(0, minServings) : 0;
        bomAvailable = stock > 0;
      }
    } catch {
      // BOM stock check is optional when recipes/ingredients tables are absent
    }

    const available = baseAvailable && bomAvailable;
    return appendVaryHost(
      c.json({
        success: true,
        data: {
          productId: product.id,
          available,
          stock: available ? stock : 0,
          source: 'local',
        },
      })
    );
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
