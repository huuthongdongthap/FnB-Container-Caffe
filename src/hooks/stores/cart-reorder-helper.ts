import type { CustomerOrderItem } from './order-store-types';
import { useCartStore, type CartItem } from './use-cart-store';

/** Replace the cart only if every purchased line can still be identified. */
export function reorderItems(items: readonly CustomerOrderItem[], mode: 'replace' | 'restore-if-empty' = 'replace'): boolean {
  const lines: CartItem[] = [];
  for (const item of items) {
    if (!item) return false;
    const legacy = item as CustomerOrderItem & { product_id?: string; productId?: string; menu_item_id?: string; price?: number };
    const productId = item.menuItemId ?? legacy.product_id ?? legacy.productId ?? legacy.menu_item_id;
    const price = item.unitPriceCents ?? legacy.price ?? item.subtotalCents / item.quantity;
    if (typeof productId !== 'string' || !productId.trim() || !Number.isSafeInteger(item.quantity) || item.quantity < 1
      || !Number.isSafeInteger(price) || price < 0 || (item.modifiers != null && !Array.isArray(item.modifiers))) return false;
    const modifiers = (item.modifiers ?? []).map(m => typeof m === 'string' ? m : m?.name);
    if (modifiers.some(name => typeof name !== 'string' || !name.trim())) return false;
    const notes = item.notes ?? undefined;
    lines.push({ id: JSON.stringify([productId, modifiers, notes, price]), productId,
      name: item.name, price, quantity: item.quantity, modifiers, notes });
  }
  if (!lines.length) return false;
  const cart = useCartStore.getState();
  if (mode === 'restore-if-empty') {
    if (cart.items.length) return false;
    // Legacy single-line retries use the catalog ID as the quantity-control key.
    const only = lines.length === 1 ? lines[0] : undefined;
    if (only?.productId && !only.notes && !only.modifiers?.length) only.id = only.productId;
  } else cart.clearCart();
  for (const line of lines) cart.addItem(line, line.quantity);
  return true;
}
