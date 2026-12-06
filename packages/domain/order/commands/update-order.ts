      /**
 * Orders — Update order handler with state machine, loyalty, referrals, ERPNext triggers
 * Extracted from routes/orders.ts to tree/orders/.
 */

import { jsonResponse, errorResponse } from 'worker/src/middleware/cors';
import { createLogger } from 'worker/src/middleware/logger';
import { parseJSON } from '../model/helpers';
import { isTerminal } from '../model/order-state-machine';
import { transitionOrderStatus, changedRows, isVoidStatus } from '../policies/order-status-transition';
import { releaseTableIfNoActiveOrders } from '../policies/table-occupancy-release';
import { compensateVoidedOrder } from '../policies/order-rollback';
import {
  fanOutOrderBroadcast,
  normalizeBroadcastTotal,
  parseBroadcastItems,
  parseBroadcastTimestamp,
} from '../policies/order-broadcast';
import type { ErpnextEnv } from 'worker/src/clients/erpnext-client';
import type { WorkerEnv } from 'worker/src/clients/erpnext-accounting-client';

const log = createLogger({ route: 'orders' });
const ORDER_FIELD_STAFF_ROLES = ['owner', 'manager', 'supervisor', 'admin', 'cashier', 'waiter', 'phuc_vu', 'staff', 'shipper', 'rider'];

export async function updateOrder(
  request: Request,
  env: Record<string, unknown>,
  id: string,
  actorRole?: string,
  tenantId: string = 'default',
  actorId?: string
) {
  try {
    const body = await parseJSON(request);
    if (body.payment_status !== undefined) {
      return errorResponse('Payment status can only be changed by a verified PayOS webhook or authorized COD collection', 400);
    }
    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const rawTenantId = (tenantId || '').trim() || 'default';
    const normalizedRole = (actorRole || '').trim().toLowerCase();
    if (rawTenantId === '*' || rawTenantId.toLowerCase() === 'hq') {
      if (normalizedRole !== 'owner' && normalizedRole !== 'admin') {
        return errorResponse('Forbidden wildcard tenant scope for non-HQ role', 403);
      }
      tenantId = '*';
    } else {
      tenantId = rawTenantId;
    }

    const tenantClause = tenantId === '*'
      ? ''
      : tenantId === 'default'
        ? " AND (tenant_id = ? OR tenant_id IS NULL OR tenant_id = '')"
        : ' AND tenant_id = ?';
    const tenantBinds = tenantId === '*' ? [] : [tenantId];

    // Fetch full row — needed for DO broadcast payload below
    let results: Record<string, unknown>[];
    try {
      const q = await db.prepare(
        `SELECT id, status, items, total, order_number, payment_status, payment_method, order_type, assigned_shipper_id, customer_name, customer_phone, customer_address, notes, delivery_time, started_at, ready_at, table_id, created_at, tenant_id, session_id FROM orders WHERE id = ?${tenantClause}`
      ).bind(id, ...tenantBinds).all<Record<string, unknown>>();
      results = q.results ?? [];
    } catch {
      try {
        const q = await db.prepare(
          `SELECT id, status, items, total, order_number, payment_status, payment_method, order_type, customer_name, customer_phone, customer_address, notes, delivery_time, started_at, ready_at, table_id, created_at, tenant_id, session_id FROM orders WHERE id = ?${tenantClause}`
        ).bind(id, ...tenantBinds).all<Record<string, unknown>>();
        results = q.results ?? [];
      } catch {
        try {
          const q = await db.prepare(
            `SELECT id, status, items, total, payment_status, payment_method, order_type, customer_name, customer_phone, customer_address, notes, delivery_time, table_id, created_at, tenant_id, session_id FROM orders WHERE id = ?${tenantClause}`
          ).bind(id, ...tenantBinds).all<Record<string, unknown>>();
          results = q.results ?? [];
        } catch {
          try {
            const q = await db.prepare(
              `SELECT id, status, items, total, payment_status, order_type, customer_name, customer_phone, table_id, created_at, tenant_id FROM orders WHERE id = ?${tenantClause}`
            ).bind(id, ...tenantBinds).all<Record<string, unknown>>();
            results = q.results ?? [];
          } catch {
            try {
              const q = await db.prepare(
                `SELECT id, status, items, total, payment_status, customer_name, customer_phone, table_id, created_at, tenant_id FROM orders WHERE id = ?${tenantClause}`
              ).bind(id, ...tenantBinds).all<Record<string, unknown>>();
              results = q.results ?? [];
            } catch (selectErr) {
              if (!/no such column:\s*tenant_id/i.test(String(selectErr)) || (tenantId !== 'default' && tenantId !== '*')) {
                throw selectErr;
              }
              const q = await db.prepare(
                `SELECT id, status, items, total, payment_status, customer_name, customer_phone, table_id, created_at FROM orders WHERE id = ?`
              ).bind(id).all<Record<string, unknown>>();
              results = q.results ?? [];
            }
          }
        }
      }
    }

    if (!results || results.length === 0) {
      return errorResponse('Order not found', 404);
    }

    const currentStatus = String(results[0].status ?? '');
    const currentPaymentStatus = String((results[0] as { payment_status?: unknown }).payment_status ?? 'unpaid').trim().toLowerCase();
    const hasFieldUpdate =
      body.notes !== undefined ||
      body.delivery_time !== undefined ||
      body.payment_method !== undefined ||
      body.assigned_shipper_id !== undefined ||
      body.shipper_name !== undefined ||
      body.failure_reason !== undefined;
    if (hasFieldUpdate && isTerminal(currentStatus)) {
      return errorResponse('Cannot modify a completed or cancelled order', 400);
    }
    if (
      hasFieldUpdate &&
      actorRole &&
      !ORDER_FIELD_STAFF_ROLES.includes(normalizedRole) &&
      normalizedRole !== 'super_admin'
    ) {
      return errorResponse('Insufficient permissions to update order fields', 403);
    }
    const isShipperActor = normalizedRole === 'shipper' || normalizedRole === 'rider';
    if (isShipperActor && hasFieldUpdate) {
      const orderType = String((results[0] as { order_type?: unknown }).order_type ?? '').trim().toLowerCase();
      if (orderType && orderType !== 'delivery') {
        return errorResponse('Shippers may only update delivery orders', 403);
      }
      const orderRow = results[0] as { assigned_shipper_id?: unknown; shipper_id?: unknown };
      const persistedShipperId = String(orderRow.assigned_shipper_id ?? orderRow.shipper_id ?? '').trim();
      const cleanActorId = String(actorId ?? '').trim();
      if (!persistedShipperId || !cleanActorId || persistedShipperId !== cleanActorId) {
        return errorResponse('Shippers may only update orders assigned to them', 403);
      }
      if (body.payment_method !== undefined || body.assigned_shipper_id !== undefined || body.shipper_name !== undefined) {
        return errorResponse('Shippers cannot modify payment_method or reassign shipper', 403);
      }
    }
    if (
      ['kitchen', 'barista', 'chef', 'bep'].includes(normalizedRole) &&
      (body.payment_method !== undefined || body.assigned_shipper_id !== undefined || body.shipper_name !== undefined)
    ) {
      return errorResponse('Kitchen roles cannot modify payment_method or shipper assignment', 403);
    }
    if (body.payment_method !== undefined) {
      const allowedMethods = ['payos', 'cod', 'cash', 'vietqr', 'bank_transfer', 'qr'];
      const nextMethod = String(body.payment_method).trim().toLowerCase();
      if (!allowedMethods.includes(nextMethod)) {
        return errorResponse('Invalid payment_method', 400);
      }
      if (['paid', 'completed', 'refunded', 'partially_refunded'].includes(currentPaymentStatus)) {
        return errorResponse('Cannot change payment method on a settled or refunded order', 409);
      }
      body.payment_method = nextMethod;
    }

    if (body.status !== undefined) {
      const isManagerVoid = ['owner', 'admin', 'manager', 'supervisor'].includes(normalizedRole);
      const isDispatchFail =
        String(body.status).trim().toLowerCase() === 'failed' &&
        currentStatus === 'delivering' &&
        typeof body.failure_reason === 'string' &&
        body.failure_reason.trim().length > 0 &&
        ['staff', 'cashier', 'waiter', 'phuc_vu'].includes(normalizedRole);
      const canCompensatePaid = isVoidStatus(body.status) && (isManagerVoid || isDispatchFail);
      const transition = await transitionOrderStatus(db, id, String(body.status), actorRole, {
        tenantId,
        actorId,
        currentOrder: results[0] as { id: string; status: string; payment_status?: string | null },
        paymentStatus: String((results[0] as { payment_status?: unknown }).payment_status ?? 'unpaid'),
        allowPaidCompensation: canCompensatePaid,
        fields: {
          notes: body.notes,
          delivery_time: body.delivery_time,
          payment_method: body.payment_method,
          ...(body.assigned_shipper_id !== undefined ? { assigned_shipper_id: body.assigned_shipper_id } : {}),
          ...(body.shipper_name !== undefined ? { shipper_name: body.shipper_name } : {}),
          ...(body.failure_reason !== undefined ? { failure_reason: body.failure_reason } : {}),
        },
      });
      if (!transition.success) return errorResponse(transition.error!, transition.statusCode || 400);
      if (transition.idempotent) return jsonResponse({ success: true, idempotent: true });
    } else {
      const fields = ['notes', 'delivery_time', 'payment_method', 'assigned_shipper_id', 'shipper_name', 'failure_reason'].filter(field => body[field] !== undefined);
      if (!fields.length) return errorResponse('No valid fields to update', 400);
      const rawLoadedTenant = (results[0] as Record<string, unknown> | undefined)?.tenant_id;
      const loadedOrderTenant =
        typeof rawLoadedTenant === 'string' && rawLoadedTenant.trim() && rawLoadedTenant.trim() !== '*' && rawLoadedTenant.trim() !== 'hq'
          ? rawLoadedTenant.trim()
          : (tenantId !== '*' ? tenantId : (rawLoadedTenant !== undefined ? 'default' : '*'));
      const updateTenantClause = loadedOrderTenant === '*'
        ? ''
        : loadedOrderTenant === 'default'
          ? " AND (tenant_id = ? OR tenant_id IS NULL OR tenant_id = '')"
          : ' AND tenant_id = ?';
      const updateTenantBinds = loadedOrderTenant === '*' ? [] : [loadedOrderTenant];
      const paymentStatusGuard =
        body.payment_method !== undefined
          ? " AND LOWER(TRIM(COALESCE(payment_status, ''))) NOT IN ('paid', 'completed', 'refunded', 'partially_refunded')"
          : '';
      const result = await db.prepare(
        `UPDATE orders SET ${fields.map(field => `${field} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?${updateTenantClause}${paymentStatusGuard}`,
      ).bind(...fields.map(field => body[field]), id, results[0].status, ...updateTenantBinds).run();
      if (changedRows(result) < 1) return errorResponse('Order changed concurrently; refresh and retry', 409);
    }

    const rawLoadedRowTenant = (results[0] as Record<string, unknown> | undefined)?.tenant_id;
    const effectiveEventTenant =
      typeof rawLoadedRowTenant === 'string' &&
      rawLoadedRowTenant.trim() &&
      rawLoadedRowTenant.trim() !== '*' &&
      rawLoadedRowTenant.trim().toLowerCase() !== 'hq'
        ? rawLoadedRowTenant.trim()
        : tenantId && tenantId !== '*' && tenantId.toLowerCase() !== 'hq'
          ? tenantId
          : 'default';

    // Broadcast order status change via KV for SSE subscribers
    if (body.status !== undefined && env.AUTH_KV) {
      const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
      const eventTs = new Date().toISOString();
      const eventBody = JSON.stringify({
        orderId: id,
        status: body.status,
        previous_status: currentStatus,
        tenant_id: effectiveEventTenant,
        timestamp: eventTs,
      });
      await Promise.all([
        kv.put(`order_event:${id}`, eventBody, { expirationTtl: 60 }).catch(() => {}),
        kv.put(`order_event:${effectiveEventTenant}:${id}`, eventBody, { expirationTtl: 60 }).catch(() => {}),
      ]);
    }

    // ── DO Broadcast (KDS + realtime clients) ──────────────────────
    // Mirror create-order.ts: publish post-update state so KDS dashboards
    // and any DO WebSocket subscribers see status or field changes live.
    if (
      (body.status !== undefined ||
        body.notes !== undefined ||
        body.delivery_time !== undefined ||
        body.payment_method !== undefined) &&
      (env as Record<string, unknown>).ORDER_BROADCASTER
    ) {
      const row = results[0];
      const doTenant = effectiveEventTenant;
      const effectiveMethod = body.payment_method !== undefined
        ? String(body.payment_method)
        : row.payment_method !== undefined
          ? String(row.payment_method)
          : undefined;
      const eventPayload = {
        orderId: id,
        status: String(body.status ?? currentStatus),
        payment_status: String(row.payment_status ?? 'unpaid'),
        ...(effectiveMethod ? { payment_method: effectiveMethod } : {}),
        items: parseBroadcastItems(row.items),
        total: normalizeBroadcastTotal(row.total),
        customer_name: String(row.customer_name ?? ''),
        customer_phone: String(row.customer_phone ?? ''),
        table_id: row.table_id ? String(row.table_id) : null,
        ...(body.notes !== undefined ? { notes: body.notes } : row.notes !== undefined ? { notes: row.notes } : {}),
        ...(body.delivery_time !== undefined
          ? { delivery_time: body.delivery_time }
          : row.delivery_time !== undefined
            ? { delivery_time: row.delivery_time }
            : {}),
        ...(doTenant !== 'default' ? { tenant_id: doTenant } : {}),
        createdAt: parseBroadcastTimestamp(row.created_at),
        updatedAt: Date.now(),
      };
      const doTask = fanOutOrderBroadcast(
        (env as Record<string, unknown>).ORDER_BROADCASTER,
        id,
        doTenant,
        eventPayload,
      ).catch((e) => {
        log.warn('DO broadcast error (non-blocking):', { message: (e as Error).message, orderId: id });
      });
      const execCtx = env.executionCtx as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
      try {
        if (execCtx?.waitUntil) execCtx.waitUntil(doTask);
        else await doTask;
      } catch {
        await doTask;
      }
    }

    if (isVoidStatus(body.status)) {
      const rawOrderTenantForCancel = (results[0] as Record<string, unknown> | undefined)?.tenant_id;
      const orderTenantForCancel =
        typeof rawOrderTenantForCancel === 'string' && rawOrderTenantForCancel.trim()
          ? rawOrderTenantForCancel.trim()
          : (tenantId && tenantId !== '*' ? tenantId : undefined);

      // Restore inventory (idempotent — no-op if no reserves exist; spoils stock if already preparing/ready)
      try {
        const { restoreInventoryForOrder } = await import('@aura/domain-inventory');
        if (
          currentStatus === 'preparing' ||
          currentStatus === 'ready' ||
          currentStatus === 'delivering' ||
          currentStatus === 'delivered' ||
          currentStatus === 'served' ||
          currentStatus === 'completed'
        ) {
          await restoreInventoryForOrder(env as any, id, orderTenantForCancel, { preCancelStatus: currentStatus });
        } else {
          await restoreInventoryForOrder(env as any, id, orderTenantForCancel);
        }
      } catch (invErr) {
        log.error('Inventory restore error (non-blocking):', { message: (invErr as Error).message, orderId: id });
      }

      const effectiveCancelTenant = orderTenantForCancel || 'default';
      const voidReasonText =
        typeof body.failure_reason === 'string' && body.failure_reason.trim()
          ? body.failure_reason.trim()
          : typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim()
            : 'order_cancelled';
      // Delegates cash/online payment, loyalty accrual/redemption, cashback, voucher,
      // referral, promotion_redemptions, and promotion_usages rollback to compensateVoidedOrder.
      await compensateVoidedOrder({
        db,
        env,
        kv: (env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace | undefined) ?? null,
        orderId: id,
        tenantId: effectiveCancelTenant,
        reason: voidReasonText,
        preCancelStatus: currentStatus,
        skipInventoryRestore: true,
        skipTableRelease: true,
      }).catch(() => {});

      try {
        let cancelSessionId = results[0]?.session_id ? String(results[0].session_id).trim() : '';
        if (!cancelSessionId) {
          const ordSessionRow = await db.prepare('SELECT session_id FROM orders WHERE id = ? LIMIT 1')
            .bind(id).first<{ session_id?: string | null }>().catch(() => null);
          if (ordSessionRow?.session_id) cancelSessionId = String(ordSessionRow.session_id).trim();
        }
        if (cancelSessionId) {
          const cancelTotalAmount = Number(results[0]?.total ?? results[0]?.total_amount ?? 0);
          try {
            await db.prepare(
              `UPDATE table_sessions
               SET order_count = CASE WHEN COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE 0 END,
                   total_amount = MAX(0, COALESCE(total_amount, 0) - ?),
                   current_order_id = CASE WHEN current_order_id = ? THEN NULL ELSE current_order_id END,
                   updated_at = CURRENT_TIMESTAMP
               WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
            ).bind(cancelTotalAmount, id, cancelSessionId, effectiveCancelTenant, effectiveCancelTenant).run();
          } catch {
            try {
              await db.prepare(
                `UPDATE table_sessions
                 SET order_count = CASE WHEN COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE 0 END,
                     total_amount = MAX(0, COALESCE(total_amount, 0) - ?),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
              ).bind(cancelTotalAmount, cancelSessionId, effectiveCancelTenant, effectiveCancelTenant).run();
            } catch {
              await db.prepare(
                `UPDATE table_sessions
                 SET order_count = CASE WHEN COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE 0 END,
                     total_amount = MAX(0, COALESCE(total_amount, 0) - ?)
                 WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`
              ).bind(cancelTotalAmount, cancelSessionId, effectiveCancelTenant, effectiveCancelTenant).run().catch(() =>
                effectiveCancelTenant === 'default'
                  ? db.prepare(
                      `UPDATE table_sessions
                       SET order_count = CASE WHEN COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE 0 END,
                           total_amount = MAX(0, COALESCE(total_amount, 0) - ?)
                       WHERE id = ?`
                    ).bind(cancelTotalAmount, cancelSessionId).run().catch(() => {})
                  : null
              );
            }
          }
        }
      } catch {
        // Optional table_sessions table in partial schemas
      }
      if (results[0]?.table_id) {
        await releaseTableIfNoActiveOrders(db, String(results[0].table_id), effectiveCancelTenant).catch(() => false);
      }
    } else if (body.payment_method !== undefined && body.payment_method !== 'payos') {
      try {
        const { cancelOpenPayOSAttemptForOrder } = await import('@aura/domain-payment');
        await cancelOpenPayOSAttemptForOrder(db, env, id, effectiveEventTenant).catch(() => {});
      } catch {
        // Optional PayOS payment table/module in partial schemas
      }
    }

    if (env.AUTH_KV) {
      const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
      const nowIso = new Date().toISOString();
      await kv.put('latest_order_ts', nowIso);
      await kv.put(`latest_order_ts:${effectiveEventTenant}`, nowIso).catch(() => {});
      await kv.put('orders:latest_updated_at', nowIso).catch(() => {});
      await kv.put(`orders:latest_updated_at:${effectiveEventTenant}`, nowIso).catch(() => {});
    }

    // Loyalty credit — single call, idempotent (skips if earn already exists or order is terminal non-earning/refunded)
    const effectivePostUpdateStatus = String(body.status ?? currentStatus).trim().toLowerCase();
    const effectivePaymentStatus = String(results[0]?.payment_status ?? '').trim().toLowerCase();
    if (
      !['cancelled', 'rejected', 'failed', 'expired', 'refunded'].includes(effectivePostUpdateStatus) &&
      effectivePaymentStatus !== 'refunded'
    ) {
      try {
        const { creditLoyaltyIfEligible } = await import('../policies/loyalty-trigger');
        await creditLoyaltyIfEligible(db, env, id);
      } catch (loyaltyErr) {
        log.error('Loyalty credit error (non-blocking):', { message: (loyaltyErr as Error).message, orderId: id });
      }
    }

    if (['served', 'completed'].includes(body.status as string)) {

      // Customer-domain visit capture (additive — never blocks completion):
      // one visit row + VisitRecorded event per completed order.
      try {
        const order = await db.prepare(
          `SELECT total, payment_status, order_type, table_id, customer_email, customer_phone, tenant_id FROM orders WHERE id = ?${tenantClause}`
        ).bind(id, ...tenantBinds).first<{ total: number; payment_status?: string | null; order_type: string | null; table_id: string | null; customer_email: string | null; customer_phone: string | null; tenant_id?: string | null }>().catch(() =>
          (tenantId === 'default' || tenantId === '*')
            ? db.prepare(
                'SELECT total, payment_status, order_type, table_id, customer_email, customer_phone FROM orders WHERE id = ?'
              ).bind(id).first<{ total: number; payment_status?: string | null; order_type: string | null; table_id: string | null; customer_email: string | null; customer_phone: string | null; tenant_id?: string | null }>()
            : null
        );

        const orderPayStatus = String(order?.payment_status ?? '').trim().toLowerCase();
        const isSettledForVisit = ['paid', 'completed', 'partially_refunded'].includes(orderPayStatus);
        if (order && isSettledForVisit) {
          const { sanitizeCustomerIdentity } = await import('../policies/loyalty-trigger');
          const { normalizedPhone, email: sanitizedEmail } = sanitizeCustomerIdentity(
            order.customer_phone,
            order.customer_email,
          );
          const orderTenant = typeof order.tenant_id === 'string' && order.tenant_id.trim()
            ? order.tenant_id.trim()
            : (tenantId && tenantId !== '*' ? tenantId : 'default');
          let visitCustomer: { id: string } | null = null;
          if (normalizedPhone || sanitizedEmail) {
            try {
              visitCustomer = await db.prepare(
                "SELECT id FROM customers WHERE ((email = ? AND email IS NOT NULL) OR (phone = ? AND phone IS NOT NULL)) AND (? = '*' OR COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4) LIMIT 1"
              ).bind(sanitizedEmail, normalizedPhone, orderTenant, orderTenant).first<{ id: string }>();
            } catch {
              if (orderTenant === 'default' || orderTenant === '*') {
                visitCustomer = await db.prepare(
                  'SELECT id FROM customers WHERE (email = ? AND email IS NOT NULL) OR (phone = ? AND phone IS NOT NULL) LIMIT 1'
                ).bind(sanitizedEmail, normalizedPhone).first<{ id: string }>().catch(() => null);
              }
            }
          }

          if (visitCustomer) {
            const { recordVisit } = await import('@aura/domain-customer');
            // dine_in + table_id = QR-table order; dine_in without = walk-in.
            const visitChannel: 'in_store' | 'qr_table' | 'online_pickup' | 'online_delivery' =
              order.order_type === 'delivery' ? 'online_delivery'
              : order.order_type === 'takeaway' ? 'online_pickup'
              : order.table_id ? 'qr_table'
              : 'in_store';
            const visitResult = await recordVisit({
              db, customerId: visitCustomer.id, orderId: id,
              spent: order.total, channel: visitChannel,
              tenantId: orderTenant
            });
            if (visitResult.created) {
              log.info('Visit recorded', { customer_id: visitCustomer.id, order_id: id, channel: visitChannel });
            }
          }
        }
      } catch (visitErr) {
        log.warn('Visit capture error (non-blocking):', { message: (visitErr as Error).message, orderId: id });
      }

      try {
        const order = await db.prepare(
          `SELECT total, payment_status, customer_id, customer_email, customer_phone, tenant_id FROM orders WHERE id = ?${tenantClause}`
        ).bind(id, ...tenantBinds).first<{ total: number; payment_status?: string | null; customer_id?: string | null; customer_email: string | null; customer_phone: string | null; tenant_id?: string | null }>().catch(() =>
          (tenantId === 'default' || tenantId === '*')
            ? db.prepare(
                'SELECT total, payment_status, customer_id, customer_email, customer_phone FROM orders WHERE id = ?'
              ).bind(id).first<{ total: number; payment_status?: string | null; customer_id?: string | null; customer_email: string | null; customer_phone: string | null; tenant_id?: string | null }>()
            : null
        );

        const hasPaymentStatusCol = Boolean(order && (order as Record<string, unknown>).payment_status !== undefined);
        const normalizedOrderPayStatus = String(order?.payment_status ?? '').trim().toLowerCase();
        if (order && order.total >= 20000 && (!hasPaymentStatusCol || normalizedOrderPayStatus === 'paid')) {
          let customerId = order.customer_id || null;
          if (!customerId) {
            const { sanitizeCustomerIdentity } = await import('../policies/loyalty-trigger');
            const { normalizedPhone, email: sanitizedEmail } = sanitizeCustomerIdentity(
              order.customer_phone,
              order.customer_email,
            );
            const orderTenant = typeof order.tenant_id === 'string' && order.tenant_id.trim()
              ? order.tenant_id.trim()
              : (tenantId && tenantId !== '*' ? tenantId : 'default');
            let customer: { id: string } | null = null;
            if (normalizedPhone || sanitizedEmail) {
              try {
                customer = await db.prepare(
                  "SELECT id FROM customers WHERE ((email = ? AND email IS NOT NULL) OR (phone = ? AND phone IS NOT NULL)) AND (? = '*' OR COALESCE(NULLIF(tenant_id, ''), 'default') = ? OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?4) LIMIT 1"
                ).bind(sanitizedEmail, normalizedPhone, orderTenant, orderTenant).first<{ id: string }>();
              } catch {
                if (orderTenant === 'default' || orderTenant === '*') {
                  customer = await db.prepare(
                    'SELECT id FROM customers WHERE (email = ? AND email IS NOT NULL) OR (phone = ? AND phone IS NOT NULL) LIMIT 1'
                  ).bind(sanitizedEmail, normalizedPhone).first<{ id: string }>().catch(() => null);
                }
              }
            }
            customerId = customer?.id || null;
          }

          if (customerId) {
            const { rewardReferralOnFirstOrder, resolveReferralPolicy, DEFAULT_REFERRAL_POLICY } = await import('@aura/domain-crm');
            const orderTenantForRef =
              typeof order.tenant_id === 'string' && order.tenant_id.trim()
                ? order.tenant_id.trim()
                : (tenantId && tenantId !== '*' ? tenantId : undefined);
            const refPolicy = await resolveReferralPolicy(env.AUTH_KV as any, orderTenantForRef).catch(() => DEFAULT_REFERRAL_POLICY);
            const result = await rewardReferralOnFirstOrder(
              db, customerId, id, order.total, refPolicy, orderTenantForRef
            );
            if (result.success) {
              log.info('Refer v3: +10k cashback granted', { customer_id: customerId });
            }
          }
        }
      } catch (referErr) {
        log.warn('Refer v3 error (non-blocking):', { message: (referErr as Error).message });
      }

      if (body.status === 'completed' && results[0]?.table_id) {
        await releaseTableIfNoActiveOrders(db, String(results[0].table_id), effectiveEventTenant).catch(() => false);
      }

      // ERPNext e-invoice trigger (fire-and-forget, non-blocking)
      if (env.AUTH_KV) {
        const rawErpTenant = (results[0] as Record<string, unknown> | undefined)?.tenant_id;
        const erpOrderTenant =
          typeof rawErpTenant === 'string' && rawErpTenant.trim()
            ? rawErpTenant.trim()
            : (tenantId && tenantId !== '*' ? tenantId : 'default');
        const erpTask = (async () => {
          try {
            const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
            const erpPrefix = erpOrderTenant === 'default' ? 'erpnext' : `erpnext:${erpOrderTenant}`;
            // Never fall back to the default tenant's ERPNext URL for a
            // non-default store, as that would push another store's orders into
            // HQ's accounting ledger.
            const erpnextUrl = await kv.get(`${erpPrefix}:api_url`);
            if (!erpnextUrl) {
              log.info('ERPNext not configured via KV, skipping e-invoice');
              return;
            }

            const orderRow = await db.prepare(
              'SELECT id, items, customer_phone, customer_email, customer_name, customer_address, total, shipping_fee, discount, discount_amount, payment_status, created_at, notes FROM orders WHERE id = ?'
            ).bind(id).first<Record<string, unknown>>().catch(() =>
              db.prepare(
                'SELECT id, items, customer_phone, customer_email, customer_name, customer_address, total, shipping_fee, discount, payment_status, created_at, notes FROM orders WHERE id = ?'
              ).bind(id).first<Record<string, unknown>>().catch(() =>
                db.prepare(
                  'SELECT id, items, customer_phone, customer_email, customer_name, customer_address, total, shipping_fee, discount, created_at, notes FROM orders WHERE id = ?'
                ).bind(id).first<Record<string, unknown>>()
              )
            );

            if (!orderRow) {
              log.warn('Order not found for ERPNext invoice', { order_id: id });
              return;
            }

            const erpPaymentStatus = String(
              orderRow.payment_status ?? (results[0] as Record<string, unknown> | undefined)?.payment_status ?? ''
            )
              .trim()
              .toLowerCase();
            if (erpPaymentStatus && !['paid', 'completed', 'partially_refunded'].includes(erpPaymentStatus)) {
              log.info('Skipping ERPNext e-invoice for unpaid order', { order_id: id, payment_status: erpPaymentStatus });
              return;
            }

            const rawDiscountAmount = Number(orderRow.discount_amount);
            const rawDiscount = Number(orderRow.discount);
            const resolvedDiscount =
              Number.isFinite(rawDiscountAmount) && rawDiscountAmount > 0
                ? rawDiscountAmount
                : Number.isFinite(rawDiscount) && rawDiscount > 0
                  ? rawDiscount
                  : Number.isFinite(rawDiscountAmount) && orderRow.discount_amount !== null && orderRow.discount_amount !== undefined
                    ? rawDiscountAmount
                    : Number.isFinite(rawDiscount) && orderRow.discount !== null && orderRow.discount !== undefined
                      ? rawDiscount
                      : undefined;
            const resolvedTotal = Number(orderRow.total);

            const { createErpnextClientWithKv } = await import('worker/src/clients/erpnext-client');
            const { ErpnextAccountingClient } = await import('worker/src/clients/erpnext-accounting-client');

            const erpnextClient = await createErpnextClientWithKv(
              env as unknown as ErpnextEnv & { AUTH_KV?: import('@cloudflare/workers-types').KVNamespace },
              erpOrderTenant
            );
            if (!erpnextClient) {
              log.error('Failed to create ERPNext client despite KV config', { order_id: id });
              return;
            }

            const accountingClient = new ErpnextAccountingClient(erpnextClient, db);

            await accountingClient.processOrderToInvoice({
              id: orderRow.id as string,
              items: orderRow.items as string | Array<Record<string, unknown>> | undefined,
              ...(Number.isFinite(resolvedTotal) ? { total: resolvedTotal } : {}),
              ...(resolvedDiscount !== undefined ? { discount_amount: resolvedDiscount } : {}),
              customer_phone: orderRow.customer_phone as string | undefined,
              customer_email: orderRow.customer_email as string | undefined,
              customer_name: orderRow.customer_name as string | undefined,
              customer_address: orderRow.customer_address as string | undefined
            }, env as unknown as WorkerEnv, erpOrderTenant);

            log.info('ERPNext e-invoice created', { order_id: id });
          } catch (erpErr) {
            log.error('ERPNext e-invoice error (non-blocking):', { message: (erpErr as Error).message, order_id: id });
          }
        })();
        const execCtx = env.executionCtx as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
        try {
          execCtx?.waitUntil?.(erpTask);
        } catch {
          // waitUntil unavailable in unit test context
        }
      }
    }

    return jsonResponse({
      success: true,
      message: 'Order updated successfully'
    });
  } catch (error) {
    log.error('UpdateOrder error:', { message: (error as Error).message });
    return errorResponse('Failed to update order', 500);
  }
}
