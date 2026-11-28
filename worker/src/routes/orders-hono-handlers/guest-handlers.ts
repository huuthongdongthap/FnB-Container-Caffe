import type { Hono, Context } from 'hono';
import { publishOrderEvent } from '@aura/domain-order';
import { guestCheckinSchema, zodErrorResponse } from '../../lib/validators';
import { createMetricsCollector } from '../../lib/metrics-collector';
import type { Env } from '../../types/env';
import { rateLimitMiddleware, ORDER_RATE_LIMIT } from '../../middleware/rate-limit';
import { createLogger } from '../../middleware/logger';
import { makeOrderId } from './types';
import { createOrderFromAlias } from '../../../../packages/domain/order/commands/create-order-alias';
import { hashOrderToken } from '../../../../packages/domain/customer/policies/order-ownership-policy';
import { resolveOrderCreationScope, resolveOrderCreationTable, OrderCreationError } from '../../../../packages/domain/order/policies/order-creation-scope';
import { assertTenantWritable } from '../../lib/saas-entitlement';

const log = createLogger({ route: 'guest-orders' });

function generateOrderToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function handleGuestCheckin(c: Context<{ Bindings: Env }>) {
  const db = c.env.AURA_DB;
  const body = (await c.req.json()) as Record<string, unknown>;
  const parsed = guestCheckinSchema.safeParse(body);
  if (!parsed.success) {
    return zodErrorResponse(c, parsed.error);
  }
  const data = parsed.data;

  let tenantId: string;
  let tableRow: { id: string; table_number?: string | number };
  try {
    const scope = await resolveOrderCreationScope(c.req.raw, c.env);
    tenantId = scope.tenantId;
    const writeCheck = await assertTenantWritable(db, tenantId);
    if (!writeCheck.allowed) {
      return c.json(
        {
          success: false,
          code: writeCheck.code,
          error: writeCheck.message,
          upgradeRequired: true,
        },
        writeCheck.status ?? 402
      );
    }
    const id = await resolveOrderCreationTable(db, data.table_id, tenantId);
    if (!id) return c.json({ success: false, error: 'Bàn không tồn tại' }, 404);
    tableRow = { id, table_number: data.table_id };
  } catch (error) {
    if (error instanceof OrderCreationError) return c.json({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status === 400 ? 404 : error.status);
    throw error;
  }

  const orderId = makeOrderId();
  const now = new Date().toISOString();

  // Claim table atomically via CAS before inserting the guest check-in order.
  const normalizedTenant = (tenantId || '').trim() || 'default';
  const initTblTenantClause = normalizedTenant === 'default'
    ? "AND (tenant_id = ?2 OR tenant_id IS NULL OR tenant_id = '' OR TRIM(tenant_id) = '')"
    : 'AND (tenant_id = ?2 OR TRIM(tenant_id) = ?2)';
  const table = await db
    .prepare(`SELECT id, table_number, status, tenant_id FROM cafe_tables WHERE id = ?1 ${initTblTenantClause}`)
    .bind(tableRow.id, normalizedTenant)
    .first<{ id?: string; table_number?: string | number; status?: string | null; tenant_id?: string | null }>()
    .catch(() => null);
  if (table && table.status !== undefined && table.status !== null && String(table.status).trim() !== '') {
    if (String(table.status || '').trim().toLowerCase() !== 'available') {
      return c.json({ success: false, error: 'Bàn đang được sử dụng, vui lòng chọn bàn khác' }, 409);
    }
  }
  const rawTableTenant = table?.tenant_id ? String(table.tenant_id).trim() : '';
  const effectiveTableTenant =
    rawTableTenant && rawTableTenant !== '*' && rawTableTenant.toLowerCase() !== 'hq'
      ? rawTableTenant
      : normalizedTenant;
  const tblTenantClause = effectiveTableTenant === 'default'
    ? "AND (tenant_id = ?2 OR tenant_id IS NULL OR tenant_id = '' OR TRIM(tenant_id) = '')"
    : 'AND (tenant_id = ?2 OR TRIM(tenant_id) = ?2)';
  // Capability token for this guest order: only its SHA-256 digest is stored, the
  // plaintext is returned once so the guest can re-open or claim the order later.
  const orderToken = generateOrderToken();
  const guestTokenHash = await hashOrderToken(orderToken);

  const buildClaimStmt = (variant: 0 | 1 | 2) => {
    if (variant === 0) {
      return db.prepare(
        `UPDATE cafe_tables SET status = 'Occupied', current_order_id = ?3, updated_at = CURRENT_TIMESTAMP WHERE id = ?1 ${tblTenantClause} AND LOWER(TRIM(COALESCE(status, ''))) = 'available'`
      ).bind(tableRow.id, effectiveTableTenant, orderId);
    }
    if (variant === 1) {
      return db.prepare(
        `UPDATE cafe_tables SET status = 'Occupied', updated_at = CURRENT_TIMESTAMP WHERE id = ?1 ${tblTenantClause} AND LOWER(TRIM(COALESCE(status, ''))) = 'available'`
      ).bind(tableRow.id, effectiveTableTenant);
    }
    return db.prepare(
      `UPDATE cafe_tables SET status = 'Occupied' WHERE id = ?1 ${tblTenantClause} AND LOWER(TRIM(COALESCE(status, ''))) = 'available'`
    ).bind(tableRow.id, effectiveTableTenant);
  };

  const buildInsertStmt = (legacy: boolean, guardClaimChanges: boolean) => {
    if (!legacy) {
      const sql = guardClaimChanges
        ? `INSERT INTO orders (id, customer_name, customer_phone, table_id, items, total, status, payment_method, notes, order_type, guest_token_hash, tenant_id, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, 'pending', 'cod', ?, 'dine_in', ?, ?, ?, ?
           WHERE changes() = 1`
        : `INSERT INTO orders (id, customer_name, customer_phone, table_id, items, total, status, payment_method, notes, order_type, guest_token_hash, tenant_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', 'cod', ?, 'dine_in', ?, ?, ?, ?)`;
      return db.prepare(sql).bind(
        orderId, data.customer_name, data.customer_phone, tableRow.id,
        JSON.stringify([]), 0,
        'Khách QR - cho don mon', guestTokenHash, effectiveTableTenant, now, now
      );
    }
    const sql = guardClaimChanges
      ? `INSERT INTO orders (id, customer_name, customer_phone, table_id, items, total, status, payment_method, notes, order_type, tenant_id, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 'pending', 'cod', ?, 'dine_in', ?, ?, ?
         WHERE changes() = 1`
      : `INSERT INTO orders (id, customer_name, customer_phone, table_id, items, total, status, payment_method, notes, order_type, tenant_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', 'cod', ?, 'dine_in', ?, ?, ?)`;
    return db.prepare(sql).bind(
      orderId, data.customer_name, data.customer_phone, tableRow.id,
      JSON.stringify([]), 0,
      'Khách QR - cho don mon', effectiveTableTenant, now, now
    );
  };

  const releaseClaimedTableSafely = async () => {
    try {
      await db
        .prepare(
          `UPDATE cafe_tables SET status = 'Available', current_order_id = NULL WHERE id = ?1 ${tblTenantClause} AND current_order_id = ?3`
        )
        .bind(tableRow.id, effectiveTableTenant, orderId)
        .run();
    } catch {
      try {
        await db
          .prepare(
            `UPDATE cafe_tables
             SET status = 'Available'
             WHERE id = ?1 ${tblTenantClause}
               AND NOT EXISTS (
                 SELECT 1 FROM orders
                 WHERE table_id = ?1
                   AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?2
                   AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('completed', 'cancelled', 'canceled', 'failed', 'expired', 'rejected', 'refunded')
               )`
          )
          .bind(tableRow.id, effectiveTableTenant)
          .run();
      } catch {
        if (effectiveTableTenant === 'default') {
          await db
            .prepare(
              `UPDATE cafe_tables
               SET status = 'Available'
               WHERE id = ?1 ${tblTenantClause}
                 AND NOT EXISTS (
                   SELECT 1 FROM orders
                   WHERE table_id = ?1
                     AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('completed', 'cancelled', 'canceled', 'failed', 'expired', 'rejected', 'refunded')
                 )`
            )
            .bind(tableRow.id, effectiveTableTenant)
            .run()
            .catch(() => {});
        }
      }
    }
  };

  let tableUpdateResult: { success?: boolean; changes?: number; meta?: { changes?: number } } | undefined;
  if (typeof db.batch === 'function') {
    let claimVariant: 0 | 1 | 2 = 0;
    let useLegacyInsert = false;
    try {
      while (true) {
        const claimedTableStmt = buildClaimStmt(claimVariant);
        const orderInsertStmt = buildInsertStmt(useLegacyInsert, true);
        try {
          const batchResults = await db.batch([claimedTableStmt, orderInsertStmt]);
          tableUpdateResult = batchResults?.[0] as { success?: boolean; changes?: number; meta?: { changes?: number } } | undefined;
          break;
        } catch (batchErr) {
          const msg = String((batchErr as Error)?.message ?? batchErr);
          if (/current_order_id|updated_at/i.test(msg) && claimVariant < 2) {
            await releaseClaimedTableSafely();
            claimVariant = (claimVariant + 1) as 0 | 1 | 2;
            continue;
          }
          if (/guest_token_hash/i.test(msg) && !useLegacyInsert) {
            await releaseClaimedTableSafely();
            useLegacyInsert = true;
            continue;
          }
          throw batchErr;
        }
      }
    } catch (insertError) {
      await releaseClaimedTableSafely();
      throw insertError;
    }

    const changes = tableUpdateResult?.meta?.changes ?? tableUpdateResult?.changes ?? 0;
    if (tableUpdateResult?.success === false || changes === 0) {
      return c.json({ success: false, error: 'Bàn đang được sử dụng, vui lòng chọn bàn khác' }, 409);
    }
  } else {
    try {
      tableUpdateResult = (await buildClaimStmt(0).run()) as { success?: boolean; changes?: number; meta?: { changes?: number } };
    } catch {
      try {
        tableUpdateResult = (await buildClaimStmt(1).run()) as { success?: boolean; changes?: number; meta?: { changes?: number } };
      } catch {
        tableUpdateResult = (await buildClaimStmt(2).run()) as { success?: boolean; changes?: number; meta?: { changes?: number } };
      }
    }

    const changes = tableUpdateResult.meta?.changes ?? tableUpdateResult.changes ?? 0;
    if (tableUpdateResult.success === false || changes === 0) {
      return c.json({ success: false, error: 'Bàn đang được sử dụng, vui lòng chọn bàn khác' }, 409);
    }

    try {
      try {
        await buildInsertStmt(false, false).run();
      } catch (firstInsertErr) {
        if (/guest_token_hash/i.test(String((firstInsertErr as Error)?.message ?? firstInsertErr))) {
          await buildInsertStmt(true, false).run();
        } else {
          throw firstInsertErr;
        }
      }
    } catch (insertError) {
      await releaseClaimedTableSafely();
      throw insertError;
    }
  }

  if (c.env?.AUTH_KV) {
    const tableKeySuffix = String(tableRow.table_number ?? data.table_id);
    const checkinPayload = JSON.stringify({
      id: orderId,
      table_id: tableRow.id,
      table_number: tableKeySuffix,
      customer_name: data.customer_name,
      customer_phone: data.customer_phone,
      tenant_id: effectiveTableTenant,
      created_at: now,
    });
    const isNonDefault = Boolean(effectiveTableTenant && effectiveTableTenant !== 'default');
    await Promise.all([
      c.env.AUTH_KV.put(isNonDefault ? `latest_order_ts:${effectiveTableTenant}` : 'latest_order_ts', String(Date.now())).catch(() => {}),
      c.env.AUTH_KV.put(isNonDefault ? `orders:latest_updated_at:${effectiveTableTenant}` : 'orders:latest_updated_at', now).catch(() => {}),
      c.env.AUTH_KV.put(isNonDefault ? `checkin:${effectiveTableTenant}:${orderId}` : `checkin:${orderId}`, checkinPayload).catch(() => {}),
      c.env.AUTH_KV.put(isNonDefault ? `table_active:${effectiveTableTenant}:${tableKeySuffix}` : `table_active:${tableKeySuffix}`, orderId).catch(() => {}),
      ...(isNonDefault
        ? [
            c.env.AUTH_KV.put('latest_order_ts', String(Date.now())).catch(() => {}),
            c.env.AUTH_KV.put('orders:latest_updated_at', now).catch(() => {}),
          ]
        : [
            c.env.AUTH_KV.put(`checkin:default:${orderId}`, checkinPayload).catch(() => {}),
            c.env.AUTH_KV.put(`table_active:default:${tableKeySuffix}`, orderId).catch(() => {}),
          ]),
      publishOrderEvent(c.env.AUTH_KV, orderId, 'pending', { tenantId: effectiveTableTenant }),
    ]);
  }

  try {
    const { sendPushToStaff: notifyStaff } = await import('../../tree/push/notifier.js');
    const { STAFF_PUSH_ROLE } = await import('../../tree/push/roles.js');
    const pushPromise = notifyStaff(c.env as Env, {
      title: 'Khách check-in 🪑',
      body: `Ban ${data.table_id} - ${data.customer_name} / ${data.customer_phone}`,
      data: { url: '/kds', orderId, tenantId: effectiveTableTenant }
    }, STAFF_PUSH_ROLE, undefined, effectiveTableTenant).catch(() => {});
    c.executionCtx?.waitUntil(pushPromise);
  } catch { /* push best-effort */ }

  try {
    const mc = createMetricsCollector(db);
    c.executionCtx?.waitUntil(mc.recordMetric('guest_checkin', 0, { table: data.table_id, tenant_id: effectiveTableTenant }));
  } catch { /* metrics best-effort */ }

  return c.json({
    success: true,
    data: {
      id: orderId, table_id: tableRow.id, table_number: String(tableRow.table_number ?? data.table_id),
      customer_name: data.customer_name, customer_phone: data.customer_phone,
      status: 'pending', total: 0, created_at: now, order_token: orderToken
    }
  }, 201);
}

export async function handleGuestCheckout(c: Context<{ Bindings: Env }>) {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const fulfillment = String(body.fulfillment_type || 'DINE_IN').toUpperCase();
    if (!['DINE_IN', 'TAKEAWAY', 'DELIVERY'].includes(fulfillment)) {
      return c.json({ success: false, error: 'Invalid fulfillment_type' }, 400);
    }
    let ctx: { waitUntil: (promise: Promise<unknown>) => void } | undefined;
    try { ctx = c.executionCtx; } catch { /* unit tests have no execution context */ }
    const response = await createOrderFromAlias(c.req.raw, c.env, {
      ...body,
      payment_method: String(body.payment_method || 'cod').toLowerCase(),
      order_type: fulfillment.toLowerCase(),
      customer_address: body.delivery_address || body.customer_address,
      notes: body.notes || (fulfillment === 'DINE_IN' ? 'QR guest' : 'Takeaway guest'),
    }, ctx);
    if (!response.ok) return response;
    const result = await response.json() as {
      order_token?: string;
      data: { id: string; total: number; payment_method: string; order_token?: string };
    };
    const guestOrderToken = result.order_token || result.data.order_token;
    return c.json({
      success: true,
      order_id: result.data.id,
      total: result.data.total,
      fulfillment_type: fulfillment,
      payment_method: result.data.payment_method,
      ...(guestOrderToken ? { order_token: guestOrderToken } : {}),
    }, response.status as 200 | 201,
    response.headers.get('X-Cache') ? { 'X-Cache': 'HIT' } : undefined);
  } catch (err) {
    log.error('Guest checkout error:', { message: (err as Error).message });
    return c.json({ success: false, error: 'Failed to create guest order' }, 500);
  }
}

export function registerGuestHandlers(app: Hono<{ Bindings: Env }>) {
  app.post('/guest-checkin', rateLimitMiddleware(ORDER_RATE_LIMIT), handleGuestCheckin);
  app.post('/guest-checkout', rateLimitMiddleware(ORDER_RATE_LIMIT), handleGuestCheckout);
}
