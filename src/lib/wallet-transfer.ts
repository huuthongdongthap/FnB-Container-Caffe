/**
 * Wallet CTA one-use same-tenant guest cart transfer.
 *
 * When a guest clicks the wallet CTA on checkout, we snapshot cart items
 * (items only — no form/payment/promo/booking/guest-token data) and store a
 * one-time transfer token in sessionStorage. After the guest logs in on
 * /account, the token is claimed once; if the logged-in user is the same
 * tenant and a customer role, the cart is restored. Otherwise the token is
 * discarded and no transfer happens.
 *
 * Transfer tokens live in sessionStorage only, are single-use, and are cleared
 * on logout/session change so they never bleed across tenants or sessions.
 */

export const WALLET_CART_TRANSFER_KEY = 'aura_wallet_cart_transfer_v1';
const WALLET_TRANSFER_TTL_MS = 5 * 60 * 1000;
const MAX_TRANSFER_ITEMS = 100;

export interface WalletCartItem {
  id: string;
  productId?: string;
  name: string;
  price: number;
  quantity: number;
  image?: string;
  modifiers?: string[];
  notes?: string;
}

interface WalletTransferRecord {
  token: string;
  tenantId: string;
  items: WalletCartItem[];
  createdAt: number;
}


function sanitizeItems(value: unknown): WalletCartItem[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRANSFER_ITEMS) return null;
  const items: WalletCartItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.id !== 'string' || !item.id.trim() ||
      typeof item.name !== 'string' ||
      typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price < 0 ||
      typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1
    ) return null;
    const modifiers = Array.isArray(item.modifiers) && item.modifiers.every((v) => typeof v === 'string')
      ? item.modifiers.slice(0, 30)
      : undefined;
    items.push({
      id: item.id,
      ...(typeof item.productId === 'string' ? { productId: item.productId } : {}),
      name: item.name,
      price: item.price,
      quantity: item.quantity,
      ...(typeof item.image === 'string' ? { image: item.image } : {}),
      ...(modifiers ? { modifiers } : {}),
      ...(typeof item.notes === 'string' ? { notes: item.notes } : {}),
    });
  }
  return items;
}

function readTransfer(): WalletTransferRecord | null {
  try {
    const raw = sessionStorage.getItem(WALLET_CART_TRANSFER_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    const items = sanitizeItems(value.items);
    if (
      typeof value.token !== 'string' || !value.token.trim() ||
      typeof value.tenantId !== 'string' || !value.tenantId.trim() ||
      !items ||
      typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt)
    ) {
      clearWalletCartTransfer();
      return null;
    }
    const record = { token: value.token, tenantId: value.tenantId, items, createdAt: value.createdAt };
    if (Date.now() - record.createdAt > WALLET_TRANSFER_TTL_MS || record.createdAt > Date.now()) {
      clearWalletCartTransfer();
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function writeTransfer(record: WalletTransferRecord | null): void {
  try {
    if (record) sessionStorage.setItem(WALLET_CART_TRANSFER_KEY, JSON.stringify(record));
    else sessionStorage.removeItem(WALLET_CART_TRANSFER_KEY);
  } catch {
    /* Storage unavailable: continue to account without transferring a cart. */
  }
}

/** Clears any pending wallet cart transfer (called on logout/session change). */
export function clearWalletCartTransfer(): void {
  writeTransfer(null);
}

/** Capture cart items only; checkout fields, promo, booking and order tokens are excluded. */
export function beginWalletCartTransfer(items: WalletCartItem[], tenantId: string): string {
  const token = crypto.randomUUID();
  const safeItems = sanitizeItems(items);
  const record: WalletTransferRecord = {
    token,
    tenantId: tenantId.trim() || 'default',
    items: safeItems ?? [],
    createdAt: Date.now(),
  };
  writeTransfer(record);
  return token;
}

/**
 * Claim and consume a wallet transfer by exact one-use nonce. Returns the
 * captured items and their original tenantId, or null if no matching transfer
 * exists. Only a matching nonce consumes the transfer.
 */
export function claimWalletCartTransfer(token: string | null): {
  items: WalletCartItem[];
  tenantId: string;
} | null {
  if (!token) return null;
  const record = readTransfer();
  if (!record || record.token !== token) return null;

  // Consume before returning any lines.
  clearWalletCartTransfer();
  return { items: record.items, tenantId: record.tenantId };
}

/** Useful for CTA state/tests without exposing the captured cart. */
export function getWalletCartTransferToken(): string | null {
  return readTransfer()?.token ?? null;
}
