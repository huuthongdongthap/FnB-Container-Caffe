'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { API_BASE } from '@/lib/api-client';
import { sanitizeInternalRedirect } from '@/lib/safe-redirect';
import { useMobileAuth } from '@/hooks/use-mobile-auth';

/* ── Types ────────────────────────────────────────────────────────── */

interface LoginUser {
  id: string;
  name: string;
  role: string;
  device_id?: string;
}

interface LoginResponse {
  success: boolean;
  user?: LoginUser;
  staff?: LoginUser;
  token: string;
  expires_in?: number;
  error?: string;
  message?: string;
}

interface _MobileLoginProps {
  
}

/* ── Static styles ──────────────────────────────────────────────────*/

const wrap: React.CSSProperties = {
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  background: 'var(--aura-noir-void)',
  color: 'var(--md-sys-color-on-surface)',
  fontFamily: 'var(--aura-font-body)',
  padding: 16,
};
const card: React.CSSProperties = {
  width: '100%',
  maxWidth: 380,
  background: 'var(--aura-noir-mid)',
  border: '1px solid var(--md-sys-color-outline-variant)',
  borderRadius: 16,
  padding: '32px 24px',
  boxShadow: 'var(--md-sys-elevation-level2)',
};
const logo: React.CSSProperties = {
  fontSize: 28,
  fontWeight: 700,
  color: 'var(--md-sys-color-primary)',
  textAlign: 'center',
  marginBottom: 4,
  letterSpacing: '-0.5px',
};
const subtitle: React.CSSProperties = {
  fontSize: 14,
  color: 'var(--md-sys-color-on-surface-variant)',
  textAlign: 'center',
  marginBottom: 32,
};
const label: React.CSSProperties = {
  display: 'block',
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--md-sys-color-on-surface)',
  marginBottom: 6,
};
const input: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '12px 14px',
  fontSize: 16,
  border: '1.5px solid var(--md-sys-color-outline-variant)',
  borderRadius: 10,
  outline: 'none',
  background: 'var(--aura-noir-void)',
  color: 'var(--md-sys-color-on-surface)',
  fontFamily: 'var(--aura-font-body)',
  transition: 'border-color 0.15s',
};
const pinRow: React.CSSProperties = { display: 'flex', gap: 10, justifyContent: 'center', margin: '8px 0 24px' };
const errorBox: React.CSSProperties = {
  marginTop: 16,
  padding: '10px 14px',
  background: 'var(--md-sys-color-error-container)',
  border: '1px solid var(--md-sys-color-error)',
  borderRadius: 10,
  color: 'var(--md-sys-color-on-error-container)',
  fontSize: 13,
  textAlign: 'center',
};

/* ── Factory functions ──────────────────────────────────────────────*/

function pinBoxStyle(focused: boolean): React.CSSProperties {
  return {
    width: 52, height: 60, textAlign: 'center', fontSize: 24, fontWeight: 600,
    border: focused ? '2px solid var(--md-sys-color-primary)' : '2px solid var(--md-sys-color-outline-variant)',
    borderRadius: 12,
    background: 'var(--aura-noir-void)',
    color: 'var(--md-sys-color-on-surface)',
    outline: 'none',
    boxShadow: focused ? 'var(--aura-glow-chrome)' : 'none',
    fontFamily: 'var(--aura-font-body)',
    caretColor: 'var(--md-sys-color-primary)',
  };
}

function submitStyle(disabled: boolean): React.CSSProperties {
  return {
    width: '100%', padding: '14px 0', fontSize: 16, fontWeight: 600, border: 'none', borderRadius: 12,
    background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)', cursor: 'pointer', fontFamily: 'var(--aura-font-body)',
    transition: 'opacity 0.15s', marginTop: 8, opacity: disabled ? 0.7 : 1,
  };
}

/* ── Component ────────────────────────────────────────────────────── */

export default function MobileLogin() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();
  const { login } = useMobileAuth();
  // Unchecked-indexed-access-safe accessor: valid indices 0-3, use non-null assertion at access points
  const pinRef0 = useRef<HTMLInputElement>(null);
  const pinRef1 = useRef<HTMLInputElement>(null);
  const pinRef2 = useRef<HTMLInputElement>(null);
  const pinRef3 = useRef<HTMLInputElement>(null);
  const refs: Array<React.RefObject<HTMLInputElement | null>> = [pinRef0, pinRef1, pinRef2, pinRef3];

  const [deviceToken, setDeviceToken] = useState<string>('');
  const [pin, setPin] = useState<[string, string, string, string]>(['', '', '', '']);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number>(0);

  useEffect(() => {
    const stored = localStorage.getItem('aura_device_token') || localStorage.getItem('mobile_device');
    if (stored) setDeviceToken(stored);
  }, []);

  const updatePin = useCallback((idx: number, val: string) => {
    const digit = val.replace(/\D/g, '').slice(-1);
    const next: [string, string, string, string] = [...pin] as [string, string, string, string];
    next[idx] = digit;
    setPin(next);
    setError(null);
    if (digit && idx < 3) {
      setTimeout(() => { refs[idx + 1]?.current?.focus(); }, 50);
    }
  // cast safe: refs is a fixed-length tuple of exactly 4 non-nullable RefObjects
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refs is a stable tuple
  }, [pin]);

  const handlePinKeyDown = useCallback((idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !pin[idx] && idx > 0) {
      refs[idx - 1]?.current?.focus();
    }
    if (e.key === 'ArrowLeft' && idx > 0) {
      refs[idx - 1]?.current?.focus();
    }
    if (e.key === 'ArrowRight' && idx < 3) {
      refs[idx + 1]?.current?.focus();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refs is a stable tuple
  }, [pin]);

  const handleSubmit = useCallback(async () => {
    const fullPin = pin.join('');
    if (fullPin.length < 4) {
      setError('Vui lòng nhập đủ 4 chữ số PIN / Please enter 4-digit PIN');
      return;
    }
    if (deviceToken.trim().length < 8) {
      setError('Mã thiết bị tối thiểu 8 ký tự / Device token must be at least 8 characters');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/mobile/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_token: deviceToken.trim(), pin: fullPin }),
      });
      const data = (await res.json().catch(() => ({}))) as LoginResponse;
      const staffProfile = data.staff ?? data.user;
      if (!res.ok || !data.success || !data.token || !staffProfile) {
        if (res.status === 429) {
          setError(data.error || data.message || 'Quá nhiều lần thử — vui lòng thử lại sau / Too many login attempts');
        } else if (res.status >= 500) {
          setError(data.error || data.message || 'Lỗi máy chủ — vui lòng thử lại sau / Server error');
        } else {
          setError(data.error || data.message || 'Đăng nhập thất bại — kiểm tra mã PIN / Login failed');
        }
        return;
      }
      const trimmedDevice = deviceToken.trim();
      localStorage.setItem('aura_device_token', trimmedDevice);
      localStorage.setItem('mobile_device', trimmedDevice);
      await login(data.token, staffProfile, trimmedDevice);
      const rawReturn = (location.state as { from?: string } | null)?.from;
      const sanitizedReturn = sanitizeInternalRedirect(rawReturn, '/mobile');
      const target =
        sanitizedReturn.startsWith('/mobile') && !sanitizedReturn.startsWith('/mobile/login')
          ? sanitizedReturn
          : '/mobile';
      navigate(target, { replace: true });
    } catch {
      setError('Không kết nối được máy chủ / Server connection error');
    } finally {
      setLoading(false);
    }
  }, [pin, deviceToken, login, navigate]);

  return (
    <div style={wrap}>
      <div style={card}>
        <div style={logo}>AURA Mobile</div>
        <div style={subtitle}>{t('staffLogin.subtitle', 'Đăng nhập nhân viên / Staff Login')}</div>

        <label style={{ ...label, marginTop: 8 }} htmlFor="device-token">
          {t('staffLogin.deviceToken', 'Mã thiết bị / Device Token')}
        </label>
        <input id="device-token" type="text" style={input}
          value={deviceToken} onChange={(e) => setDeviceToken(e.target.value)}
          placeholder="VD: tablet-bep-01" autoComplete="off" />

        <label style={{ ...label, marginTop: 18 }} htmlFor="pin-0">
          {t('staffLogin.pin', 'Mã PIN')}
        </label>
        <div style={pinRow}>
          {pin.map((d, i) => (
            <input key={i} ref={refs[i]} id={`pin-${i}`}
              type="password" inputMode="numeric" maxLength={1}
              style={pinBoxStyle(focusedIdx === i)}
              value={d} onChange={(e) => updatePin(i, e.target.value)}
              onFocus={() => setFocusedIdx(i)} onBlur={() => setFocusedIdx(-1)}
              onKeyDown={(e) => handlePinKeyDown(i, e)}
            />
          ))}
        </div>

        <button type="button" style={submitStyle(loading)} disabled={loading} onClick={handleSubmit}>
          {loading ? (t('common.loading', 'Đang tải...') ?? '...') : (t('staffLogin.submit', 'Đăng nhập / Login'))}
        </button>

        {error && <div style={errorBox}>{error}</div>}
      </div>
    </div>
  );
}
