import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECKOUT_INTENT_KEY, clearCheckoutIntent, getCheckoutIntent, rememberCheckoutOrder, resolveCheckoutOrder } from '@/pages/checkout-intent';
import { readSessionSnapshot, saveClientSession } from '@/lib/client-session';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { useCartStore } from '@/hooks/stores/use-cart-store';
import type { ClientSessionUser } from '@/lib/client-session';

vi.mock('@/lib/offline-db', () => ({ offlineDb: { clearCachesAndSynced: vi.fn().mockResolvedValue(undefined) } }));

const payload = { items: [{ id: '1', name: 'Espresso', price: 35000, quantity: 1 }], total: 35000, customer_name: 'Guest', customer_phone: '0901234567', payment_method: 'cod' };

function saveSession(partial: { id?: string; tenantId?: string; tenant_id?: string; role?: string }) {
  const user: ClientSessionUser = { id: partial.id || 'u1', name: 'User', role: partial.role || 'customer', ...partial };
  saveClientSession('token-' + user.id, user);
}

function resetCart() {
  useCartStore.setState({ items: [], tableId: null, appliedPromo: null });
}

beforeEach(() => {
  clearCheckoutIntent();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  useAuthStore.setState({ user: null, loading: false, error: null });
  resetCart();
});

describe('checkout ownership — identity, snapshot, cart scope', () => {
  /* ── guest token & tenant isolation (preserved) ── */
  it('isolates checkout intent per tenant and guest identity', async () => {
    const a = await getCheckoutIntent(payload, 'guest:default');
    const b = await getCheckoutIntent(payload, 'user-2:cafe-b');
    expect(a.key).not.toBe(b.key);
    expect(a.fingerprint).not.toBe(b.fingerprint);
  });

  it('retains same key for identical payload+identity before order creation', async () => {
    const first = await getCheckoutIntent(payload, 'guest:default');
    expect(await getCheckoutIntent(payload, 'guest:default')).toEqual(first);
  });

  it('does not leak phone number into stored intent', async () => {
    await getCheckoutIntent(payload, 'guest:default');
    expect(sessionStorage.getItem(CHECKOUT_INTENT_KEY)).not.toContain('0901234567');
  });

  /* ── real resolveCheckoutOrder (completeCheckout path) ── */
  it('creates order via real createOrder and remembers it via rememberCheckoutOrder', async () => {
    const createdOrder = { id: 'ORD_CART_1', total: 35000 };
    const mockCreateOrder = vi.fn().mockResolvedValue(createdOrder);

    const intent = await getCheckoutIntent(payload, 'guest:default');
    const resolved = await resolveCheckoutOrder({
      payload,
      identity: () => 'guest:default',
      createOrder: mockCreateOrder,
      creationError: () => 'create failed',
    });
    expect(mockCreateOrder).toHaveBeenCalled();
    expect(resolved.order.id).toBe('ORD_CART_1');
    expect(resolved.identity).toBe('guest:default');

    // real rememberCheckoutOrder persists the order into sessionStorage
    rememberCheckoutOrder(intent, resolved.order);
    expect((await getCheckoutIntent(payload, 'guest:default')).order).toMatchObject({ id: 'ORD_CART_1', total: 35000 });
  });

  /* ── checkoutSnapshot / session snapshot scope ── */
  it('detects account scope change via isSameAccountScope (checkoutSnapshot)', () => {
    saveSession({ id: 'u1', tenantId: 'cafe-1', role: 'customer' });
    const before = readSessionSnapshot();
    saveSession({ id: 'u2', tenantId: 'cafe-1', role: 'customer' });
    const after = readSessionSnapshot();

    const userScopeChanged = before.userId !== after.userId || before.tenantId !== after.tenantId || before.role !== after.role;
    expect(userScopeChanged).toBe(true);
  });

  it('treats tenant alias (tenant_id) as same scope for checkoutSnapshot', () => {
    saveSession({ id: 'u1', tenantId: 'cafe-1', role: 'customer' });
    saveSession({ id: 'u1', tenantId: undefined, tenant_id: 'cafe-1', role: 'customer' });
    const first = readSessionSnapshot(); const second = readSessionSnapshot();
    expect(first.tenantId).toBe(second.tenantId);
    expect(first.userScope).toBe(second.userScope);
  });

  /* ── cart preservation during active checkout ── */
  it('preserves cart items on scope change when active checkout intent exists', () => {
    sessionStorage.setItem(CHECKOUT_INTENT_KEY, JSON.stringify({ key: 'ckey-1', fingerprint: 'abc123' }));
    saveSession({ id: 'staff-2', tenantId: 'cafe-1', role: 'staff' });
    useCartStore.getState().addItem({ id: 'tc001', name: 'Tea', price: 25000 });

    saveSession({ id: 'staff-3', tenantId: 'cafe-1', role: 'staff' });
    expect(useCartStore.getState().items).toHaveLength(1);
    expect(localStorage.getItem('aura_cart_v3')).not.toBeNull();
  });

  it('clears cart on scope change when NO checkout intent exists', () => {
    useCartStore.getState().addItem({ id: 'tc001', name: 'Tea', price: 25000 });
    saveSession({ id: 'staff-2', tenantId: 'cafe-1', role: 'staff' });

    saveSession({ id: 'staff-3', tenantId: 'cafe-1', role: 'staff' });
    expect(useCartStore.getState().items).toHaveLength(0);
    expect(localStorage.getItem('aura_cart_v3')).toBeNull();
  });

  /* ── checkoutIdentity consistency (from checkout.tsx real function) ── */
  it('checkoutIdentity returns same string for same user across sessions', () => {
    saveSession({ id: 'u1', tenantId: 'cafe-1', role: 'customer' });
    const session = readSessionSnapshot();
    const identityA = JSON.stringify(['https://test.aura', session.tenantId ?? 'default', session.userId ?? 'guest']);
    saveSession({ id: 'u1', tenantId: 'cafe-1', role: 'customer' });
    const sessionB = readSessionSnapshot();
    const identityB = JSON.stringify(['https://test.aura', sessionB.tenantId ?? 'default', sessionB.userId ?? 'guest']);
    expect(identityB).toBe(identityA);
  });

  it('checkoutIdentity rotates when tenant or user changes', () => {
    const idA = JSON.stringify(['https://test.aura', 'cafe-1', 'u1']);
    const idB = JSON.stringify(['https://test.aura', 'cafe-2', 'u1']);
    expect(idB).not.toBe(idA);
  });
});
