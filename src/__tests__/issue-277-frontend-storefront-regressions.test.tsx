import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isSafeRedirectUrl, isAllowedPaymentUrl } from '@/lib/safe-redirect';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { canViewAdminNavItem, isTenantSaasAdminActor } from '@/components/stitch/admin-nav-visibility';
import * as apiClient from '@/lib/api-client';
import AccountPage from '@/pages/account';
import viLocale from '@/locales/vi.json';
import enLocale from '@/locales/en.json';

function collectLeafKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys;
}

describe('Issue #277 frontend & storefront regressions', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAuthStore.setState({ user: null, loading: false, error: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects javascript:, data:, protocol-relative, and untrusted external URLs in isSafeRedirectUrl', () => {
    expect(isSafeRedirectUrl('/checkout/success?orderId=123')).toBe(true);
    expect(isSafeRedirectUrl('https://pay.payos.vn/web/abc')).toBe(true);
    expect(isSafeRedirectUrl('https://auraspace.cafe/order')).toBe(true);

    expect(isSafeRedirectUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeRedirectUrl('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeRedirectUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeRedirectUrl('//evil.example/phish')).toBe(false);
    expect(isSafeRedirectUrl('/\\evil.example/phish')).toBe(false);
    expect(isSafeRedirectUrl('http://pay.payos.vn/web/insecure')).toBe(false);
    expect(isSafeRedirectUrl('https://evil.example/payos.vn')).toBe(false);

    expect(isAllowedPaymentUrl('https://pay.payos.vn/web/abc')).toBe(true);
    expect(isAllowedPaymentUrl('javascript:void(0)')).toBe(false);
    expect(isAllowedPaymentUrl('https://attacker.example/checkout')).toBe(false);
  });

  it('keeps user logged out when register response omits a valid JWT token', async () => {
    const postSpy = vi.spyOn(apiClient, 'apiFetch').mockResolvedValueOnce({
      success: true,
      customer: { id: 'cust-1', name: 'Test User', email: 'test@aura.vn', phone: '0901234567' },
    });

    const result = await useAuthStore.getState().register(
      'Test User',
      'test@aura.vn',
      '0901234567',
      'Password123!',
    );

    expect(postSpy).toHaveBeenCalled();
    expect(result.authenticated).toBe(false);
    expect(result.user).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(window.localStorage.getItem('aura_auth_token')).toBeNull();
  });

  it('wires /account phone change OTP request + verification and renders errors in alert/rose styling', async () => {
    window.localStorage.setItem('aura_auth_token', 'jwt-valid-token');
    useAuthStore.setState({
      user: {
        id: 'cust-otp-1',
        name: 'Minh Anh',
        email: 'minh@aura.vn',
        phone: '0901112222',
        loyalty_points: 200,
        loyalty_tier: 'silver',
      } as never,
      loading: false,
      error: null,
    });

    const fetchMock = vi.spyOn(apiClient, 'apiFetch').mockImplementation(async (path, init) => {
      if (path === '/api/customers/me' && (!init?.method || init.method === 'GET')) {
        return {
          success: true,
          data: {
            id: 'cust-otp-1',
            name: 'Minh Anh',
            email: 'minh@aura.vn',
            phone: '0901112222',
            loyalty_points: 200,
            lifetime_points: 200,
            cashback_balance: 15000,
            loyalty_tier: 'silver',
            created_at: '2026-01-01T00:00:00Z',
          },
        };
      }
      if (path === '/api/customers/me/orders') {
        return { success: true, data: [] };
      }
      if (path === '/api/customers/me/phone-otp' && init?.method === 'POST') {
        return {
          success: true,
          requiresOtp: true,
          deliveryChannel: 'sms',
          message: 'Đã gửi mã OTP tới 0909998888',
        };
      }
      if (path === '/api/customers/me' && init?.method === 'PATCH') {
        throw new apiClient.ApiClientError({
          status: 400,
          message: 'Mã OTP không chính xác',
          code: 'INVALID_OTP',
        });
      }
      return { success: true, data: [] };
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AccountPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const editBtn = await screen.findByTestId('account-edit-profile-btn');
    fireEvent.click(editBtn);

    const phoneInput = screen.getByLabelText('Số điện thoại');
    fireEvent.change(phoneInput, { target: { value: '0909998888' } });

    const form = screen.getByTestId('account-edit-profile-form');
    fireEvent.submit(form);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/customers/me/phone-otp',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ phone: '0909998888' }),
        }),
      );
    });

    const otpInput = await screen.findByLabelText('Mã OTP xác thực số điện thoại mới');
    fireEvent.change(otpInput, { target: { value: '123456' } });
    fireEvent.submit(form);

    const alertEl = await screen.findByRole('alert');
    expect(alertEl.textContent).toContain('Mã OTP không chính xác');
    expect(alertEl.className).toMatch(/rose|red/);
    expect(alertEl.className).not.toMatch(/emerald|green/);
  });

  it('restricts merchant SaaS navigation visibility to owner/admin roles (excluding manager)', () => {
    expect(isTenantSaasAdminActor({ role: 'owner', tenantId: 'tenant_a' })).toBe(true);
    expect(isTenantSaasAdminActor({ role: 'admin', tenantId: 'tenant_a' })).toBe(true);
    expect(isTenantSaasAdminActor({ role: 'manager', tenantId: 'tenant_a' })).toBe(false);
    expect(canViewAdminNavItem({ access: 'merchantAdmin' }, { role: 'manager', tenantId: 'tenant_a' })).toBe(false);
    expect(canViewAdminNavItem({ access: 'merchantAdmin' }, { role: 'owner', tenantId: 'tenant_a' })).toBe(true);
  });

  it('maintains i18n key parity between vi.json and en.json and avoids broken /about-us link in index.html', () => {
    const viKeys = new Set(collectLeafKeys(viLocale as Record<string, unknown>));
    const enKeys = new Set(collectLeafKeys(enLocale as Record<string, unknown>));
    const missingInEn = [...viKeys].filter((k) => !enKeys.has(k));
    const missingInVi = [...enKeys].filter((k) => !viKeys.has(k));
    expect(missingInEn).toEqual([]);
    expect(missingInVi).toEqual([]);

    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(indexHtml).not.toContain('href="/about-us"');
  });
});
