import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { usePosCheckoutRecovery } from '../use-pos-checkout-recovery';
import { useAuthStore } from '../stores/use-auth-store';

const payload = { customer_name: 'Private Name', customer_phone: '0901234567', customer_address: 'Private Address', total: 35000 };

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  useAuthStore.setState({ user: null, sessionVersion: 0 });
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => vi.unstubAllGlobals());

describe('POS checkout recovery', () => {
  it('reuses a draft key across retries/remounts and stores only opaque references', async () => {
    const first = renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a'));
    const key = await first.result.current.draftKey(payload);
    expect(await first.result.current.draftKey(payload)).toBe(key);
    const saved = sessionStorage.getItem('aura:pos-checkout:tenant-a:staff-a')!;
    expect(JSON.parse(saved)).toEqual({ pending: null, draft: { key, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    for (const value of Object.values(payload)) expect(saved).not.toContain(String(value));
    first.unmount();
    const second = renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a'));
    expect(await second.result.current.draftKey(payload)).toBe(key);
    expect(await second.result.current.draftKey({ ...payload, total: 45000 })).not.toBe(key);
    act(() => second.result.current.setPending({ orderId: 'order-a', total: 35000 }));
    expect(JSON.parse(sessionStorage.getItem('aura:pos-checkout:tenant-a:staff-a')!)).toEqual({ pending: { orderId: 'order-a', total: 35000 }, draft: null });
  });

  it('restores pending orders only for the same tenant and staff', () => {
    const first = renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a'));
    act(() => first.result.current.setPending({ orderId: 'order-a', total: 35000 }));
    expect(renderHook(() => usePosCheckoutRecovery('tenant-a:staff-b')).result.current.pending).toBeNull();
    expect(renderHook(() => usePosCheckoutRecovery('tenant-b:staff-a')).result.current.pending).toBeNull();
    expect(renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a')).result.current.pending).toEqual({ orderId: 'order-a', total: 35000 });
    act(() => first.result.current.setPending(null));
    expect(sessionStorage.getItem('aura:pos-checkout:tenant-a:staff-a')).toBeNull();
  });

  it('fails closed without subtle and persists no draft', async () => {
    vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    const { result } = renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a'));
    await expect(result.current.draftKey(payload)).rejects.toThrow(/HTTPS/);
    expect(sessionStorage.length).toBe(0);
  });

  it('uses secure getRandomValues when randomUUID is unavailable', async () => {
    const random = vi.fn(webcrypto.getRandomValues.bind(webcrypto));
    vi.stubGlobal('crypto', { subtle: webcrypto.subtle, getRandomValues: random });
    const { result } = renderHook(() => usePosCheckoutRecovery('tenant-a:staff-a'));
    const key = await result.current.draftKey(payload);
    expect(key).toMatch(/^[a-f0-9]{32}$/);
    expect(random).toHaveBeenCalledTimes(1);
    expect(await result.current.draftKey(payload)).toBe(key);
    expect(random).toHaveBeenCalledTimes(1);
  });
});
