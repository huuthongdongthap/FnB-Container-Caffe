import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import AdminLogin from '@/pages/admin/Login';

const { mockLogin, mockState, mockUseAuthStore } = vi.hoisted(() => {
  const login = vi.fn();
  const state = { login, user: null as unknown, loading: false, error: null as string | null };
  const store = Object.assign(vi.fn((selector?: (s: typeof state) => unknown) => selector ? selector(state) : state), {
    getState: vi.fn(() => state),
    setState: vi.fn(),
  });
  return { mockLogin: login, mockState: state, mockUseAuthStore: store };
});

vi.mock('@/hooks/stores/use-auth-store', () => ({ useAuthStore: mockUseAuthStore }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key?: string, fallback?: string) => {
      if (key === 'guestAriaLabel') return 'guest';
      return fallback ?? key ?? '';
    },
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
  Trans: ({ children }: { children: React.ReactNode }) => children,
}));

describe('AdminLogin demo access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.user = null;
    mockState.error = null;
    mockState.loading = false;
    vi.stubEnv('VITE_DEMO_ADMIN_EMAIL', 'demo@aura.test');
    vi.stubEnv('VITE_DEMO_ADMIN_PASSWORD', 'DemoPass123!');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses backend authentication for demo login and does not inject a local owner session', async () => {
    const user = userEvent.setup();
    const onSuccess = vi.fn();
    mockLogin.mockImplementation(async () => {
      mockState.user = { id: 'demo-user', name: 'Demo', email: 'demo@aura.test', role: 'owner' };
    });

    renderWithProviders(<AdminLogin onSuccess={onSuccess} />);
    await user.click(screen.getByRole('button', { name: /guest/i }));

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith('demo@aura.test', 'DemoPass123!'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(mockUseAuthStore.setState).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('surfaces demo login failure instead of granting access', async () => {
    const user = userEvent.setup();
    mockLogin.mockRejectedValue(new Error('Backend unavailable'));

    renderWithProviders(<AdminLogin />);
    await user.click(screen.getByRole('button', { name: /guest/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Backend unavailable');
    expect(mockUseAuthStore.setState).not.toHaveBeenCalled();
  });

  it('rejects demo login when the backend resolves without a user', async () => {
    const user = userEvent.setup();
    mockLogin.mockResolvedValue(undefined);

    renderWithProviders(<AdminLogin />);
    await user.click(screen.getByRole('button', { name: /guest/i }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(mockUseAuthStore.setState).not.toHaveBeenCalled();
  });
});
