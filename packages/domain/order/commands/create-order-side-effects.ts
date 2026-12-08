import { findContactCustomer } from '../../customer/phone';
/**
 * Orders — Post-order side effects
 * Loyalty, notifications, inventory, analytics, ERPNext sync.
 */

import { createLogger } from 'worker/src/middleware/logger';
import { createMetricsCollector } from 'worker/src/lib/metrics-collector';
import { generateId } from '../model/helpers';
import { notifyTelegram } from '../notifications/telegram';
import { deductInventoryForOrder } from '@aura/domain-inventory';
import { isHeldOutOfKds } from '@aura/domain-kitchen';
import { resolveTenantErpnextCredentials } from 'worker/src/lib/erpnext-credentials';
import { syncOrderToERPNext } from 'worker/src/tree/erpnext/sync.js';
import type { OrderSnapshotResult } from '../policies/order-snapshot';
import { sanitizeCustomerIdentity } from '../policies/loyalty-trigger';

const log = createLogger({ route: 'orders:side-effects' });

export interface PostOrderParams {
  db: import('@cloudflare/workers-types').D1Database;
  env: Record<string, unknown>;
  ctx?: { waitUntil?: (p: Promise<unknown>) => void };
  orderId: string;
  tenantId?: string;
  data: {
    customer_name: string;
    customer_phone: string;
    customer_email?: string | null;
    customer_address?: string | null;
    customer_id?: string | null;
    table_id?: string | null;
    order_type?: string | null;
    notes?: string | null;
  };
  snapshot: OrderSnapshotResult;
  validatedMethod: string;
  resolvedTableId: string | null;
  initialPaymentStatus?: string;
}

export function formatKdsPushOriginLabel(input: {
  orderType?: string | null;
  tableId?: string | null;
}): string {
  const normalizedType = typeof input.orderType === 'string' ? input.orderType.trim().toLowerCase() : '';
  if (normalizedType === 'delivery') {
    return 'Giao tận nơi';
  }
  const rawTable = typeof input.tableId === 'string' ? input.tableId.trim() : '';
  if (rawTable) {
    return /^(bàn|table)\b/i.test(rawTable) ? rawTable : `Bàn ${rawTable}`;
  }
  return 'Mang đi';
}

export async function runPostOrderSideEffects(params: PostOrderParams): Promise<void> {
  const { db, env, ctx, orderId, data, snapshot, validatedMethod, resolvedTableId } = params;

  const rawParamTenant = params.tenantId && params.tenantId.trim() ? params.tenantId.trim() : '';
  const isWildcard = rawParamTenant === '*' || rawParamTenant.toLowerCase() === 'hq';
  let effectiveTenant = rawParamTenant && !isWildcard ? rawParamTenant : 'default';
  if ((!rawParamTenant || isWildcard) && orderId) {
    try {
      const ordRow = await db
        .prepare('SELECT tenant_id FROM orders WHERE id = ?')
        .bind(orderId)
        .first<{ tenant_id?: string | null }>()
        .catch(() => null);
      if (ordRow && 'tenant_id' in ordRow && ordRow.tenant_id !== undefined) {
        const ordTenant = typeof ordRow.tenant_id === 'string' && ordRow.tenant_id.trim() ? ordRow.tenant_id.trim() : '';
        if (ordTenant && ordTenant !== '*' && ordTenant.toLowerCase() !== 'hq') {
          effectiveTenant = ordTenant;
        }
      }
    } catch {
      // Optional orders lookup in minimal test mocks
    }
  }

  let customerIdForCapture: string | null = data.customer_id || null;
  const { normalizedPhone: validPhone, email: validEmail } = sanitizeCustomerIdentity(
    data.customer_phone,
    data.customer_email,
  );
  let ambiguousContact = false;
  let matchedCustomer: { id: string } | null = null;
  if (!customerIdForCapture && (validPhone || validEmail)) {
    try {
      matchedCustomer = await findContactCustomer(db, effectiveTenant, validPhone, validEmail);
    } catch {
      ambiguousContact = true;
    }
  }
  if (matchedCustomer) {
    customerIdForCapture = matchedCustomer.id;
  } else if (!customerIdForCapture && !ambiguousContact && validEmail) {
    const newCustId = generateId('CUST_');
    try {
      await db.prepare(`
        INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, tenant_id)
        VALUES (?, ?, ?, ?, 0, 0, 'bronze', ?)
        ON CONFLICT DO NOTHING
      `).bind(newCustId, validEmail, data.customer_name, validPhone, effectiveTenant).run();
    } catch {
      if (effectiveTenant === 'default') {
        await db.prepare(`
          INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier)
          VALUES (?, ?, ?, ?, 0, 0, 'bronze')
          ON CONFLICT DO NOTHING
        `).bind(newCustId, validEmail, data.customer_name, validPhone).run().catch(() => {});
      }
    }
    let linkedCust: { id: string } | null = null;
    try {
      linkedCust = await db.prepare(
        "SELECT id FROM customers WHERE email = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      ).bind(validEmail, effectiveTenant).first<{ id: string }>();
    } catch {
      if (effectiveTenant === 'default') {
        linkedCust = await db.prepare('SELECT id FROM customers WHERE email = ?').bind(validEmail).first<{ id: string }>().catch(() => null);
      }
    }
    if (linkedCust) customerIdForCapture = linkedCust.id;
  } else if (!customerIdForCapture && !ambiguousContact && validPhone) {
    const digits = validPhone;
    if (digits.length >= 9 && digits.length <= 15) {
      let existing: { id: string } | null = null;
      try {
        existing = await db.prepare(
          "SELECT id FROM customers WHERE phone = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        ).bind(digits, effectiveTenant).first<{ id: string }>();
      } catch {
        if (effectiveTenant === 'default') {
          existing = await db.prepare('SELECT id FROM customers WHERE phone = ?').bind(digits).first<{ id: string }>().catch(() => null);
        }
      }
      if (!existing) {
        const custId = generateId('CUST_');
        const wid = generateId('wal_');
        const now = new Date().toISOString();
        const syntheticEmail = effectiveTenant === 'default'
          ? `${digits}@loyalty.aura`
          : `${digits}+${effectiveTenant}@loyalty.aura`;
        try {
          await db.prepare(`
            INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, source, created_at, updated_at, tenant_id)
            VALUES (?, ?, ?, ?, 0, 0, 'bronze', 'checkout', ?, ?, ?)
            ON CONFLICT DO NOTHING
          `).bind(custId, syntheticEmail, data.customer_name, digits, now, now, effectiveTenant).run();
        } catch {
          if (effectiveTenant === 'default') {
            await db.prepare(`
              INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, source, created_at, updated_at)
              VALUES (?, ?, ?, ?, 0, 0, 'bronze', 'checkout', ?, ?)
              ON CONFLICT DO NOTHING
            `).bind(custId, syntheticEmail, data.customer_name, digits, now, now).run().catch(() => {});
          }
        }
        const insertedForTenant = await db.prepare(
          "SELECT id FROM customers WHERE phone = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        ).bind(digits, effectiveTenant).first<{ id: string }>().catch(() =>
          effectiveTenant === 'default'
            ? db.prepare('SELECT id FROM customers WHERE phone = ?').bind(digits).first<{ id: string }>().catch(() => null)
            : null
        );
        if (insertedForTenant) {
          try {
            await db.prepare(`
              INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at, tenant_id)
              VALUES (?, ?, 0, 0, 0, ?, ?, ?)
              ON CONFLICT DO NOTHING
            `).bind(wid, insertedForTenant.id, now, now, effectiveTenant).run();
          } catch {
            if (effectiveTenant === 'default') {
              await db.prepare(`
                INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at)
                VALUES (?, ?, 0, 0, 0, ?, ?)
                ON CONFLICT DO NOTHING
              `).bind(wid, insertedForTenant.id, now, now).run().catch(() => {});
            }
          }
          customerIdForCapture = insertedForTenant.id;
        }
      } else {
        customerIdForCapture = existing.id;
      }
    }
  }

  // CRM attribution from public contact fields must never rewrite orders.customer_id.
  // That column is an authorization owner, assigned only by the canonical ownership policy.

  if (customerIdForCapture && ctx?.waitUntil) {
    const captureCustId = customerIdForCapture;
    ctx.waitUntil((async () => {
      try {
        const { identifyCustomer, linkOrder } = await import('@aura/domain-customer');
        const identity = await identifyCustomer({
          db, customerId: captureCustId,
          phone: validPhone || undefined, email: validEmail || undefined,
          source: 'checkout',
          tenantId: effectiveTenant
        });
        if (identity) {
          await linkOrder({
            db, customerId: captureCustId, orderId,
            total: snapshot.total, orderType: data.order_type || undefined,
            tenantId: effectiveTenant
          });
        }
      } catch (custErr) {
        log.warn('Customer capture error (non-blocking):', { message: (custErr as Error).message, orderId });
      }
    })());
  }

  const isInitiallyPaid = ['paid', 'completed'].includes(String(params.initialPaymentStatus || '').trim().toLowerCase());

  if (ctx?.waitUntil && isInitiallyPaid) {
    ctx.waitUntil((async () => {
      const creds = await resolveTenantErpnextCredentials(env, effectiveTenant);
      if (!creds) {
        return;
      }
      const mappedErpItems = snapshot.items.map((it) => ({
        item_code: it.menuItemId,
        product_id: it.menuItemId,
        quantity: it.quantity,
        unit_price: it.unitPriceCents,
        rate: it.unitPriceCents,
        subtotal: it.subtotalCents,
        amount: it.subtotalCents,
      }));
      await syncOrderToERPNext(
        {
          ERPNEXT_URL: creds.url,
          ERPNEXT_API_KEY: creds.apiKey,
          ERPNEXT_API_SECRET: creds.apiSecret,
        },
        orderId,
        {
          customer_name: data.customer_name, customer_phone: data.customer_phone,
          customer_id: undefined, table_id: resolvedTableId,
          items: mappedErpItems,
          total: snapshot.total, payment_method: validatedMethod, notes: data.notes ?? undefined
        }
      );
    })());
  }

  if (validatedMethod === 'cod') {
    const telegramPromise = notifyTelegram(env, {
      id: orderId, items: snapshot.items, total: snapshot.total,
      customer_name: data.customer_name, customer_phone: data.customer_phone,
      customer_address: data.customer_address, payment_method: validatedMethod,
      notes: data.notes
    }).catch(e => log.error('Telegram async error:', { message: (e as Error).message }));
    if (ctx?.waitUntil) ctx.waitUntil(telegramPromise);
    else await telegramPromise;
  }

  const heldFromKds = isHeldOutOfKds({
    notes: data.notes,
    items: snapshot.items,
    payment_method: validatedMethod,
    payment_status: params.initialPaymentStatus ?? (snapshot.total === 0 ? 'paid' : 'unpaid'),
    status: 'pending',
    order_type: data.order_type,
  });
  if (!heldFromKds) {
    const { sendPushToStaff } = await import('worker/src/tree/push/notifier.js');
    const { STAFF_PUSH_ROLE } = await import('worker/src/tree/push/roles.js');
    const pushEnv: import('worker/src/tree/push/notifier').PushEnv = {
      AURA_DB: db,
      VAPID_PUBLIC_KEY: typeof env.VAPID_PUBLIC_KEY === 'string' ? env.VAPID_PUBLIC_KEY : undefined,
      VAPID_PRIVATE_KEY: typeof env.VAPID_PRIVATE_KEY === 'string' ? env.VAPID_PRIVATE_KEY : undefined,
      VAPID_EMAIL: typeof env.VAPID_EMAIL === 'string' ? env.VAPID_EMAIL : undefined,
      PILOT_STORE: typeof env.PILOT_STORE === 'string' ? env.PILOT_STORE : undefined,
    };
    const originLabel = formatKdsPushOriginLabel({
      orderType: data.order_type,
      tableId: resolvedTableId ?? data.table_id,
    });
    const pushPromise = sendPushToStaff(pushEnv, {
      title: 'Đơn hàng mới 🍳',
      body: `${originLabel} — ${snapshot.items.length} món`,
      data: { url: '/kds', orderId }
    }, STAFF_PUSH_ROLE, undefined, effectiveTenant).catch(e => log.warn('Push notify failed:', { message: (e as Error).message }));
    if (ctx?.waitUntil) ctx.waitUntil(pushPromise);
    else await pushPromise;
  }

  if (ctx?.waitUntil) {
    const mc = createMetricsCollector(db);
    ctx.waitUntil(mc.recordMetric('order_created', snapshot.total, {
      payment_method: validatedMethod, is_anonymous: !data.customer_email, tenant_id: effectiveTenant
    }));
  }

  try {
    await deductInventoryForOrder(
      env as unknown as import('worker/src/types/env').Env,
      orderId,
      snapshot.items.map(i => ({ product_id: i.menuItemId, quantity: i.quantity, name: i.name })),
      effectiveTenant
    );
  } catch (e) {
    const errMsg = (e as Error).message;
    log.warn('Inventory deduction failed for order', { orderId, tenantId: effectiveTenant, message: errMsg });
    try {
      const mc = createMetricsCollector(db);
      const metricPromise = mc.recordMetric('inventory_deduction_failed', 1, {
        order_id: orderId,
        tenant_id: effectiveTenant,
        error: errMsg,
      });
      if (ctx?.waitUntil) ctx.waitUntil(metricPromise);
      else await metricPromise;
    } catch {
      // Non-blocking metrics fallback
    }
  }

  if (validEmail) {
    const { sendEmail } = await import('worker/src/lib/email.js');
    const { renderOrderConfirm } = await import('worker/src/templates/order-confirm.js');
    const paymentLabels: Record<string, string> = { cod: 'COD', payos: 'PayOS' };
    const emailPromise = sendEmail(env, {
      to: validEmail,
      subject: `Xác nhận đơn hàng #${orderId} — AURA CAFE`,
      html: renderOrderConfirm({
        id: orderId,
        items: snapshot.items.map(i => ({ name: i.name, qty: i.quantity, price: i.unitPriceCents })),
        total: snapshot.total,
        payment_method: paymentLabels[validatedMethod] || validatedMethod
      })
    }).catch(e => log.error('Email order confirm error:', { message: (e as Error).message }));
    if (ctx?.waitUntil) ctx.waitUntil(emailPromise);
  }
}
