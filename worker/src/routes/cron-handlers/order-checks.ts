import { createLogger } from '../../middleware/logger';
import { resolvePilotStore, matchesTenantRow } from '../../middleware/tenant';
import { createMetricsCollector } from '../../lib/metrics-collector';

const SLA_MINUTES_DEFAULT = 15;
const log = createLogger({ route: 'cron' });

export async function checkOverdueOrders(env: Record<string, unknown>, tenantOverride?: string): Promise<void> {
  const slaMinutes = Number.isFinite(Number(env.SLA_THRESHOLD_MINUTES)) && Number(env.SLA_THRESHOLD_MINUTES) > 0
    ? Number(env.SLA_THRESHOLD_MINUTES)
    : SLA_MINUTES_DEFAULT;
  const rawOverride = typeof tenantOverride === 'string' ? tenantOverride.trim() : '';
  const normalizedOverride = rawOverride.toLowerCase() === 'hq' ? '*' : rawOverride;
  const rawTenant = normalizedOverride || resolvePilotStore(env as unknown as Parameters<typeof resolvePilotStore>[0]);
  const tenantId = rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant;

  log.info('Checking overdue orders (SLA threshold:', { minutes: slaMinutes });

  try {
    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const cutoff = new Date(Date.now() - slaMinutes * 60 * 1000).toISOString();
    const scoped = Boolean(tenantId && tenantId !== '*');

    let overdue: Array<Record<string, unknown>> = [];
    if (scoped && tenantId) {
      try {
        const scopedRes = await db.prepare(`
          SELECT id, customer_name, status, created_at, tenant_id
          FROM orders
          WHERE status IN ('pending', 'confirmed', 'preparing', 'Bep tiep nhan', 'Dang pha che')
            AND created_at < ?
            AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
            AND (notes IS NULL OR notes NOT LIKE '%[OVERDUE]%')
        `).bind(cutoff, tenantId).all<Record<string, unknown>>();
        overdue = (scopedRes.results || []).filter(
          (row) => matchesTenantRow(row, tenantId)
        );
      } catch {
        if (tenantId === 'default') {
          const unscoped = await db.prepare(`
            SELECT id, customer_name, status, created_at
            FROM orders
            WHERE status IN ('pending', 'confirmed', 'preparing', 'Bep tiep nhan', 'Dang pha che')
              AND created_at < ?
              AND (notes IS NULL OR notes NOT LIKE '%[OVERDUE]%')
          `).bind(cutoff).all<Record<string, unknown>>();
          overdue = (unscoped.results || []).filter(
            (row) => matchesTenantRow(row, tenantId)
          );
        } else {
          overdue = [];
        }
      }
    } else {
      try {
        const withTenant = await db.prepare(`
          SELECT id, customer_name, status, created_at, tenant_id
          FROM orders
          WHERE status IN ('pending', 'confirmed', 'preparing', 'Bep tiep nhan', 'Dang pha che')
            AND created_at < ?
            AND (notes IS NULL OR notes NOT LIKE '%[OVERDUE]%')
        `).bind(cutoff).all<Record<string, unknown>>();
        overdue = (withTenant.results || []).filter(
          (row) => matchesTenantRow(row, tenantId)
        );
      } catch {
        const unscoped = await db.prepare(`
          SELECT id, customer_name, status, created_at
          FROM orders
          WHERE status IN ('pending', 'confirmed', 'preparing', 'Bep tiep nhan', 'Dang pha che')
            AND created_at < ?
            AND (notes IS NULL OR notes NOT LIKE '%[OVERDUE]%')
        `).bind(cutoff).all<Record<string, unknown>>();
        overdue = (unscoped.results || []).filter(
          (row) => matchesTenantRow(row, tenantId)
        );
      }
    }

    if (!overdue.length) {
      log.info('No overdue orders found.');
      return;
    }

    log.info('Found overdue orders', { count: overdue.length });

    // Metrics: record order_stuck count + raise a Telegram-dispatchable alert per concrete tenant.
    const resolveOrderTenant = (order: Record<string, unknown>): string => {
      const rawOrderTenant = typeof order.tenant_id === 'string' ? order.tenant_id.trim() : '';
      if (rawOrderTenant && rawOrderTenant !== '*' && rawOrderTenant.toLowerCase() !== 'hq') {
        return rawOrderTenant;
      }
      return tenantId && tenantId !== '*' ? tenantId : 'default';
    };

    const byTenant = new Map<string, Array<Record<string, unknown>>>();
    for (const order of overdue) {
      const orderTenant = resolveOrderTenant(order);
      const group = byTenant.get(orderTenant) || [];
      group.push(order);
      byTenant.set(orderTenant, group);
    }

    const mc = createMetricsCollector(db);
    for (const [effectiveAlertTenant, tenantOrders] of byTenant.entries()) {
      const alertKey =
        effectiveAlertTenant === 'default'
          ? 'kds_sla_breach'
          : `kds_sla_breach:${effectiveAlertTenant}`;
      await mc.recordMetric('order_stuck', tenantOrders.length, { tenant_id: effectiveAlertTenant }).catch(() => {});
      await mc.recordAlert(
        alertKey,
        `${tenantOrders.length} đơn vượt SLA ${slaMinutes} phút — kiểm tra KDS`,
        { severity: 'warning', cooldownMinutes: 30 }
      ).catch(() => {});
    }

    const now = new Date().toISOString();
    try {
      const scopedStmts = overdue.map((order) => {
        const orderTenant = resolveOrderTenant(order);
        return db
          .prepare(
            "UPDATE orders SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' | ' || ? END, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          )
          .bind('[OVERDUE]', '[OVERDUE]', now, order.id, orderTenant);
      });
      await db.batch(scopedStmts);
      return;
    } catch {
      if (tenantId && tenantId !== '*' && tenantId !== 'default') {
        return;
      }
    }
    const defaultOrders = overdue.filter((order) => resolveOrderTenant(order) === 'default');
    if (defaultOrders.length > 0) {
      const stmts = defaultOrders.map((order) =>
        db
          .prepare(
            "UPDATE orders SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' | ' || ? END, updated_at = ? WHERE id = ?"
          )
          .bind('[OVERDUE]', '[OVERDUE]', now, order.id)
      );
      await db.batch(stmts);
    }
  } catch (err) {
    log.error('checkOverdueOrders error:', { message: (err as Error).message });
  }
}

export async function checkInventoryAlerts(env: Record<string, unknown>, tenantOverride?: string): Promise<number> {
  const rawOverride = typeof tenantOverride === 'string' ? tenantOverride.trim() : '';
  const normalizedOverride = rawOverride.toLowerCase() === 'hq' ? '*' : rawOverride;
  const rawTenant = normalizedOverride || resolvePilotStore(env as unknown as Parameters<typeof resolvePilotStore>[0]);
  const tenantId = rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant;
  try {
    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const mergedMap = new Map<string, { id: string; name: string; current_stock: number; min_stock: number; tenant_id: string }>();

    const addCandidateRows = (rows: Array<Record<string, unknown>>) => {
      for (const row of rows) {
        if (!matchesTenantRow(row, tenantId)) continue;
        const itemId = String(row.id ?? '').trim();
        if (!itemId) continue;
        const itemTenantId =
          typeof row.tenant_id === 'string' && row.tenant_id.trim()
            ? row.tenant_id.trim()
            : tenantId === '*'
              ? 'default'
              : tenantId;
        const key = `${itemTenantId}:${itemId}`;
        if (!mergedMap.has(key)) {
          mergedMap.set(key, {
            id: itemId,
            name: String(row.name ?? itemId),
            current_stock: Number(row.current_stock ?? row.quantity ?? 0),
            min_stock: Number(row.min_stock ?? row.min_quantity ?? 0),
            tenant_id: itemTenantId,
          });
        }
      }
    };

    // 1. Canonical ingredients table (current_stock <= min_stock)
    try {
      const ingRes = await db
        .prepare(`
          SELECT id, name, current_stock, min_stock, tenant_id
          FROM ingredients
          WHERE COALESCE(is_active, 1) = 1
            AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0)
            AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
        `)
        .bind(tenantId, tenantId)
        .all<Record<string, unknown>>();
      addCandidateRows(ingRes.results || []);
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        try {
          const ingRes = await db
            .prepare(`
              SELECT id, name, current_stock, min_stock
              FROM ingredients
              WHERE COALESCE(is_active, 1) = 1
                AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0)
            `)
            .all<Record<string, unknown>>();
          addCandidateRows(ingRes.results || []);
        } catch {
          // ingredients table unavailable in legacy schema
        }
      }
    }

    // 2. inventory_items table (current_stock/min_stock with legacy quantity/min_quantity compatibility)
    let invLoaded = false;
    try {
      const invRes = await db
        .prepare(`
          SELECT id, name, current_stock, min_stock, tenant_id
          FROM inventory_items
          WHERE COALESCE(active, 1) = 1
            AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0)
            AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
        `)
        .bind(tenantId, tenantId)
        .all<Record<string, unknown>>();
      addCandidateRows(invRes.results || []);
      invLoaded = true;
    } catch {
      // Fallback for schemas with is_active or legacy quantity/min_quantity columns (always preserving tenant_id scope)
      try {
        const invRes = await db
          .prepare(`
            SELECT id, name, current_stock, min_stock, tenant_id
            FROM inventory_items
            WHERE COALESCE(current_stock, 0) <= COALESCE(min_stock, 0)
              AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
          `)
          .bind(tenantId, tenantId)
          .all<Record<string, unknown>>();
        addCandidateRows(invRes.results || []);
        invLoaded = true;
      } catch {
        try {
          const invRes = await db
            .prepare(`
              SELECT id, name, quantity AS current_stock, min_quantity AS min_stock, tenant_id
              FROM inventory_items
              WHERE quantity <= min_quantity
                AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
            `)
            .bind(tenantId, tenantId)
            .all<Record<string, unknown>>();
          addCandidateRows(invRes.results || []);
          invLoaded = true;
        } catch {
          invLoaded = false;
        }
      }
    }

    if (!invLoaded && (tenantId === 'default' || tenantId === '*')) {
      try {
        const invRes = await db
          .prepare(`
            SELECT id, name, current_stock, min_stock
            FROM inventory_items
            WHERE COALESCE(active, 1) = 1
              AND COALESCE(current_stock, 0) <= COALESCE(min_stock, 0)
          `)
          .all<Record<string, unknown>>();
        addCandidateRows(invRes.results || []);
      } catch {
        try {
          const invRes = await db
            .prepare(`
              SELECT id, name, quantity AS current_stock, min_quantity AS min_stock
              FROM inventory_items
              WHERE quantity <= min_quantity
            `)
            .all<Record<string, unknown>>();
          addCandidateRows(invRes.results || []);
        } catch {
          // inventory_items unavailable
        }
      }
    }

    const items = Array.from(mergedMap.values());
    const cutoffIso = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    let notified = 0;

    for (const item of items) {
      const itemId = item.id;
      const itemTenantId = item.tenant_id;

      let recent: Record<string, unknown> | null = null;
      try {
        recent = await db.prepare(`
          SELECT id FROM inventory_alerts
          WHERE item_id = ? AND notified_at > ?
            AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
          LIMIT 1
        `).bind(itemId, cutoffIso, itemTenantId, itemTenantId).first<Record<string, unknown>>();
      } catch {
        if (itemTenantId === 'default' || itemTenantId === '*') {
          recent = await db.prepare(`
            SELECT id FROM inventory_alerts
            WHERE item_id = ? AND notified_at > ?
            LIMIT 1
          `).bind(itemId, cutoffIso).first<Record<string, unknown>>().catch(() => null);
        } else {
          recent = null;
        }
      }
      if (recent) continue;

      const qty = item.current_stock;
      const minQty = item.min_stock;
      const alertType = qty <= 0 ? 'out_of_stock' : 'low_stock';
      const now = new Date().toISOString();

      try {
        await db.prepare(
          'INSERT INTO inventory_alerts (item_id, alert_type, current_qty, threshold, notified_at, tenant_id) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(itemId, alertType, qty, minQty, now, itemTenantId).run();
      } catch {
        if (itemTenantId === 'default') {
          await db.prepare(
            'INSERT INTO inventory_alerts (item_id, alert_type, current_qty, threshold, notified_at) VALUES (?, ?, ?, ?, ?)'
          ).bind(itemId, alertType, qty, minQty, now).run().catch(() => {});
        }
      }
      notified++;
    }

    return notified;
  } catch (err) {
    log.error('checkInventoryAlerts error:', { message: (err as Error).message });
    return 0;
  }
}
