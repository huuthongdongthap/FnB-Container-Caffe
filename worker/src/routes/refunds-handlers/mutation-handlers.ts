import type { Hono, Context } from 'hono';
import { requireAuth } from '../../middleware/auth';
import { audit } from '../../middleware/audit-log';
import {
  canAccessPaymentOrder,
  FINANCIAL_ROLES,
  hasFinancialRole,
  resolvePaymentTenantScope,
  verifyPaymentOrderToken,
} from '../../../../packages/domain/payment/policies/payment-access';
import { publishOrderEvent } from '../../../../packages/domain/order/policies/customer-order-payload';
import {
  adjustShiftCustodyForCashRefund,
  compensateVoidedOrder,
} from '../../../../packages/domain/order/policies/order-rollback';
import { hasIssuedEInvoice } from '../openapi-orders-handlers/order-cancel-handlers';
import {
  fanOutOrderBroadcast,
  normalizeBroadcastTotal,
  parseBroadcastItems,
  parseBroadcastTimestamp,
} from '../../../../packages/domain/order/policies/order-broadcast';
import type { Env } from '../../types/env';
import { processRefundLoyalty } from './loyalty-work';
import { log, refundRequestSchema, ERRORS } from './helpers';

export async function handleRefund(c: Context<{ Bindings: Env }>, openApi = false): Promise<Response> {
  if (!hasFinancialRole(c)) return c.json({ success: false, error: 'Forbidden' }, 403);
  const scope = resolvePaymentTenantScope(c, false);
  if (!scope) return c.json({ success: false, error: 'Forbidden' }, 403);
  const tenantId = scope.wildcard ? '*' : scope.tenantId;
  // Parse request JSON before the refund settlement error boundary so malformed payloads
  // return a 400 client error rather than a 500 reconciliation alert.
  let body: Record<string, unknown>;
  try {
    const raw = await c.req.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return c.json({ success: false, error: 'Invalid JSON body' }, 400);
    }
    body = raw as Record<string, unknown>;
  } catch {
    return c.json({ success: false, error: 'Invalid JSON body' }, 400);
  }
  const db = c.env.AURA_DB;
  try {
    const rawPaymentId = body.paymentId !== undefined && body.paymentId !== null ? String(body.paymentId).trim() : '';
    const rawOrderId = body.orderId !== undefined && body.orderId !== null ? String(body.orderId).trim() : '';
    if (!rawPaymentId && !rawOrderId) return c.json({ success: false, error: 'Missing paymentId' }, 400);
    const preParsed = refundRequestSchema.safeParse(
      openApi
        ? {
            ...body,
            amount: body.amount ?? 1,
            reason: body.reason === undefined ? 'Staff refund' : body.reason,
          }
        : body
    );
    if (!preParsed.success) return c.json({ success: false, error: preParsed.error.issues[0].message }, 400);
    const rawIdempotencyKey =
      typeof body.idempotency_key === 'string' && body.idempotency_key.trim()
        ? body.idempotency_key.trim()
        : typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
          ? body.idempotencyKey.trim()
          : (typeof c.req.header === 'function' ? c.req.header('idempotency-key') || '' : '').trim();
    const manualTransferRef = typeof body.manual_transfer_ref === 'string' && body.manual_transfer_ref.trim()
      ? body.manual_transfer_ref.trim()
      : (typeof body.manualTransferRef === 'string' && body.manualTransferRef.trim()
        ? body.manualTransferRef.trim()
        : '');
    // An order may have multiple payment attempts. A settled reference identifies
    // its original payment even when another paid attempt now wins generic lookup.
    const replayLookupRef = manualTransferRef || rawIdempotencyKey;
    const referencedTransfer = !rawPaymentId && rawOrderId && replayLookupRef
      ? await db.prepare(`SELECT t.payment_id FROM payment_refund_transfers t
          JOIN payments p ON p.id = t.payment_id JOIN orders o ON o.id = p.order_id
          WHERE t.manual_transfer_ref = ? AND p.order_id = ?
            AND t.tenant_id = COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default')
            AND (? = '*' OR t.tenant_id = ?) LIMIT 1`)
          .bind(replayLookupRef, rawOrderId, tenantId, tenantId).first<{ payment_id: string }>()
      : null;
    const resolvedPaymentId = rawPaymentId || referencedTransfer?.payment_id || '';
    const lookupColumn = resolvedPaymentId ? 'p.id' : 'p.order_id';
    const lookupValue = resolvedPaymentId || rawOrderId;
    const orderByClause = resolvedPaymentId
      ? ''
      : " ORDER BY CASE WHEN LOWER(COALESCE(p.status, '')) IN ('paid', 'completed') THEN 0 ELSE 1 END, p.created_at DESC LIMIT 1";
    type RefundPaymentRow = {
      id: string;
      order_id: string;
      method: string;
      amount: number;
      status: string;
      transaction_id: string;
      refund_status: string | null;
      refund_amount?: number | null;
      tenant_id: string | null;
      customer_id: string | null;
      order_status?: string | null;
      order_token?: string | null;
      guest_token_hash?: string | null;
      orderTokenVerified?: boolean;
    };
    let payment: RefundPaymentRow | null = null;
    try {
      payment = await db
        .prepare(
          `SELECT p.*, o.tenant_id, o.customer_id, o.guest_token_hash, o.status AS order_status
           FROM payments p JOIN orders o ON o.id = p.order_id
           WHERE ${lookupColumn} = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)${orderByClause}`
        )
        .bind(lookupValue, tenantId, tenantId)
        .first<RefundPaymentRow>();
    } catch {
      try {
        payment = await db
          .prepare(
            `SELECT p.*, o.tenant_id, o.customer_id, o.order_token, o.status AS order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE ${lookupColumn} = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)${orderByClause}`
          )
          .bind(lookupValue, tenantId, tenantId)
          .first<RefundPaymentRow>();
      } catch {
        payment = await db
          .prepare(
            `SELECT p.*, o.tenant_id, o.customer_id, o.status AS order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE ${lookupColumn} = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)${orderByClause}`
          )
          .bind(lookupValue, tenantId, tenantId)
          .first<RefundPaymentRow>();
      }
    }
    if (payment) {
      payment.orderTokenVerified = await verifyPaymentOrderToken(c, payment);
    }
    if (!payment || !canAccessPaymentOrder(c, payment)) return c.json(ERRORS.PAYMENT_NOT_FOUND, 404);
    if (rawPaymentId && rawOrderId && String(payment.order_id) !== rawOrderId) {
      return c.json({ success: false, error: 'paymentId does not belong to the specified orderId' }, 400);
    }
    const user = c.get('user');
    const userRole = String(user?.role || '').trim().toLowerCase();
    const canManualRefund = ['owner', 'manager', 'admin', 'super_admin'].includes(userRole);
    const effectivePaymentTenant = (payment.tenant_id && String(payment.tenant_id).trim()) || 'default';
    const normPaymentMethod = String(payment.method || '').trim().toLowerCase();
    const isCashOrCodPayment = normPaymentMethod === 'cod' || normPaymentMethod === 'cash';
    const isManualBankTransferPayment = ['bank_transfer', 'qr', 'vietqr'].includes(normPaymentMethod);
    const isVerifiedPayosPayment = normPaymentMethod === 'payos' && /^\d+$/.test(payment.transaction_id || '');

    if (await hasIssuedEInvoice(db, payment.order_id)) {
      return c.json({
        success: false,
        code: 'EINVOICE_ADJUSTMENT_REQUIRED',
        error: 'Order already has an issued e-invoice; issue an adjustment or replacement credit note instead of refunding directly',
      }, 409);
    }

    if (manualTransferRef) {
      if (!canManualRefund) {
        return c.json({ success: false, error: 'Only owner or manager can confirm manual bank-transfer refund' }, 403);
      }
      if (manualTransferRef.length > 200) {
        return c.json({ success: false, error: 'Transfer reference must be 200 characters or fewer' }, 400);
      }
      if (!isCashOrCodPayment) {
        const ready = await db.prepare('SELECT tenant_id FROM refund_tenant_readiness WHERE tenant_id = ?')
          .bind(effectivePaymentTenant).first();
        if (!ready) return c.json({ success: false, code: 'REFUND_HISTORY_UNRECONCILED',
          error: 'Tenant refund history must be reconciled before manual refunds are enabled' }, 409);
      }
    }
    // Partial refunds accumulate; each tranche is capped at the still-unrefunded balance.
    const priorRefunded = payment.refund_status === 'partial' ? Math.max(0, Number(payment.refund_amount) || 0) : 0;
    const refundableBalance = Math.max(0, Number(payment.amount) - priorRefunded);
    const parsed = refundRequestSchema.safeParse(
      openApi
        ? { ...body, amount: body.amount ?? (refundableBalance > 0 ? refundableBalance : Number(payment.amount) || 1), reason: body.reason === undefined ? 'Staff refund' : body.reason }
        : body,
    );
    if (!parsed.success) return c.json({ success: false, error: parsed.error.issues[0].message }, 400);
    const requestedAmount = parsed.data.amount ?? (refundableBalance > 0 ? refundableBalance : Number(payment.amount));

    let lookupTransferRef =
      manualTransferRef || (isCashOrCodPayment && canManualRefund ? rawIdempotencyKey : '');
    if (!lookupTransferRef && isCashOrCodPayment && canManualRefund) {
      // When an authorized cash/COD refund omits idempotency_key/manual_transfer_ref, check for
      // an unfinished deterministic cash_ref:<paymentId>:... tranche before rejecting replay.
      try {
        const cashRefPrefix = `cash_ref:${payment.id}:`;
        const pendingCashRow = await db
          .prepare(
            `SELECT t.manual_transfer_ref
             FROM payment_refund_transfers t
             JOIN refund_loyalty_work w
               ON w.tenant_id = t.tenant_id AND w.reversal_key = t.manual_transfer_ref
             WHERE t.tenant_id = ?
               AND t.payment_id = ?
               AND SUBSTR(t.manual_transfer_ref, 1, ?) = ?
               AND w.status IN ('pending', 'failed')
               AND (? IS NULL OR t.amount = ?)
             ORDER BY t.created_at DESC
             LIMIT 1`,
          )
          .bind(
            effectivePaymentTenant,
            payment.id,
            cashRefPrefix.length,
            cashRefPrefix,
            body.amount !== undefined ? requestedAmount : null,
            body.amount !== undefined ? requestedAmount : null,
          )
          .first<{ manual_transfer_ref?: string }>();
        if (pendingCashRow?.manual_transfer_ref) {
          lookupTransferRef = String(pendingCashRow.manual_transfer_ref);
        } else if (refundableBalance > 0) {
          const candidateCashRef = `cash_ref:${payment.id}:${priorRefunded}:${requestedAmount}`;
          const existingCandidate = await db
            .prepare(
              'SELECT manual_transfer_ref FROM payment_refund_transfers WHERE tenant_id = ? AND manual_transfer_ref = ? LIMIT 1',
            )
            .bind(effectivePaymentTenant, candidateCashRef)
            .first<{ manual_transfer_ref?: string }>();
          if (existingCandidate?.manual_transfer_ref) {
            lookupTransferRef = String(existingCandidate.manual_transfer_ref);
          }
        }
      } catch {
        // Proceed with standard validation if transfer ledger query fails
      }
    }

    if (lookupTransferRef) {
      if (lookupTransferRef.length > 200) {
        return c.json({ success: false, error: 'Transfer reference must be 200 characters or fewer' }, 400);
      }
      const existingTransfer = await db.prepare(
        `SELECT t.payment_id, t.amount, t.reason, w.status AS loyalty_status
         FROM payment_refund_transfers t LEFT JOIN refund_loyalty_work w
           ON w.tenant_id = t.tenant_id AND w.reversal_key = t.manual_transfer_ref
         WHERE t.tenant_id = ? AND t.manual_transfer_ref = ? LIMIT 1`
      ).bind(effectivePaymentTenant, lookupTransferRef)
        .first<{ payment_id: string; amount: number; reason: string; loyalty_status: string | null }>();
      if (existingTransfer) {
        // A `failed` row is terminal for automated retries only: an operator replay with the
        // same transfer reference must still be able to settle it and finish idempotent side effects.
        if (existingTransfer.payment_id !== payment.id || (body.amount !== undefined && body.amount !== existingTransfer.amount)
          || !['pending', 'failed'].includes(String(existingTransfer.loyalty_status ?? ''))) {
          return c.json({ success: false, error: 'Transfer reference already recorded' }, 409);
        }
        const replayNow = new Date().toISOString();
        const replayFullRefund =
          String(payment.status || '').trim().toLowerCase() === 'refunded' ||
          String(payment.refund_status || '').trim().toLowerCase() === 'completed' ||
          Math.max(0, Number(payment.refund_amount ?? existingTransfer.amount)) >= Number(payment.amount);
        if (isCashOrCodPayment) {
          try {
            await adjustShiftCustodyForCashRefund(db, {
              paymentId: payment.id,
              orderId: payment.order_id,
              tenant: effectivePaymentTenant,
              amount: existingTransfer.amount,
              fullRefund: replayFullRefund,
              payoutKey: lookupTransferRef,
              actorId: user?.id || null,
              reason: existingTransfer.reason,
              now: replayNow,
            });
          } catch (custodyErr) {
            log.error('Shift custody adjustment failed on cash refund replay:', {
              message: (custodyErr as Error).message,
              paymentId: payment.id,
              orderId: payment.order_id,
            });
          }
        }
        const replayOrderRow = await db
          .prepare(
            "SELECT status, payment_status, table_id FROM orders WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1",
          )
          .bind(payment.order_id, effectivePaymentTenant)
          .first<{ status?: string | null; payment_status?: string | null; table_id?: string | null }>()
          .catch(() => null);
        const replayOrderLower = String(replayOrderRow?.status ?? payment.order_status ?? 'pending')
          .trim()
          .toLowerCase();
        let hasSettledAuditMarker = false;
        try {
          const auditMarker = await db
            .prepare(
              `SELECT 1 AS ok FROM audit_logs
               WHERE action = 'manual_refund_settled'
                 AND resource_id = ?
                 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
                 AND (INSTR(COALESCE(details, ''), ?) > 0 OR INSTR(COALESCE(metadata, ''), ?) > 0)
               LIMIT 1`,
            )
            .bind(payment.id, effectivePaymentTenant, lookupTransferRef, lookupTransferRef)
            .first<{ ok?: number }>();
          hasSettledAuditMarker = Boolean(auditMarker?.ok);
        } catch {
          hasSettledAuditMarker = false;
        }
        if (!hasSettledAuditMarker && existingTransfer.amount > 0) {
          const shouldDecrementSessionOrder =
            replayFullRefund && !['completed', 'delivered'].includes(replayOrderLower);
          await db
            .prepare(
              `UPDATE table_sessions
               SET total_amount = MAX(0, COALESCE(total_amount, 0) - ?),
                   order_count = CASE WHEN ? = 1 AND COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE order_count END,
                   current_order_id = CASE WHEN ? = 1 AND current_order_id = ? THEN NULL ELSE current_order_id END,
                   updated_at = ?
               WHERE id = (SELECT session_id FROM orders WHERE id = ? AND session_id IS NOT NULL AND session_id != '' LIMIT 1)
                 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`,
            )
            .bind(
              existingTransfer.amount,
              shouldDecrementSessionOrder ? 1 : 0,
              shouldDecrementSessionOrder ? 1 : 0,
              payment.order_id,
              replayNow,
              payment.order_id,
              effectivePaymentTenant,
            )
            .run()
            .catch(() => {});
          try {
            await db.prepare(`INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, details, metadata, tenant_id, created_at)
              VALUES (?, ?, ?, 'manual_refund_settled', 'payment', ?, ?, ?, ?, ?)`)
              .bind(user?.id || 'system', user?.name || user?.email || 'manager', user?.id || null, payment.id,
                JSON.stringify({ manual_transfer_ref: lookupTransferRef, amount: existingTransfer.amount, order_id: payment.order_id, reason: existingTransfer.reason }),
                JSON.stringify({ manual_transfer_ref: lookupTransferRef, amount: existingTransfer.amount }), effectivePaymentTenant, replayNow).run();
          } catch { /* Audit detail is supplemental */ }
        }
        if (replayFullRefund && ['cancelled', 'failed', 'expired', 'completed', 'delivered', 'served'].includes(replayOrderLower)) {
          const isFulfilled = replayOrderLower === 'completed' || replayOrderLower === 'delivered' || replayOrderLower === 'served';
          if (!isFulfilled) {
            try {
              const { restoreInventoryForOrder } = await import('@aura/domain-inventory');
              const restoreEnv = { ...(c.env || {}), AURA_DB: db } as unknown as Parameters<typeof restoreInventoryForOrder>[0];
              await restoreInventoryForOrder(restoreEnv, payment.order_id, effectivePaymentTenant);
            } catch {
              // Non-blocking inventory restore on replay
            }
          }
          await compensateVoidedOrder({
            db,
            env: c.env as unknown as Record<string, unknown>,
            kv: c.env?.AUTH_KV ?? null,
            orderId: payment.order_id,
            tenantId: effectivePaymentTenant,
            now: replayNow,
            reason: existingTransfer.reason,
            preCancelStatus: replayOrderLower,
            actorId: user?.id || null,
            skipInventoryRestore: true,
            skipTableRelease: true,
            skipAccrualReversal: true,
            skipIncentiveRestore: isFulfilled,
          }).catch(() => {});
          if (!isFulfilled && replayOrderRow?.table_id) {
            const { releaseTableIfNoActiveOrders } = await import('../../../../packages/domain/order/policies/table-occupancy-release');
            await releaseTableIfNoActiveOrders(db, String(replayOrderRow.table_id), effectivePaymentTenant).catch(() => {});
          }
        }
        const loyalty = await processRefundLoyalty(db, c.env, { tenantId: effectivePaymentTenant,
          reference: lookupTransferRef, paymentId: payment.id, orderId: payment.order_id,
          customerId: payment.customer_id, amount: existingTransfer.amount, reason: existingTransfer.reason });
        return c.json({ success: true, data: { paymentId: payment.id, orderId: payment.order_id,
          amount: existingTransfer.amount, refund_status: payment.refund_status,
          manual_transfer_ref: lookupTransferRef, loyalty_reversal: loyalty } }, 200);
      }
    }

    const amount = requestedAmount;
    if (!['paid', 'completed'].includes(payment.status)) return c.json(ERRORS.PAYMENT_NOT_PAID, 400);
    const effectiveTransferRef =
      manualTransferRef || (isCashOrCodPayment && canManualRefund ? (rawIdempotencyKey || `cash_ref:${payment.id}:${priorRefunded}:${amount}`) : '');
    const hasManualTransferRef = effectiveTransferRef.length > 0;
    // Only a manually settled transfer or authorized cash refund may add a tranche on top of an existing partial refund.
    if (payment.refund_status && !(payment.refund_status === 'partial' && hasManualTransferRef)) return c.json({ ...ERRORS.PAYMENT_ALREADY_REFUNDED,
      error: 'Refund already submitted or pending reconciliation' }, 409);
    if (amount > refundableBalance) return c.json(ERRORS.AMOUNT_EXCEEDS_PAYMENT, 400);
    if (!isVerifiedPayosPayment && !isCashOrCodPayment && !isManualBankTransferPayment) {
      return c.json({ success: false, error: 'Only verified PayOS, cash/COD, or bank transfer/QR payments support this refund operation' }, 409);
    }
    if (isManualBankTransferPayment && !manualTransferRef) {
      return c.json({ success: false, error: 'manual_transfer_ref is required for bank transfer or QR refunds' }, 400);
    }
    if ((isCashOrCodPayment || isManualBankTransferPayment) && !canManualRefund) {
      return c.json({ success: false, error: 'Only owner or manager can authorize cash, COD, or manual transfer refunds' }, 403);
    }

    if (effectiveTransferRef) {
      const now = new Date().toISOString();
      const refundReason = parsed.data.reason || (isCashOrCodPayment ? 'Cash/COD refund' : 'Manual bank-transfer refund');

      const cumulativeRefunded = priorRefunded + amount;
      const fullRefund = cumulativeRefunded >= Number(payment.amount);
      const refundStatus = fullRefund ? 'completed' : 'partial';
      const updatePayment = isCashOrCodPayment
        ? db.prepare(`UPDATE payments
            SET refund_status = ?, refund_amount = ?, refund_reason = ?, refunded_at = ?,
              status = CASE WHEN ? = 1 THEN 'refunded' ELSE status END, updated_at = ?
            WHERE id = ? AND order_id = ? AND amount = ? AND LOWER(COALESCE(method, '')) IN ('cod', 'cash')
              AND status IN ('paid', 'completed')
              AND (refund_status IS NULL OR refund_status IN ('', 'partial'))
              AND COALESCE(refund_amount, 0) = ? AND ? <= amount
              AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id
                AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)`)
            .bind(refundStatus, cumulativeRefunded, refundReason, now, fullRefund ? 1 : 0, now,
              payment.id, payment.order_id, payment.amount, priorRefunded, cumulativeRefunded,
              effectivePaymentTenant)
        : isManualBankTransferPayment
          ? db.prepare(`UPDATE payments
              SET refund_status = ?, refund_amount = ?, refund_reason = ?, refunded_at = ?,
                status = CASE WHEN ? = 1 THEN 'refunded' ELSE status END, updated_at = ?
              WHERE id = ? AND order_id = ? AND amount = ? AND LOWER(COALESCE(method, '')) IN ('bank_transfer', 'qr', 'vietqr')
                AND status IN ('paid', 'completed')
                AND (refund_status IS NULL OR refund_status IN ('', 'partial'))
                AND COALESCE(refund_amount, 0) = ? AND ? <= amount
                AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id
                  AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)
                AND EXISTS (SELECT 1 FROM refund_tenant_readiness WHERE tenant_id = ?)`)
              .bind(refundStatus, cumulativeRefunded, refundReason, now, fullRefund ? 1 : 0, now,
                payment.id, payment.order_id, payment.amount, priorRefunded, cumulativeRefunded,
                effectivePaymentTenant, effectivePaymentTenant)
          : db.prepare(`UPDATE payments
              SET refund_status = ?, refund_amount = ?, refund_reason = ?, refunded_at = ?,
                status = CASE WHEN ? = 1 THEN 'refunded' ELSE status END, updated_at = ?
              WHERE id = ? AND order_id = ? AND amount = ? AND method = 'payos' AND transaction_id = ?
                AND status IN ('paid', 'completed')
                AND (refund_status IS NULL OR refund_status IN ('', 'partial'))
                AND COALESCE(refund_amount, 0) = ? AND ? <= amount
                AND EXISTS (SELECT 1 FROM orders o WHERE o.id = payments.order_id
                  AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)
                AND EXISTS (SELECT 1 FROM refund_tenant_readiness WHERE tenant_id = ?)`)
              .bind(refundStatus, cumulativeRefunded, refundReason, now, fullRefund ? 1 : 0, now,
                payment.id, payment.order_id, payment.amount, payment.transaction_id, priorRefunded, cumulativeRefunded,
                effectivePaymentTenant, effectivePaymentTenant);
      // The payment, durable transfer identity, retryable loyalty work, and full-refund
      // order transition commit together. CHECK assertions abort the whole D1 batch if
      // any CAS or tenant-scoped order update changes anything other than one row.
      const batch = [
        updatePayment,
        db.prepare(`INSERT INTO payment_refund_transfers
          (tenant_id, manual_transfer_ref, payment_id, amount, reason, actor_id, created_at)
          SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
          .bind(effectivePaymentTenant, effectiveTransferRef, payment.id, amount, refundReason, String(user?.id || 'system'), now),
        db.prepare(`INSERT INTO refund_mutation_guards (settlement_ok)
          VALUES (CASE WHEN changes() = 1 THEN 1 ELSE 0 END)`),
        db.prepare(`INSERT INTO refund_loyalty_work (tenant_id, reversal_key, payment_id, order_id, amount)
          SELECT ?, ?, ?, ?, ? WHERE changes() = 1`)
          .bind(effectivePaymentTenant, effectiveTransferRef, payment.id, payment.order_id, amount),
        db.prepare(`INSERT INTO refund_mutation_guards (settlement_ok)
          VALUES (CASE WHEN changes() = 1 THEN 1 ELSE 0 END)`),
        db.prepare(`UPDATE orders
          SET payment_status = ?,
              status = CASE WHEN ? = 1 AND LOWER(COALESCE(status, '')) NOT IN ('completed', 'delivered', 'served', 'cancelled', 'failed', 'expired') THEN 'cancelled' ELSE status END,
              updated_at = ?
          WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
            AND LOWER(COALESCE(payment_status, '')) IN ('paid', 'completed', 'partially_refunded')`)
          .bind(fullRefund ? 'refunded' : 'partially_refunded', fullRefund ? 1 : 0, now, payment.order_id, effectivePaymentTenant),
        db.prepare(`INSERT INTO refund_mutation_guards (settlement_ok)
          VALUES (CASE WHEN changes() = 1 THEN 1 ELSE 0 END)`),
        db.prepare('DELETE FROM refund_mutation_guards'),
      ];
      try {
        await db.batch(batch);
      } catch (failure) {
        const message = String(failure);
        if (/UNIQUE constraint failed: payment_refund_transfers\./i.test(message)) {
          return c.json({ success: false, error: 'Transfer reference already recorded' }, 409);
        }
        if (/refund_settlement_conflict/.test(message)) {
          return c.json({ ...ERRORS.PAYMENT_ALREADY_REFUNDED,
            error: 'Refund state changed concurrently; retry with the same transfer reference' }, 409);
        }
        throw failure;
      }

      if (isCashOrCodPayment) {
        try {
          await adjustShiftCustodyForCashRefund(db, {
            paymentId: payment.id,
            orderId: payment.order_id,
            tenant: effectivePaymentTenant,
            amount,
            fullRefund,
            payoutKey: effectiveTransferRef,
            actorId: user?.id || null,
            reason: refundReason,
            now,
          });
        } catch (custodyErr) {
          log.error('Shift custody adjustment failed on cash refund:', {
            message: (custodyErr as Error).message,
            paymentId: payment.id,
            orderId: payment.order_id,
          });
        }
      }

      const preRefundOrderStatus =
        typeof payment.order_status === 'string' ? payment.order_status.trim().toLowerCase() : '';
      const wasAlreadyVoided = ['cancelled', 'canceled', 'failed', 'expired'].includes(preRefundOrderStatus);
      const shouldDecrementSessionOrder =
        fullRefund && !wasAlreadyVoided && !['completed', 'delivered'].includes(preRefundOrderStatus);

      if (amount > 0) {
        const metricTags = JSON.stringify({
          provider: normPaymentMethod || 'unknown',
          refund: true,
          order_id: payment.order_id,
          tenant_id: effectivePaymentTenant,
        });
        await db
          .prepare('INSERT INTO _metrics (name, value, tags, created_at, tenant_id) VALUES (?, ?, ?, ?, ?)')
          .bind('revenue', -amount, metricTags, now, effectivePaymentTenant)
          .run()
          .catch(() =>
            db
              .prepare('INSERT INTO _metrics (name, value, tags, created_at) VALUES (?, ?, ?, ?)')
              .bind('revenue', -amount, metricTags, now)
              .run()
              .catch(() =>
                db
                  .prepare('INSERT INTO _metrics (name, value, labels, timestamp) VALUES (?, ?, ?, ?)')
                  .bind('revenue', -amount, metricTags, Math.floor(Date.now() / 1000))
                  .run()
                  .catch(() => {}),
              ),
          );
        if (!wasAlreadyVoided) {
          await db
            .prepare(
              `UPDATE table_sessions
               SET total_amount = MAX(0, COALESCE(total_amount, 0) - ?),
                   order_count = CASE WHEN ? = 1 AND COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE order_count END,
                   current_order_id = CASE WHEN ? = 1 AND current_order_id = ? THEN NULL ELSE current_order_id END,
                   updated_at = ?
               WHERE id = (SELECT session_id FROM orders WHERE id = ? AND session_id IS NOT NULL AND session_id != '' LIMIT 1)
                 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`,
            )
            .bind(
              amount,
              shouldDecrementSessionOrder ? 1 : 0,
              shouldDecrementSessionOrder ? 1 : 0,
              payment.order_id,
              now,
              payment.order_id,
              effectivePaymentTenant,
            )
            .run()
            .catch(() =>
              db
                .prepare(
                  `UPDATE table_sessions
                   SET total_amount = MAX(0, COALESCE(total_amount, 0) - ?),
                       order_count = CASE WHEN ? = 1 AND COALESCE(order_count, 0) > 0 THEN order_count - 1 ELSE order_count END,
                       updated_at = ?
                   WHERE id = (SELECT session_id FROM orders WHERE id = ? AND session_id IS NOT NULL AND session_id != '' LIMIT 1)
                     AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`,
                )
                .bind(amount, shouldDecrementSessionOrder ? 1 : 0, now, payment.order_id, effectivePaymentTenant)
                .run()
                .catch(() => {}),
            );
        }
      }

      type PostRefundOrderRow = {
        status?: string | null;
        payment_status?: string | null;
        items?: string | unknown[] | null;
        total?: number | null;
        customer_name?: string | null;
        customer_phone?: string | null;
        table_id?: string | null;
        created_at?: string | null;
      };
      const postRefundOrder = await db
        .prepare('SELECT status, payment_status, items, total, customer_name, customer_phone, table_id, created_at FROM orders WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ? LIMIT 1')
        .bind(payment.order_id, effectivePaymentTenant)
        .first<PostRefundOrderRow>()
        .catch(() =>
          db
            .prepare('SELECT status, payment_status FROM orders WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), \'\'), \'default\') = ? LIMIT 1')
            .bind(payment.order_id, effectivePaymentTenant)
            .first<PostRefundOrderRow>(),
        );
      const effectiveOrderStatus = String(postRefundOrder?.status || 'pending');
      const effectiveOrderPayStatus = String(postRefundOrder?.payment_status || 'paid');
      const effectiveOrderLower = effectiveOrderStatus.trim().toLowerCase();

      if (fullRefund && ['cancelled', 'failed', 'expired', 'completed', 'delivered'].includes(effectiveOrderLower)) {
        const isCompletedOrDelivered = effectiveOrderLower === 'completed' || effectiveOrderLower === 'delivered';
        if (effectiveOrderLower === 'cancelled') {
          await db
            .prepare(
              "UPDATE orders SET cancelled_at = COALESCE(cancelled_at, ?) WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?",
            )
            .bind(now, payment.order_id, effectivePaymentTenant)
            .run()
            .catch(() => {});
        }
        // Idempotent inventory/BOM reversal mirroring order cancellation (skip for already-served completed/delivered orders)
        if (!isCompletedOrDelivered) {
          try {
            const { restoreInventoryForOrder } = await import('@aura/domain-inventory');
            const restoreEnv = { ...(c.env || {}), AURA_DB: db } as unknown as Parameters<typeof restoreInventoryForOrder>[0];
            if (['preparing', 'ready', 'delivering', 'delivered', 'served', 'completed'].includes(preRefundOrderStatus)) {
              await restoreInventoryForOrder(restoreEnv, payment.order_id, effectivePaymentTenant, {
                preCancelStatus: preRefundOrderStatus,
              });
            } else {
              await restoreInventoryForOrder(restoreEnv, payment.order_id, effectivePaymentTenant);
            }
          } catch (invErr) {
            log.error('Inventory restore error on full refund (non-blocking):', {
              message: (invErr as Error).message,
              orderId: payment.order_id,
            });
          }
        }
        await compensateVoidedOrder({
          db,
          env: c.env as unknown as Record<string, unknown>,
          kv: c.env?.AUTH_KV ?? null,
          orderId: payment.order_id,
          tenantId: effectivePaymentTenant,
          now,
          reason: refundReason,
          preCancelStatus: preRefundOrderStatus,
          actorId: user?.id || null,
          skipInventoryRestore: true,
          skipTableRelease: true,
          skipAccrualReversal: true,
          skipIncentiveRestore: isCompletedOrDelivered,
        }).catch(() => {});
        if (!isCompletedOrDelivered && postRefundOrder?.table_id) {
          const { releaseTableIfNoActiveOrders } = await import('../../../../packages/domain/order/policies/table-occupancy-release');
          await releaseTableIfNoActiveOrders(db, String(postRefundOrder.table_id), effectivePaymentTenant).catch(() => {});
        }
      }

      if (c.env?.AUTH_KV) {
        await Promise.all([
          c.env.AUTH_KV.delete('orders:active:all').catch(() => {}),
          c.env.AUTH_KV.delete(`orders:active:${effectivePaymentTenant}`).catch(() => {}),
          publishOrderEvent(c.env.AUTH_KV, payment.order_id, effectiveOrderStatus, {
            tenantId: effectivePaymentTenant,
            paymentStatus: effectiveOrderPayStatus,
          }).catch(() => {}),
        ]);
      }

      if (c.env?.ORDER_BROADCASTER) {
        try {
          const payload = {
            orderId: payment.order_id,
            status: effectiveOrderStatus,
            payment_status: effectiveOrderPayStatus,
            refund_status: refundStatus,
            items: parseBroadcastItems(postRefundOrder?.items),
            total: normalizeBroadcastTotal(postRefundOrder?.total ?? payment.amount ?? 0),
            customer_name: String(postRefundOrder?.customer_name ?? ''),
            customer_phone: String(postRefundOrder?.customer_phone ?? ''),
            table_id: postRefundOrder?.table_id ? String(postRefundOrder.table_id) : null,
            ...(effectivePaymentTenant !== 'default' ? { tenant_id: effectivePaymentTenant } : {}),
            createdAt: parseBroadcastTimestamp(postRefundOrder?.created_at),
            updatedAt: Date.now(),
          };
          await fanOutOrderBroadcast(c.env.ORDER_BROADCASTER, payment.order_id, effectivePaymentTenant, payload);
        } catch { /* Non-blocking broadcaster notification */ }
      }

      try {
        await db.prepare(`INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, details, metadata, tenant_id, created_at)
          VALUES (?, ?, ?, 'manual_refund_settled', 'payment', ?, ?, ?, ?, ?)`)
          .bind(user?.id || 'system', user?.name || user?.email || 'manager', user?.id || null, payment.id,
            JSON.stringify({ manual_transfer_ref: effectiveTransferRef, amount, order_id: payment.order_id, reason: refundReason }),
            JSON.stringify({ manual_transfer_ref: effectiveTransferRef, amount }), effectivePaymentTenant, now).run();
      } catch { /* Audit detail is supplemental; financial settlement is committed. */ }

      const loyaltyReversal = await processRefundLoyalty(db, c.env, { tenantId: effectivePaymentTenant,
        reference: effectiveTransferRef, paymentId: payment.id, orderId: payment.order_id,
        customerId: payment.customer_id, amount, reason: refundReason });
      if (loyaltyReversal.status === 'failed') {
        try {
          await db.prepare(`INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, details, metadata, tenant_id, created_at)
            VALUES (?, ?, ?, 'loyalty_reversal_failed', 'payment', ?, ?, ?, ?, ?)`)
            .bind(user?.id || 'system', user?.name || user?.email || 'manager', user?.id || null, payment.id,
              JSON.stringify({ order_id: payment.order_id, customer_id: loyaltyReversal.customerId ?? null,
                refund_amount: amount, manual_transfer_ref: effectiveTransferRef, reason: loyaltyReversal.reason, candidates: loyaltyReversal.candidates, retryable: true }),
              JSON.stringify({ order_id: payment.order_id, customer_id: loyaltyReversal.customerId ?? null, retryable: true }),
              effectivePaymentTenant, now).run();
        } catch { /* Durable pending work remains the retry source. */ }
      }

      const { candidates: _auditCandidates, ...publicLoyaltyReversal } = loyaltyReversal;
      return c.json({ success: true, data: { paymentId: payment.id, orderId: payment.order_id,
        amount, refund_status: refundStatus, manual_transfer_ref: effectiveTransferRef,
        loyalty_reversal: publicLoyaltyReversal } }, 200);
    }

    // The published PayOS payment-link API documents create/get/cancel, not refunds.
    // Never invent a provider transfer or mark paid funds refunded without evidence.
    return c.json({ success: false, code: 'REFUND_PROVIDER_UNAVAILABLE',
      error: 'Automatic PayOS refund is unavailable; reconcile with the payment provider',
      retryable: false, reconciliationRequired: true }, 422);
  } catch (err) {
    log.error('Refund error', { message: (err as Error).message });
    return c.json({ success: false, error: 'Refund result unknown; reconciliation required', retryable: false }, 500);
  }
}

export function registerRefundMutationHandlers(router: Hono<{ Bindings: Env }>): void {
  router.post('/refund', requireAuth(FINANCIAL_ROLES), audit('refund_create'), (c) => handleRefund(c));
}
