import { describe, it, expect, beforeEach } from 'vitest';
import { useCartStore } from '@/hooks/stores/use-cart-store';
import type { CustomerOrderItem } from '@/hooks/stores/order-store-types';

describe('Reorder cart integration (targeted)', () => {
  beforeEach(() => {
    localStorage.clear();
    useCartStore.setState({ items: [] });
  });

  it('preserves modifiers with price adjustments from normalized order items', () => {
    const orderItems: CustomerOrderItem[] = [
      {
        name: 'Cà phê sữa đá',
        quantity: 2,
        unitPriceCents: 35000,
        subtotalCents: 70000,
        modifiers: [{ name: 'Thêm sữa', priceAdjustment: 5000 }],
        notes: 'Ít đá',
        status: 'delivered',
      },
    ];

    const { clearCart, addItem } = useCartStore.getState();
    clearCart();

    orderItems.forEach((item) => {
      const modifierNames = (item.modifiers ?? []).map((m) => String(m.name));
      const priceCents = item.unitPriceCents;
      addItem({
        id: `prod-coffee${modifierNames.join('-')}`,
        productId: 'prod-coffee',
        name: item.name,
        price: priceCents,
        modifiers: modifierNames,
        notes: item.notes ?? undefined,
      });
    });

    const cartItems = useCartStore.getState().items;
    expect(cartItems.length).toBe(1);
    expect(cartItems[0]?.name).toBe('Cà phê sữa đá');
    expect(cartItems[0]?.quantity).toBe(1);
    expect(cartItems[0]?.price).toBe(35000);
    expect(cartItems[0]?.modifiers).toEqual(['Thêm sữa']);
    expect(cartItems[0]?.notes).toBe('Ít đá');
    expect(cartItems[0]?.productId).toBe('prod-coffee');
  });

  it('preserves multiple modifiers on reordered item', () => {
    const orderItems: CustomerOrderItem[] = [
      {
        name: 'Cà phê muối',
        quantity: 1,
        unitPriceCents: 35000,
        subtotalCents: 35000,
        modifiers: [
          { name: 'Ít đường', priceAdjustment: 0 },
          { name: 'Thêm đá', priceAdjustment: 2000 },
        ],
        notes: null,
        status: 'delivered',
      },
    ];

    const { clearCart, addItem } = useCartStore.getState();
    clearCart();

    orderItems.forEach((item) => {
      const modifierNames = (item.modifiers ?? []).map((m) => String(m.name));
      addItem({
        id: `prod-milk-coffee${modifierNames.join('-')}`,
        productId: 'prod-milk-coffee',
        name: item.name,
        price: item.unitPriceCents,
        modifiers: modifierNames,
        notes: item.notes ?? undefined,
      });
    });

    const cartItems = useCartStore.getState().items;
    expect(cartItems.length).toBe(1);
    expect(cartItems[0]?.modifiers).toEqual(['Ít đường', 'Thêm đá']);
    expect(cartItems[0]?.notes).toBeUndefined();
  });

  it('keeps distinct variants with shared canonical key as separate cart items', () => {
    // Same base product, different modifiers → different cart IDs, no double counting.
    const orderItems: CustomerOrderItem[] = [
      {
        name: 'Cà phê sữa đá',
        quantity: 1,
        unitPriceCents: 35000,
        subtotalCents: 35000,
        modifiers: [{ name: 'Thêm sữa', priceAdjustment: 5000 }],
        notes: null,
        status: 'delivered',
        menuItemId: 'prod-coffee',
      },
      {
        name: 'Cà phê sữa đá',
        quantity: 1,
        unitPriceCents: 35000,
        subtotalCents: 35000,
        modifiers: [{ name: 'Ít đường', priceAdjustment: 0 }],
        notes: 'Không đá',
        status: 'delivered',
        menuItemId: 'prod-coffee',
      },
    ];

    const { clearCart, addItem } = useCartStore.getState();
    clearCart();

    orderItems.forEach((item) => {
      const modifierNames = (item.modifiers ?? []).map((m) => String(m.name));
      const resolvedProductId = String(item.menuItemId ?? item.productId ?? item.name);
      addItem({
        id: `${resolvedProductId}${modifierNames.join('-')}`,
        productId: resolvedProductId,
        name: item.name,
        price: item.unitPriceCents,
        modifiers: modifierNames,
        notes: item.notes ?? undefined,
      });
    });

    const cartItems = useCartStore.getState().items;
    expect(cartItems.length).toBe(2);
    expect(cartItems.map((i) => i.id)).toEqual([
      'prod-coffeeThêm sữa',
      'prod-coffeeÍt đường',
    ]);
    expect(cartItems.map((i) => i.productId)).toEqual(['prod-coffee', 'prod-coffee']);
    expect(cartItems.map((i) => i.notes)).toEqual([undefined, 'Không đá']);
  });

  it('uses menuItemId when present for catalog matching', () => {
    const orderItems: CustomerOrderItem[] = [
      {
        name: 'Bánh mì',
        quantity: 1,
        unitPriceCents: 25000,
        subtotalCents: 25000,
        modifiers: [],
        notes: null,
        status: 'delivered',
        menuItemId: 'prod-banh-mi',
      },
    ];

    const { clearCart, addItem } = useCartStore.getState();
    clearCart();

    orderItems.forEach((item) => {
      const modifierNames = (item.modifiers ?? []).map((m) => String(m.name));
      addItem({
        id: `${item.menuItemId}${modifierNames.join('-')}`,
        productId: item.menuItemId ?? undefined,
        name: item.name,
        price: item.unitPriceCents,
        modifiers: modifierNames,
        notes: item.notes ?? undefined,
      });
    });

    const cartItems = useCartStore.getState().items;
    expect(cartItems.length).toBe(1);
    expect(cartItems[0]?.id).toBe('prod-banh-mi');
    expect(cartItems[0]?.productId).toBe('prod-banh-mi');
  });

  it('calculates subtotal correctly for reordered items', () => {
    const orderItems: CustomerOrderItem[] = [
      {
        name: 'Cà phê sữa đá',
        quantity: 2,
        unitPriceCents: 35000,
        subtotalCents: 70000,
        modifiers: [],
        notes: null,
        status: 'delivered',
      },
      {
        name: 'Bánh mì',
        quantity: 1,
        unitPriceCents: 25000,
        subtotalCents: 25000,
        modifiers: [],
        notes: null,
        status: 'delivered',
      },
    ];

    const { clearCart, addItem } = useCartStore.getState();
    clearCart();

    orderItems.forEach((item) => {
      const key = `prod-${item.name.replace(/\s+/g, '-').toLowerCase()}`;
      addItem({
        id: key,
        productId: item.menuItemId ?? undefined,
        name: item.name,
        price: item.unitPriceCents,
      });
      if (item.quantity > 1) {
        useCartStore.getState().updateQuantity(key, item.quantity);
      }
    });

    expect(useCartStore.getState().totalItems()).toBe(3);
    expect(useCartStore.getState().subtotal()).toBe(35000 * 2 + 25000);
  });
});
