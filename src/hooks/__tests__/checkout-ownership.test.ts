import { describe, it, expect, beforeEach } from 'vitest';
import { useCartStore } from '@/hooks/stores/use-cart-store';
import { readCheckoutIntent, acknowledgeCheckoutOrder, clearCheckoutIntent } from '@/pages/checkout-intent';

describe('Checkout Ownership - Guest Wallet Flow', () => {
  beforeEach(() => {
    // Clear all storage
    localStorage.clear();
    sessionStorage.clear();
    // Reset store
    useCartStore.setState({ items: [], tableId: null, appliedPromo: null });
    clearCheckoutIntent();
  });

  describe('readCheckoutIntent', () => {
    it('returns null when no checkout intent exists', () => {
      expect(readCheckoutIntent()).toBeNull();
    });

    it('returns the checkout intent when one exists', async () => {
      const { getCheckoutIntent } = await import('@/pages/checkout-intent');
      const intent = await getCheckoutIntent(
        { items: [{ product_id: 'coffee', quantity: 1 }], payment_method: 'payos' },
        'guest:default'
      );
      expect(readCheckoutIntent()).toMatchObject({
        key: intent.key,
        fingerprint: intent.fingerprint,
      });
    });
  });

  describe('Checkout intent lifecycle vs cart cleanup', () => {
    it('does NOT clear cart when payment confirmed but no checkout intent exists (guest->same-tenant account)', async () => {
      // Guest user places order without intent (e.g., direct guest checkout)
      const cartItems = [
        { id: 'coffee', productId: 'coffee', name: 'Cà Phê', price: 35000, quantity: 2 }
      ];
      useCartStore.setState({ items: cartItems });

      // No checkout intent was created
      expect(readCheckoutIntent()).toBeNull();

      // When order succeeds, cart should NOT be cleared (order belongs to different session)
      // This is the guest wallet -> account transition case
      const matchedOrder = {
        id: 'ORD_001',
        orderNumber: 'ORD_001',
        status: 'confirmed',
        paymentStatus: 'paid',
        paymentMethod: 'cod',
        totalAmount: 70000,
        subtotal: 70000,
        discountAmount: 0,
        taxAmount: 0,
        channel: 'takeaway' as const,
        items: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Simulate the condition: intent is null, so shouldClearCart = false
      const intent = readCheckoutIntent();
      const cartState = useCartStore.getState();
      const cartTotal = cartState.items.reduce((sum, i) => sum + (i.price * i.quantity), 0);
      const cartMatchesOrder = cartState.items.length > 0 && cartTotal === (matchedOrder.totalAmount ?? matchedOrder.subtotal ?? 0);
      const intentMatchesOrder = intent?.order?.id === matchedOrder.id;
      const shouldClearCart = intentMatchesOrder && cartMatchesOrder;

      expect(shouldClearCart).toBe(false); // Intent doesn't match, so cart NOT cleared
    });

    it('clears cart when checkout intent matches order AND cart unchanged', async () => {
      // Guest creates checkout intent
      const { getCheckoutIntent, rememberCheckoutOrder } = await import('@/pages/checkout-intent');
      const payload = { items: [{ product_id: 'coffee', quantity: 2 }], payment_method: 'payos' };
      const intent = await getCheckoutIntent(payload, 'guest:default');

      // Add exact items to cart
      const cartItems = [
        { id: 'coffee', productId: 'coffee', name: 'Cà Phê', price: 35000, quantity: 2 }
      ];
      useCartStore.setState({ items: cartItems });

      // Order is successfully created
      const orderTotal = 70000;
      rememberCheckoutOrder(intent, { id: 'ORD_001', total: orderTotal });

      // Simulate order success page receiving order data
      const matchedOrder = {
        id: 'ORD_001',
        orderNumber: 'ORD_001',
        status: 'confirmed',
        paymentStatus: 'paid',
        paymentMethod: 'payos',
        totalAmount: orderTotal,
        subtotal: orderTotal,
        discountAmount: 0,
        taxAmount: 0,
        channel: 'takeaway' as const,
        items: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Check condition: intent matches, cart total matches
      const storedIntent = readCheckoutIntent();
      const cartItemsState = useCartStore.getState().items;
      const cartTotal = cartItemsState.reduce((sum, i) => sum + (i.price * i.quantity), 0);
      const cartMatchesOrder = cartItemsState.length > 0 && cartTotal === (matchedOrder.totalAmount ?? matchedOrder.subtotal ?? 0);
      const intentMatchesOrder = storedIntent?.order?.id === matchedOrder.id;

      expect(intentMatchesOrder).toBe(true);
      expect(cartMatchesOrder).toBe(true);

      // Acknowledge order - clears the checkout intent only
      acknowledgeCheckoutOrder(matchedOrder.id);
      expect(readCheckoutIntent()).toBeNull();

      // Simulate order-success.tsx cleanup effect: cart should be cleared when both conditions met
      const shouldClearCart = intentMatchesOrder && cartMatchesOrder;
      if (shouldClearCart) {
        useCartStore.getState().clearCart();
      }
      expect(useCartStore.getState().items).toEqual([]);
    });

    it('does NOT clear cart when checkout intent matches order BUT cart was modified', async () => {
      const { getCheckoutIntent, rememberCheckoutOrder } = await import('@/pages/checkout-intent');
      const payload = { items: [{ product_id: 'coffee', quantity: 2 }], payment_method: 'payos' };
      const intent = await getCheckoutIntent(payload, 'guest:default');
      rememberCheckoutOrder(intent, { id: 'ORD_001', total: 70000 });

      // Cart user added different items after creating order
      const cartItems = [
        { id: 'cake', productId: 'cake', name: 'Bánh', price: 50000, quantity: 1 }
      ];
      useCartStore.setState({ items: cartItems });

      const matchedOrder = {
        id: 'ORD_001',
        orderNumber: 'ORD_001',
        status: 'confirmed',
        paymentStatus: 'paid',
        paymentMethod: 'payos',
        totalAmount: 70000,
        subtotal: 70000,
        discountAmount: 0,
        taxAmount: 0,
        channel: 'takeaway' as const,
        items: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Cart total (50000) != order total (70000), so shouldn't clear
      const storedIntent = readCheckoutIntent();
      const cartState = useCartStore.getState();
      const cartTotal = cartState.items.reduce((sum, i) => sum + (i.price * i.quantity), 0);
      const cartMatchesOrder = cartState.items.length > 0 && cartTotal === (matchedOrder.totalAmount ?? matchedOrder.subtotal ?? 0);
      const intentMatchesOrder = storedIntent?.order?.id === matchedOrder.id;

      expect(intentMatchesOrder).toBe(true);
      expect(cartTotal).toBe(50000);
      expect(cartMatchesOrder).toBe(false);

      // Acknowledge - should NOT clear cart
      acknowledgeCheckoutOrder(matchedOrder.id);
      // Cart should still have items
      expect(useCartStore.getState().items.length).toBe(1);
      expect(useCartStore.getState().items[0]?.id).toBe('cake');
    });

    it('does NOT clear cart when intent exists for DIFFERENT order (retry scenario)', async () => {
      const { getCheckoutIntent } = await import('@/pages/checkout-intent');
      const payload = { items: [{ product_id: 'coffee', quantity: 2 }], payment_method: 'payos' };

      // User has an existing intent for a different order
      await getCheckoutIntent(payload, 'user-123:tenant-a');

      // Add items to cart
      const cartItems = [
        { id: 'coffee', productId: 'coffee', name: 'Cà Phê', price: 35000, quantity: 2 }
      ];
      useCartStore.setState({ items: cartItems });

      const matchedOrder = {
        id: 'ORD_999', // Different order than intent
        orderNumber: 'ORD_999',
        status: 'confirmed',
        paymentStatus: 'paid',
        paymentMethod: 'payos',
        totalAmount: 70000,
        subtotal: 70000,
        discountAmount: 0,
        taxAmount: 0,
        channel: 'takeaway' as const,
        items: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const storedIntent = readCheckoutIntent();
      const cartMatchesOrder = useCartStore.getState().items.reduce((sum, i) => sum + (i.price * i.quantity), 0) === matchedOrder.totalAmount;
      const intentMatchesOrder = storedIntent?.order?.id === matchedOrder.id;

      expect(intentMatchesOrder).toBe(false); // Intent for different order
      expect(cartMatchesOrder).toBe(true);

      // Acknowledge order - should NOT clear cart (intent doesn't match)
      acknowledgeCheckoutOrder(matchedOrder.id);
      expect(useCartStore.getState().items.length).toBe(1);
    });
  });
});

describe('Checkout Ownership - Intent Isolation Across Tenants', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useCartStore.setState({ items: [], tableId: null, appliedPromo: null });
    clearCheckoutIntent();
  });

  it('checkout intent rotates when tenant changes', async () => {
    const { getCheckoutIntent } = await import('@/pages/checkout-intent');

    const payload = { items: [{ product_id: 'coffee', quantity: 1 }], payment_method: 'payos' };
    const intentA = await getCheckoutIntent(payload, 'user-123:tenant-a');
    const intentB = await getCheckoutIntent(payload, 'user-456:tenant-b');

    // Different tenant = different intent
    expect(intentA.key).not.toBe(intentB.key);
    expect(intentA.fingerprint).not.toBe(intentB.fingerprint);
  });

  it('checkout intent rotates when user changes within same tenant', async () => {
    const { getCheckoutIntent } = await import('@/pages/checkout-intent');

    const payload = { items: [{ product_id: 'coffee', quantity: 1 }], payment_method: 'payos' };
    const intent1 = await getCheckoutIntent(payload, 'user-111:tenant-a');
    const intent2 = await getCheckoutIntent(payload, 'user-222:tenant-a');

    // Different user = different intent (even same tenant)
    expect(intent1.key).not.toBe(intent2.key);
  });
});

describe('Checkout Ownership - Guest Token Isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearCheckoutIntent();
  });

  it('guest order token is isolated to tenant', async () => {
    const { rememberGuestOrderToken, getGuestOrderToken } = await import('@/lib/guest-order-token');

    // Token stored for tenant-a
    rememberGuestOrderToken('ORD_001', 'token-tenant-a');

    // Switch to tenant-b context
    const { saveClientSession } = await import('@/lib/client-session');
    saveClientSession('token-b', { id: 'user-123', name: 'Test', role: 'customer' as const, tenantId: 'tenant-b' });

    // Token should NOT be accessible from tenant-b
    expect(getGuestOrderToken('ORD_001')).toBeNull();
  });

  it('guest order token is isolated to user even within same tenant', async () => {
    const { rememberGuestOrderToken, getGuestOrderToken } = await import('@/lib/guest-order-token');

    // Token stored for user-1 in tenant-a
    rememberGuestOrderToken('ORD_001', 'token-user1');

    // Same tenant, different user
    const { saveClientSession } = await import('@/lib/client-session');
    saveClientSession('token-b', { id: 'user-456', name: 'Test', role: 'customer' as const, tenantId: 'tenant-a' });

    // Token should NOT be accessible from different user
    expect(getGuestOrderToken('ORD_001')).toBeNull();
  });

  it('authenticated user can access their own guest tokens when same tenant/context', async () => {
    const { rememberGuestOrderToken, getGuestOrderToken } = await import('@/lib/guest-order-token');
    const { saveClientSession } = await import('@/lib/client-session');

    // User already logged into tenant-a context
    saveClientSession('auth-token', { id: 'user-123', name: 'Test', role: 'customer' as const, tenantId: 'tenant-a' });

    // Token created during checkout while logged into tenant-a
    rememberGuestOrderToken('ORD_001', 'guest-token-123');

    // Token should be accessible in same tenant context
    expect(getGuestOrderToken('ORD_001')).toBe('guest-token-123');
  });

  it('guest token created without session context is inaccessible after login to specific tenant', async () => {
    const { rememberGuestOrderToken, getGuestOrderToken } = await import('@/lib/guest-order-token');
    const { saveClientSession } = await import('@/lib/client-session');

    // Token created as pure guest (no session → tenantId='default')
    rememberGuestOrderToken('ORD_002', 'guest-token-456');

    // Now user logs into specific tenant
    saveClientSession('auth-token', { id: 'user-789', name: 'Test', role: 'customer' as const, tenantId: 'tenant-a' });

    // Token should NOT transfer across tenant boundaries
    expect(getGuestOrderToken('ORD_002')).toBeNull();
  });
});