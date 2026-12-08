import { apiFetch } from '@/lib/api-client';
import { getGuestOrderToken } from '@/lib/guest-order-token';
import type { CreateOrderPayload, OrderState } from '@/hooks/stores/order-store-types';
import { checkoutDigest, checkoutSnapshot, clearOwnedCheckout } from './checkout-ownership';

/** One checkout intent survives network errors and short page reloads. */
export const CHECKOUT_INTENT_KEY = 'aura_checkout_intent_v1';
export interface CheckoutIntent {
  key: string;
  fingerprint: string;
  draftDigest?: string;
  order?: { id: string; total: number };
}
let memoryIntent: CheckoutIntent | null = null;
let memoryOnly = false;

function readIntent(): CheckoutIntent | null {
  if (memoryOnly) return memoryIntent;
  try {
    const raw = sessionStorage.getItem(CHECKOUT_INTENT_KEY);
    if (!raw) return null; // A scope change can remove the persisted intent outside this module.
    const value = JSON.parse(raw) as CheckoutIntent;
    return typeof value.key === 'string' && typeof value.fingerprint === 'string'
      && (!value.order || (typeof value.order.id === 'string' && Number.isFinite(value.order.total))) ? value : null;
  } catch { return memoryIntent; }
}

function writeIntent(intent: CheckoutIntent): void {
  memoryIntent = intent;
  try { sessionStorage.setItem(CHECKOUT_INTENT_KEY, JSON.stringify(intent)); memoryOnly = false; }
  catch { memoryOnly = true; } // Quota errors must not rotate the idempotency key on retry.
}

export async function getCheckoutIntent(payload: unknown, identity: string, snapshot?: string | null): Promise<CheckoutIntent> {
  // The retry key depends on the request, not on incidental UI draft changes.
  const [fingerprint, draftDigest] = await Promise.all([
    checkoutDigest(JSON.stringify([identity, payload])), snapshot ? checkoutDigest(snapshot) : undefined,
  ]);
  const previous = readIntent();
  if (previous?.fingerprint === fingerprint) return previous;
  const intent = { key: crypto.randomUUID(), fingerprint, draftDigest };
  writeIntent(intent);
  return intent;
}

export function rememberCheckoutOrder(intent: CheckoutIntent, order: NonNullable<CheckoutIntent['order']>): void {
  if (readIntent()?.key === intent.key) writeIntent({ ...intent, order });
}

export function clearCheckoutIntent(key?: string): void {
  if (key && readIntent()?.key !== key) return;
  memoryIntent = null;
  try { sessionStorage.removeItem(CHECKOUT_INTENT_KEY); } catch { /* Restricted storage. */ }
}

export function acknowledgeCheckoutOrder(orderId: string): void {
  const intent = readIntent();
  if (intent?.order?.id === orderId) clearCheckoutIntent(intent.key);
}

export function readCheckoutIntent(): CheckoutIntent | null {
  return readIntent();
}

/** Acknowledge this order once; only its unchanged browser draft belongs to it. */
export async function completeCheckout(orderId: string): Promise<void> {
  const intent = readIntent();
  if (intent?.order?.id !== orderId) return;
  const snapshot = checkoutSnapshot();
  const owned = snapshot && intent.draftDigest && (await checkoutDigest(snapshot)) === intent.draftDigest;
  // Hashing yields to the event loop. Recheck both the intent and the live values before deleting anything.
  if (readIntent()?.key !== intent.key) return;
  clearCheckoutIntent(intent.key);
  if (owned && checkoutSnapshot() === snapshot) clearOwnedCheckout();
}

export async function resolveCheckoutOrder(options: {
  payload: CreateOrderPayload;
  snapshot: string | null;
  identity: () => string;
  createOrder: OrderState['createOrder'];
  creationError: () => string;
}) {
  const identity = options.identity();
  const requireSameIdentity = () => {
    if (options.identity() !== identity) throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng thử lại.');
  };
  const intent = await getCheckoutIntent(options.payload, identity, options.snapshot);
  let alreadyPaid = false;
  requireSameIdentity();
  if (intent.order) {
    const orderToken = getGuestOrderToken(intent.order.id);
    const tracked = await apiFetch<any>(`/api/orders/${encodeURIComponent(intent.order.id)}/track`, {
      silent: true,
      ...(orderToken ? { headers: { 'X-Order-Token': orderToken } } : {}),
    }).catch(() => null);
    const previous = tracked?.data ?? tracked;
    requireSameIdentity();
    // A settled order after a lost return remains this same checkout. Show its
    // confirmation; only acknowledgement or an explicit new intent may rotate it.
    alreadyPaid = ['paid', 'completed', 'refunded', 'partially_refunded'].includes(previous?.paymentStatus ?? previous?.payment_status);
  }
  let resolved = intent.order;
  if (!resolved) {
    requireSameIdentity();
    const order = await options.createOrder(options.payload, intent.key);
    if (!order) throw new Error(options.creationError());
    const rawOrder = (order as any)?.order ?? (order as any)?.data ?? order;
    resolved = { id: rawOrder.id, total: Number(rawOrder.totalAmount ?? rawOrder.total ?? options.payload.total) };
    if (!resolved.id || !Number.isFinite(resolved.total)) throw new Error(options.creationError());
    rememberCheckoutOrder(intent, resolved);
  }
  requireSameIdentity();
  return { intent, order: resolved, identity, alreadyPaid };
}
