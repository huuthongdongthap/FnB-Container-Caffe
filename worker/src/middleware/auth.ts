/** JWT + D1 Staff session verification and role-based access control. */
import type { Env } from '../types/env';
import { authenticateRequest } from '../lib/staff-session-auth';
import { StaffSessionError } from '../lib/staff-session';
import { getAuthToken } from '../lib/jwt';
import { enforceSaasWriteGuard } from './saas-write-guard';

export { authenticateRequest };

export interface AuthUser {
  id: string; email: string; name: string;
  role: 'customer' | 'staff' | 'waiter' | 'manager' | 'supervisor' | 'owner' | 'admin' | 'cashier' | 'kitchen' | 'barista' | 'chef' | 'shipper' | 'warehouse';
  tenantId?: string; tier?: string; authVersion?: number;
  emailVerified?: boolean; email_verified?: boolean | number;
  phoneVerified?: boolean; phone_verified?: boolean | number;
}
declare module 'hono' {
  // eslint-disable-next-line no-unused-vars
  interface ContextVariableMap {
    user: AuthUser;
    customer: Record<string, unknown>;
    tenantId?: string;
    hostTenantId?: string;
    resolvedTenantSlug?: string;
    userTier?: string;
  }
}
export function toUser(payload: { id: string; email: string; name: string; role: string; tenantId?: string; tier?: string; authVersion?: number; emailVerified?: boolean; email_verified?: boolean | number; phoneVerified?: boolean; phone_verified?: boolean | number }): AuthUser {
  const rawVerified = payload.emailVerified ?? payload.email_verified;
  const isVerified = rawVerified === undefined ? undefined : Boolean(rawVerified && rawVerified !== 0);
  const rawPhoneVerified = payload.phoneVerified ?? payload.phone_verified;
  const isPhoneVerified = rawPhoneVerified === undefined ? undefined : Boolean(rawPhoneVerified && rawPhoneVerified !== 0);
  return { id: payload.id, email: payload.email || '', name: payload.name || '',
    role: (payload.role || 'customer') as AuthUser['role'], tenantId: payload.tenantId, tier: payload.tier,
    ...(payload.authVersion !== undefined ? { authVersion: payload.authVersion } : {}),
    ...(isVerified !== undefined ? { emailVerified: isVerified, email_verified: rawVerified } : {}),
    ...(isPhoneVerified !== undefined ? { phoneVerified: isPhoneVerified, phone_verified: rawPhoneVerified } : {}) };
}
const ROLE_EQUIVALENTS: Record<string, string> = {
  bep: 'kitchen',
  phuc_vu: 'waiter',
  rider: 'shipper',
};

export function normalizeRole(role: string): string {
  const normalized = String(role || '').trim().toLowerCase();
  return ROLE_EQUIVALENTS[normalized] ?? normalized;
}

export function hasAllowedRole(userRole: string, allowedRoles: readonly string[]): boolean {
  const raw = String(userRole || '').trim().toLowerCase();
  if (!raw) return false;
  const canonical = normalizeRole(raw);
  return allowedRoles.some((allowed) => {
    const target = String(allowed || '').trim().toLowerCase();
    return target === raw || normalizeRole(target) === canonical;
  });
}

const DEFAULT_AUTHENTICATED_ROLES = [
  'customer', 'staff', 'waiter', 'manager', 'supervisor', 'owner', 'admin', 'cashier', 'kitchen', 'barista', 'chef', 'shipper', 'warehouse',
];
export function requireAuth(allowedRoles: string[] = DEFAULT_AUTHENTICATED_ROLES): import('hono').MiddlewareHandler<{ Bindings: Env }> {
  const normalizedAllowed = allowedRoles.map((r) => r.trim().toLowerCase());
  return async (c, next) => {
    const env = c.env as Env;
    const envName = String(env?.ENVIRONMENT || (env as Record<string, unknown>)?.NODE_ENV || '').trim().toLowerCase();
    const isLocalTestEnv = envName === 'test' || envName === 'development';
    const allowTestHarness = isLocalTestEnv &&
      (env as Record<string, unknown>)?.ALLOW_PLAYWRIGHT_TEST_HEADER === 'true';
    const testHeader = (typeof c?.req?.header === 'function' ? c.req.header('x-playwright-test') : null)
      ?? (c?.req?.raw?.headers?.get?.('x-playwright-test') ?? null);
    const isPlaywright = allowTestHarness && testHeader === 'true' && normalizedAllowed.includes('staff');

    if (isPlaywright) {
      c.set('user', {
        id: 'staff-e2e-smoke',
        email: 'smoke@auraspace.cafe',
        name: 'Smoke Test Staff',
        role: 'staff',
        tenantId: 'default'
      });
      return next();
    }

    if (!env.JWT_SECRET) return c.json({ success: false, error: 'Server misconfiguration: JWT_SECRET not set' }, 500);
    if (!getAuthToken(c.req.raw)) return c.json({ success: false, error: 'Unauthorized — vui lòng đăng nhập', code: 'SESSION_EXPIRED' }, 401);
    let authenticatedUser: ReturnType<typeof toUser> | undefined;
    try {
      const session = await authenticateRequest(c.req.raw, env);
      if (!session) return c.json({ success: false, error: 'Unauthorized — vui lòng đăng nhập' }, 401);
      if ('blocked' in session) return c.json({ success: false, error: session.blocked }, 403);
      const user = toUser(session.payload);
      const normalizedRole = String(user.role || '').trim().toLowerCase();
      const normalizedAllowed = allowedRoles.map((r) => r.toLowerCase());
      if (!normalizedAllowed.includes(normalizedRole)) return c.json({ success: false, error: 'Không đủ quyền truy cập' }, 403);
      c.set('user', user);
      if (user.tier) c.set('userTier', user.tier);
      authenticatedUser = user;
    } catch (error) {
      if (error instanceof StaffSessionError) return c.json({ success: false, error: error.message, code: error.code }, error.status);
      return c.json({ success: false, error: 'Authentication unavailable' }, 503);
    }
    const saasBlocked = await enforceSaasWriteGuard(c, { authenticatedUser });
    if (saasBlocked) return saasBlocked;
    await next();
  };
}
/** Missing credentials allow a guest; a rejected presented session never becomes a guest. */
export function optionalAuth(): import('hono').MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    try {
      const session = await authenticateRequest(c.req.raw, c.env, { optional: true });
      if (session && 'blocked' in session) return c.json({ success: false, error: session.blocked }, 403);
      if (session && 'payload' in session) {
        const user = toUser(session.payload);
        c.set('user', user);
        if (user.tier) c.set('userTier', user.tier);
      }
    } catch (error) {
      if (error instanceof StaffSessionError) return c.json({ success: false, error: error.message, code: error.code }, error.status);
      return c.json({ success: false, error: 'Authentication unavailable' }, 503);
    }
    await next();
  };
}
