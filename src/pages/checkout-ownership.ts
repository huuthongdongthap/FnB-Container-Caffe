import { API_BASE } from '@/lib/api-client';
import { readSessionSnapshot } from '@/lib/client-session';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { useCartStore, type CartItem } from '@/hooks/stores/use-cart-store';

const draftKeys = ['aura_checkout_form', 'aura_selected_promo_code', 'aura_active_booking'] as const;

export function checkoutIdentity(): string {
  const user = useAuthStore.getState().user;
  const scope = readSessionSnapshot();
  return JSON.stringify([API_BASE, user?.tenantId ?? scope.tenantId, user?.id ?? scope.userId ?? 'guest']);
}

function lines(items: readonly CartItem[]) {
  return items.map(i => [i.id, i.productId || i.id, i.price, i.quantity, i.modifiers ?? [], i.notes ?? '']);
}

/** Read synchronously: another tab may have updated storage before this store receives its event. */
export function checkoutSnapshot(submittedItems?: readonly CartItem[]): string | null {
  try {
    const { items, tableId, appliedPromo } = useCartStore.getState();
    if (items.length === 0) return null;
    const current = JSON.stringify(lines(items));
    if (submittedItems && current !== JSON.stringify(lines(submittedItems))) return null;
    const persisted = JSON.parse(localStorage.getItem('aura_cart_v3') ?? 'null');
    if (!Array.isArray(persisted) || JSON.stringify(lines(persisted)) !== current) return null;
    return JSON.stringify([checkoutIdentity(), current, tableId, appliedPromo, ...draftKeys.map(k => localStorage.getItem(k))]);
  } catch { return null; }
}

export async function checkoutDigest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function clearOwnedCheckout(): void {
  try { for (const key of draftKeys) localStorage.removeItem(key); }
  catch { return; } // Do not fail an already-confirmed order if storage becomes unavailable.
  useCartStore.getState().clearCart();
}
