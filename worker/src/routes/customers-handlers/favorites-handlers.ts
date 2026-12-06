/**
 * Customer Favorites Handlers — /api/customers/me/favorites
 */

import type { Hono } from 'hono';
import type { Env } from '../../types/env';
import { requireAuth } from '../../middleware/auth';
import { getTenantId } from '../../lib/db';

interface FavoriteRow {
  product_id: string;
  created_at: string;
}

function resolveCustomerTenant(c: { get: (k: string) => unknown }): string {
  const user = c.get('user') as { tenantId?: string; tenant_id?: string } | undefined;
  const userTenant = String(user?.tenantId ?? user?.tenant_id ?? '').trim();
  if (userTenant && userTenant !== '*' && userTenant.toLowerCase() !== 'hq') {
    return userTenant;
  }
  const resolved = getTenantId(c as Parameters<typeof getTenantId>[0]).trim();
  return resolved && resolved !== '*' && resolved.toLowerCase() !== 'hq' ? resolved : 'default';
}

export function registerFavoritesHandlers(router: Hono<{ Bindings: Env }>): void {
  // GET /api/customers/me/favorites
  router.get('/me/favorites', requireAuth(), async (c) => {
    const user = c.get('user' as never) as { id?: string } | undefined;
    if (!user?.id) {
      return c.json({ success: false, error: 'Unauthorized' }, 401);
    }
    const db = c.env.AURA_DB;
    const tenantId = resolveCustomerTenant(c as unknown as { get: (k: string) => unknown });

    try {
      const { results } = await db
        .prepare(
          'SELECT product_id, created_at FROM customer_favorites WHERE tenant_id = ? AND customer_id = ? ORDER BY created_at DESC'
        )
        .bind(tenantId, user.id)
        .all<FavoriteRow>();
      const rows = results || [];
      return c.json({
        success: true,
        data: rows.map((r) => r.product_id),
        favorites: rows,
      });
    } catch (err) {
      if (/no such table:\s*customer_favorites/i.test(String(err))) {
        return c.json({ success: true, data: [], favorites: [] });
      }
      return c.json({ success: false, error: 'Failed to load favorites' }, 500);
    }
  });

  // POST /api/customers/me/favorites/:productId
  router.post('/me/favorites/:productId', requireAuth(), async (c) => {
    const user = c.get('user' as never) as { id?: string } | undefined;
    if (!user?.id) {
      return c.json({ success: false, error: 'Unauthorized' }, 401);
    }
    const productId = (c.req.param('productId') || '').trim();
    if (!productId || productId.length > 100) {
      return c.json({ success: false, error: 'Invalid product_id' }, 400);
    }
    const db = c.env.AURA_DB;
    const tenantId = resolveCustomerTenant(c as unknown as { get: (k: string) => unknown });

    try {
      await db
        .prepare(
          'INSERT OR IGNORE INTO customer_favorites (tenant_id, customer_id, product_id) VALUES (?, ?, ?)'
        )
        .bind(tenantId, user.id, productId)
        .run();
      return c.json({ success: true, data: { product_id: productId, favorited: true } }, 201);
    } catch {
      return c.json({ success: false, error: 'Failed to save favorite' }, 500);
    }
  });

  // DELETE /api/customers/me/favorites/:productId
  router.delete('/me/favorites/:productId', requireAuth(), async (c) => {
    const user = c.get('user' as never) as { id?: string } | undefined;
    if (!user?.id) {
      return c.json({ success: false, error: 'Unauthorized' }, 401);
    }
    const productId = (c.req.param('productId') || '').trim();
    if (!productId || productId.length > 100) {
      return c.json({ success: false, error: 'Invalid product_id' }, 400);
    }
    const db = c.env.AURA_DB;
    const tenantId = resolveCustomerTenant(c as unknown as { get: (k: string) => unknown });

    try {
      await db
        .prepare(
          'DELETE FROM customer_favorites WHERE tenant_id = ? AND customer_id = ? AND product_id = ?'
        )
        .bind(tenantId, user.id, productId)
        .run();
      return c.json({ success: true, data: { product_id: productId, favorited: false } });
    } catch {
      return c.json({ success: false, error: 'Failed to remove favorite' }, 500);
    }
  });
}
