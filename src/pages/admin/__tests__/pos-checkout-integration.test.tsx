import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, within } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { renderWithProviders, screen, fireEvent, waitFor } from '@/test-utils';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { apiFetch, ApiClientError } from '@/lib/api-client';
import { useCheckout, useProcessPayOS } from '@/hooks/use-checkout';
import AdminPOSPage from '../POS';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, options?: string | { defaultValue?: string }) => typeof options === 'string' ? options : options?.defaultValue ?? key,
}) }));
vi.mock('@/hooks/use-menu', () => ({ useMenu: () => ({ data: { items: [
  { id: 'coffee', name: 'Regression Coffee', price: 35000, category: 'Coffee' },
] }, isLoading: false, isError: false }) }));
vi.mock('@/hooks/use-checkout', () => ({ useCheckout: vi.fn(), useProcessPayOS: vi.fn() }));
vi.mock('@/hooks/use-offline-sync', () => ({ useOfflineSync: () => ({ quarantinedCount: 0 }) }));
vi.mock('@/lib/api-client', async (original) => ({ ...await original<typeof import('@/lib/api-client')>(), apiFetch: vi.fn() }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,QR') } }));
vi.mock('@/components/admin/ShiftHandoverModal', () => ({ ShiftHandoverModal: () => null }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
const accepted = { success: true, order_id: 'accepted-order', order: { id: 'accepted-order', total: 35000, payment_status: 'unpaid' } };
const scope = 'aura:pos-checkout:tenant-a:staff-a';
let checkout: ReturnType<typeof vi.fn>;
let payos: ReturnType<typeof vi.fn>;
let orderResponse: any;
const cart = () => screen.getByRole('complementary', { name: 'posNew.cartSection' });
const add = () => fireEvent.click(screen.getByRole('button', { name: 'posNew.addToCart' }));
const submit = () => fireEvent.click(screen.getByTestId('pos-complete-order-btn'));
const pending = () => screen.queryByTestId('pos-pending-payos-pill');
function restore() {
  sessionStorage.setItem(scope, JSON.stringify({ pending: { orderId: 'accepted-order', total: 35000 }, draft: null }));
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear(); localStorage.clear();
  useAuthStore.setState({ user: { id: 'staff-a', tenantId: 'tenant-a', name: 'Cashier', role: 'cashier', email: 'staff@example.test' } as any, sessionVersion: 0 });
  vi.stubGlobal('crypto', webcrypto);
  orderResponse = { order: { payment_status: 'unpaid', status: 'pending' } };
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path === '/api/orders/accepted-order') {
      if (orderResponse instanceof Error) throw orderResponse;
      return orderResponse;
    }
    if (path.startsWith('/api/pos/customer?')) return { found: true, customer: {
      id: 'customer-a', name: 'Private Customer', phone: '0901234567', cashback_balance: 49500,
      loyalty_tier: 'bronze', loyalty_tier_label: 'Bronze', loyalty_points: 10, visit_count: 2,
    } };
    if (path.endsWith('/status')) return { success: true };
    return { data: [] };
  });
  checkout = vi.fn().mockResolvedValue(accepted);
  payos = vi.fn().mockRejectedValue(new Error('Link unavailable'));
  vi.mocked(useCheckout).mockReturnValue({ mutateAsync: checkout, isPending: false } as any);
  vi.mocked(useProcessPayOS).mockReturnValue({ mutateAsync: payos, isPending: false } as any);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('real StitchPOSNew + AdminPOSPage payment lifecycle', () => {
  it.each(['failed', 'unsafe'])('clears only the accepted cart with a %s payment link and blocks another order', async (mode) => {
    if (mode === 'unsafe') payos.mockResolvedValue({ payment_url: 'javascript:alert(1)' });
    renderWithProviders(<AdminPOSPage />);
    add(); submit();
    await waitFor(() => expect(pending()).toBeInTheDocument());
    expect(within(cart()).getByText('posNew.cartEmpty')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Thanh toán PayOS' })).toBeNull();
    add(); submit();
    expect(checkout).toHaveBeenCalledTimes(1);
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
  });

  it.each(['available', 'disabled'])('keeps same-operator create protection and late pending recovery across session refresh with storage %s', async (storage) => {
    if (storage === 'disabled') {
      // A fresh operator scope isolates the intentionally retained in-memory fallback.
      useAuthStore.setState({ user: { ...useAuthStore.getState().user!, id: 'staff-storage-disabled' } });
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled'); });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('Storage disabled'); });
    }
    const creation = deferred<any>();
    checkout.mockReturnValue(creation.promise);
    renderWithProviders(<AdminPOSPage />); add(); submit();
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(1));
    act(() => useAuthStore.setState({ sessionVersion: 1 }));
    add();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    submit();
    await act(async () => { await Promise.resolve(); });
    expect(checkout).toHaveBeenCalledTimes(1);
    await act(async () => creation.resolve({ ...accepted, payment_url: 'https://pay.payos.vn/web/late-create' }));
    await waitFor(() => expect(pending()).toBeInTheDocument());
    expect(pending()).toHaveTextContent('#accepted');
    expect(screen.queryByRole('dialog', { name: 'Thanh toán PayOS' })).toBeNull();
    expect(payos).not.toHaveBeenCalled();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    submit();
    await act(async () => { await Promise.resolve(); });
    expect(checkout).toHaveBeenCalledTimes(1);
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
  });

  it('reuses the order-create idempotency key after a network failure', async () => {
    checkout.mockRejectedValueOnce(new Error('Network failed'));
    renderWithProviders(<AdminPOSPage />); add(); submit();
    await screen.findByText('Network failed');
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    submit();
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(2));
    expect(checkout.mock.calls[0]![0].idempotency_key).toBeTruthy();
    expect(checkout.mock.calls[1]![0]).toEqual(checkout.mock.calls[0]![0]);
  });

  it('never submits to the server when subtle is unavailable', async () => {
    vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
    renderWithProviders(<AdminPOSPage />); add(); submit();
    await screen.findByText(/HTTPS/);
    expect(checkout).not.toHaveBeenCalled();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
  });

  it.each(['paid', 'cancelled', 'expired', 'refunded', '404'])('immediately reconciles restored %s orders without creating a payment link', async (status) => {
    restore();
    orderResponse = status === '404' ? new ApiClientError({ status: 404, message: 'Not found' })
      : { order: { payment_status: status === 'paid' ? 'paid' : 'unpaid', status } };
    renderWithProviders(<AdminPOSPage />);
    await waitFor(() => expect(sessionStorage.getItem(scope)).toBeNull());
    expect(apiFetch).toHaveBeenCalledWith('/api/orders/accepted-order');
    expect(pending()).toBeNull(); expect(payos).not.toHaveBeenCalled();
  });

  it('polls while minimized and does not erase the next cart on settlement', async () => {
    vi.useFakeTimers(); restore();
    await act(async () => { renderWithProviders(<AdminPOSPage />); });
    expect(apiFetch).toHaveBeenCalledWith('/api/orders/accepted-order');
    add();
    orderResponse = { order: { payment_status: 'paid' } };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(pending()).toBeNull();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    expect(vi.mocked(apiFetch).mock.calls.filter(([p]) => p === '/api/orders/accepted-order')).toHaveLength(2);
  });

  it('shares a synchronous lock between retry and cancel', async () => {
    restore(); const link = deferred<any>(); payos.mockReturnValue(link.promise);
    renderWithProviders(<AdminPOSPage />);
    fireEvent.click(screen.getByText('Mở lại QR'));
    fireEvent.click(screen.getByText('Hủy đơn'));
    expect(payos).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiFetch).mock.calls.filter(([p]) => p.endsWith('/status'))).toHaveLength(0);
    await act(async () => link.resolve({ payment_url: 'https://pay.payos.vn/web/retry' }));
    expect(screen.getByRole('dialog', { name: 'Thanh toán PayOS' })).toBeInTheDocument();
  });

  it('cancel takes the shared lock before retry or another checkout can start', async () => {
    restore(); const cancellation = deferred<any>();
    const transport = vi.mocked(apiFetch).getMockImplementation()!;
    vi.mocked(apiFetch).mockImplementation((path, options) => path.endsWith('/status') ? cancellation.promise : transport(path, options));
    renderWithProviders(<AdminPOSPage />); add();
    fireEvent.click(screen.getByText('Hủy đơn'));
    fireEvent.click(screen.getByText('Mở lại QR')); submit();
    expect(payos).not.toHaveBeenCalled(); expect(checkout).not.toHaveBeenCalled();
    expect(vi.mocked(apiFetch).mock.calls.filter(([p]) => p.endsWith('/status'))).toHaveLength(1);
    await act(async () => cancellation.resolve({ success: true }));
    expect(pending()).toBeNull();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
  });

  it('does not reopen QR when the initial link response arrives after poll settlement', async () => {
    const link = deferred<any>(); payos.mockReturnValue(link.promise);
    renderWithProviders(<AdminPOSPage />); add(); submit();
    await waitFor(() => expect(payos).toHaveBeenCalledTimes(1));
    expect(within(cart()).getByText('posNew.cartEmpty')).toBeInTheDocument();
    orderResponse = { order: { payment_status: 'paid' } };
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(sessionStorage.getItem(scope)).toBeNull());
    await act(async () => link.resolve({ payment_url: 'https://pay.payos.vn/web/stale-initial' }));
    add();
    expect(screen.queryByRole('dialog', { name: 'Thanh toán PayOS' })).toBeNull();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
  });

  it('retry preserves the next customer, delivery details and cart through settlement', async () => {
    restore(); renderWithProviders(<AdminPOSPage />);
    add(); fireEvent.click(screen.getByRole('button', { name: 'Giao hàng' }));
    fireEvent.change(screen.getByTestId('pos-delivery-address-input'), { target: { value: 'Private Address' } });
    const lookup = screen.getByPlaceholderText('Tìm theo Tên hoặc SĐT khách hàng...');
    fireEvent.change(lookup, { target: { value: '0901234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'posNew.lookupBtn' }));
    await screen.findByText('Private Customer');
    payos.mockResolvedValue({ payment_url: 'https://pay.payos.vn/web/retry' });
    fireEvent.click(screen.getByText('Mở lại QR'));
    await screen.findByRole('dialog', { name: 'Thanh toán PayOS' });
    expect(screen.getByTestId('pos-delivery-address-input')).toHaveValue('Private Address');
    expect(screen.getByText('Private Customer')).toBeInTheDocument();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    orderResponse = { order: { payment_status: 'paid' } };
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thanh toán PayOS' })).toBeNull());
    expect(screen.getByTestId('pos-delivery-address-input')).toHaveValue('Private Address');
    expect(screen.getByText('Private Customer')).toBeInTheDocument();
    submit();
    await waitFor(() => expect(checkout).toHaveBeenCalledTimes(1));
    expect(checkout.mock.calls[0]![0]).toMatchObject({ customer_id: 'customer-a', customer_address: 'Private Address', order_type: 'delivery', shipping_fee: 15000, total: 50000 });
  });

  it('receipt shipping and cashback match the submitted minimum 1,000 PayOS remainder', async () => {
    checkout.mockResolvedValue({ ...accepted, payment_url: 'https://pay.payos.vn/web/receipt', order: { ...accepted.order, total: 1000 } });
    renderWithProviders(<AdminPOSPage />); add();
    fireEvent.click(screen.getByRole('button', { name: 'Giao hàng' }));
    fireEvent.change(screen.getByTestId('pos-delivery-address-input'), { target: { value: 'Private Address' } });
    fireEvent.change(screen.getByPlaceholderText('Tìm theo Tên hoặc SĐT khách hàng...'), { target: { value: '0901234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'posNew.lookupBtn' }));
    await screen.findByText('Private Customer');
    fireEvent.click(screen.getByTestId('pos-apply-cashback-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'posNew.printReceipt' }));
    const proForma = document.getElementById('aura-thermal-receipt')!;
    expect(within(proForma).getByText('PHIẾU TẠM TÍNH')).toBeInTheDocument();
    expect(within(proForma).getByText('Phí giao hàng:').parentElement).toHaveTextContent('+15.000');
    expect(within(proForma).getByText('Hoàn tiền (Cashback):').parentElement).toHaveTextContent('-49.000');
    expect(within(proForma).getByText('TỔNG CỘNG:').parentElement).toHaveTextContent('1.000');
    expect(checkout).not.toHaveBeenCalled();
    expect(payos).not.toHaveBeenCalled();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    submit();
    await screen.findByRole('dialog', { name: 'Thanh toán PayOS' });
    expect(checkout.mock.calls[0]![0]).toMatchObject({ total: 1000, shipping_fee: 15000, cashback_amount: 49000, use_cashback: true, payment_method: 'payos' });
    fireEvent.click(screen.getByTestId('pos-payos-print-receipt-btn'));
    const receipt = document.getElementById('aura-thermal-receipt')!;
    expect(within(receipt).getByText('HÓA ĐƠN BÁN HÀNG')).toBeInTheDocument();
    expect(within(receipt).queryByText('PHIẾU TẠM TÍNH')).toBeNull();
    expect(within(receipt).getByText('Phí giao hàng:').parentElement).toHaveTextContent('+15.000');
    expect(within(receipt).getByText('Hoàn tiền (Cashback):').parentElement).toHaveTextContent('-49.000');
    expect(within(receipt).getByText('TỔNG CỘNG:').parentElement).toHaveTextContent('1.000');
    const persisted = sessionStorage.getItem(scope)!;
    expect(persisted).not.toContain('Private'); expect(persisted).not.toContain('0901234567');
  });

  it.each(['settlement', 'session switch'])('ignores a stale link after %s without clearing the next cart', async (event) => {
    vi.useFakeTimers(); restore(); const link = deferred<any>(); payos.mockReturnValue(link.promise);
    renderWithProviders(<AdminPOSPage />);
    fireEvent.click(screen.getByText('Mở lại QR')); add();
    if (event === 'settlement') {
      orderResponse = { order: { payment_status: 'paid' } };
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    } else {
      act(() => useAuthStore.setState({ user: { ...useAuthStore.getState().user!, id: 'staff-b' }, sessionVersion: 1 }));
      add();
    }
    await act(async () => link.resolve({ payment_url: 'https://pay.payos.vn/web/stale' }));
    expect(screen.queryByRole('dialog', { name: 'Thanh toán PayOS' })).toBeNull();
    expect(within(cart()).getByText('1 × 35.000₫')).toBeInTheDocument();
    expect(pending()).toBeNull();
  });
});
