import React, { useState, useEffect } from 'react';
import { apiFetch } from '@/lib/api-client';
import { readClientSession, saveClientSession, type ClientSessionUser } from '@/lib/client-session';
import { useAuthStore, type AuthUser } from '@/hooks/stores/use-auth-store';

const TenantCreatePage: React.FC = () => {
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tenantId, setTenantId] = useState<string | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem('aura_tenant_id');
    if (stored) setTenantId(stored);
  }, []);

  useEffect(() => {
    if (!tenantId) return;
    const timer = window.setTimeout(() => {
      try {
        window.location.assign('/saas/onboard');
      } catch {
        // jsdom navigation is a no-op; fallback action link remains visible.
      }
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [tenantId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!name.trim()) {
      setError('Vui lòng nhập tên workspace');
      return;
    }

    setLoading(true);
    try {
      const data = await apiFetch<{
        error?: string;
        message?: string;
        data?: { id?: string; token?: string | null; user?: ClientSessionUser | null };
        tenantId?: string;
        token?: string | null;
        user?: ClientSessionUser | null;
      }>('/api/saas/tenants/self-serve', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() }),
      });

      if (data.error === 'email_not_verified') {
        setError('Vui lòng xác thực email trước khi tạo workspace');
        setLoading(false);
        return;
      }
      if (data.error || data.message) {
        setError(data.error || data.message || 'Tạo workspace thất bại');
        setLoading(false);
        return;
      }

      const newTenantId = data.data?.id || data.tenantId;
      const refreshedToken = data.token || data.data?.token;
      const returnedUser = data.user || data.data?.user;
      if (refreshedToken) {
        const existingUser = readClientSession().user || useAuthStore.getState().user;
        const resolvedTenantId =
          returnedUser?.tenantId ||
          returnedUser?.tenant_id ||
          newTenantId ||
          existingUser?.tenantId;
        const nextUser: ClientSessionUser = {
          id: returnedUser?.id || existingUser?.id || 'owner',
          name: returnedUser?.name || existingUser?.name || name.trim(),
          email: returnedUser?.email || existingUser?.email,
          phone: returnedUser?.phone || existingUser?.phone,
          role: returnedUser?.role || 'owner',
          ...(resolvedTenantId ? { tenantId: resolvedTenantId, tenant_id: resolvedTenantId } : {}),
        };
        saveClientSession(refreshedToken, nextUser);
        useAuthStore.setState((state) => ({
          user: nextUser as AuthUser,
          loading: false,
          error: null,
          sessionVersion: state.sessionVersion + 1,
        }));
      }

      if (newTenantId) {
        localStorage.setItem('aura_tenant_id', newTenantId);
        setTenantId(newTenantId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi kết nối');
    } finally {
      setLoading(false);
    }
  };

  if (tenantId) {
    return (
      <div
        className="mx-auto my-10 max-w-lg space-y-4 rounded-[var(--md-sys-shape-corner-medium)] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface)] p-6 text-[var(--md-sys-color-on-surface)]"
        style={{ fontFamily: 'var(--aura-font-body)' }}
      >
        <h1 className="m3-headline-small">Workspace đã được tạo!</h1>
        <p className="m3-body-medium text-[var(--md-sys-color-on-surface-variant)]">
          Đang chuyển hướng đến onboarding...
        </p>
        <div className="flex flex-wrap gap-3 pt-2">
          <a
            href="/saas/onboard"
            className="inline-flex min-h-[44px] items-center justify-center rounded-[var(--md-sys-shape-corner-full)] bg-[var(--md-sys-color-primary)] px-5 py-2.5 m3-label-large text-[var(--md-sys-color-on-primary)]"
          >
            Tiếp tục thiết lập quán →
          </a>
          <button
            type="button"
            onClick={() => {
              localStorage.removeItem('aura_tenant_id');
              setTenantId(null);
            }}
            className="inline-flex min-h-[44px] items-center justify-center rounded-[var(--md-sys-shape-corner-full)] border border-[var(--md-sys-color-outline)] px-5 py-2.5 m3-label-large text-[var(--md-sys-color-on-surface)]"
          >
            Tạo workspace khác
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 500, margin: '40px auto', padding: 24, fontFamily: 'var(--aura-font-body)' }}>
      <h1>Tạo Workspace / Create Workspace</h1>
      <p style={{ color: '#666' }}>Tạo không gian làm việc cho doanh nghiệp của bạn</p>

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 24 }}>
        <input
          type="text"
          placeholder="Tên doanh nghiệp / Business name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          style={{ padding: 12, fontSize: 16, border: '1px solid #ddd', borderRadius: 6 }}
        />

        {error && <div style={{ color: 'red', fontSize: 14, padding: 8, background: '#fee', borderRadius: 4 }}>{error}</div>}

        <button
          type="submit"
          disabled={loading}
          style={{
            padding: 12,
            background: '#2563eb',
            color: '#fff',
            border: 'none',
            borderRadius: 6,
            fontSize: 16,
            cursor: loading ? 'not-allowed' : 'pointer'
          }}
        >
          {loading ? 'Đang tạo...' : 'Tạo Workspace'}
        </button>
      </form>
    </div>
  );
};

export default TenantCreatePage;
