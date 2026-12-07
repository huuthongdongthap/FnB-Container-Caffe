import { useCallback, useState, useSyncExternalStore } from 'react';

type PendingPayment = { orderId: string; total: number };
type Draft = { fingerprint: string; key: string };
type Recovery = { pending: PendingPayment | null; draft: Draft | null };
type RecoveryStore = { value: Recovery; inFlight: boolean; listeners: Set<() => void> };
const stores = new Map<string, RecoveryStore>();

function loadRecovery(storageKey: string, fallback: Recovery): Recovery {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    const pending = saved?.pending;
    const draft = saved?.draft;
    return {
      pending: typeof pending?.orderId === 'string' && pending.orderId.length > 0
        && Number.isFinite(pending.total) && pending.total >= 0
        ? { orderId: pending.orderId, total: pending.total } : null,
      draft: typeof draft?.fingerprint === 'string' && draft.fingerprint.length > 0
        && typeof draft?.key === 'string' && draft.key.length > 0
        ? { fingerprint: draft.fingerprint, key: draft.key } : null,
    };
  } catch {
    return fallback;
  }
}

/** Store only opaque references, never customer details or payment URLs. */
export function usePosCheckoutRecovery(scope: string) {
  const storageKey = `aura:pos-checkout:${scope}`;
  const [store] = useState(() => {
    const current = stores.get(storageKey) ?? {
      value: { pending: null, draft: null }, inFlight: false, listeners: new Set<() => void>(),
    };
    // Keep in-flight state across same-operator session remounts, including late acceptance.
    if (!current.inFlight && current.listeners.size === 0) {
      current.value = loadRecovery(storageKey, current.value);
    }
    stores.set(storageKey, current);
    return current;
  });
  const subscribe = useCallback((listener: () => void) => {
    store.listeners.add(listener);
    return () => { store.listeners.delete(listener); };
  }, [store]);
  const snapshot = useCallback(() => store.value, [store]);
  const recovery = useSyncExternalStore(subscribe, snapshot, snapshot);
  const persist = useCallback((value: Recovery) => {
    store.value = value;
    try {
      if (!value.pending && !value.draft) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // The shared in-memory store still protects a remounted operator when storage is disabled.
    }
    store.listeners.forEach(listener => listener());
  }, [storageKey, store]);
  const setPending = useCallback((value: PendingPayment | null) => {
    persist({ pending: value, draft: value ? null : store.value.draft });
  }, [persist, store]);
  const beginCheckout = useCallback(() => {
    if (store.inFlight || store.value.pending) return false;
    store.inFlight = true;
    return true;
  }, [store]);
  const endCheckout = useCallback(() => { store.inFlight = false; }, [store]);
  const draftKey = useCallback(async (payload: unknown) => {
    // Fail closed rather than send an unprotected order or persist customer data.
    if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
      throw new Error('Trình duyệt cần kết nối HTTPS để tạo đơn an toàn.');
    }
    const data = new TextEncoder().encode(JSON.stringify(payload));
    const hash = await crypto.subtle.digest('SHA-256', data);
    const fingerprint = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    if (store.value.draft?.fingerprint !== fingerprint) {
      const key = typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      persist({ ...store.value, draft: { fingerprint, key } });
    }
    return store.value.draft!.key;
  }, [persist, store]);
  const clearDraft = useCallback(() => {
    persist({ ...store.value, draft: null });
  }, [persist, store]);
  return { pending: recovery.pending, setPending, draftKey, clearDraft, beginCheckout, endCheckout };
}
