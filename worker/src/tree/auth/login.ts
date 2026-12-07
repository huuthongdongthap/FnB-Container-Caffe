// loginUser handler extracted from routes/auth.ts

import { jsonResponse, errorResponse } from '../../middleware/cors';
import { createLogger } from '../../middleware/logger';
import { createMetricsCollector } from '../../lib/metrics-collector';
import { generateJWT, verifyPassword, hashPassword } from '../../lib/jwt';
import type { Env } from '../../types/env';
import { loadStaffAccount, issueStaffSession, StaffSessionError, staffSessionErrorResponse } from '../../lib/staff-session';
import { verifyStaffPassword } from '../../lib/staff-password';
import { findLoginUser } from '../../lib/staff-login-identity';
import { loginSchema } from '../../lib/validators';
import { parseJSON } from './helpers';

const log = createLogger({ route: 'auth' });

function userEmailFromLogin(loginId: string, normalizedEmail: string) {
  return loginId.includes('@') ? loginId : normalizedEmail;
}

export async function loginUser(request: Request, env: Record<string, unknown>, ctx?: { waitUntil?: (p: Promise<unknown>) => void }) {
  try {
    const body = await parseJSON(request);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(first.message, 400);
    }
    const { password } = parsed.data;
    const loginId = parsed.data.email.trim();
    const normalizedEmail = loginId.toLowerCase();
    let canonicalEmail = userEmailFromLogin(loginId, normalizedEmail);
    const authKV = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
    const emailRateKey = `rl:login:email:${normalizedEmail}`;
    let failedAttempts = 0;
    try {
      if (authKV?.get) {
        failedAttempts = Number((await authKV.get(emailRateKey)) || 0);
        if (failedAttempts >= 10) {
          return errorResponse('Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau 5 phút.', 429);
        }
      }
    } catch {
      // Allow login check to proceed if KV rate-limit read is degraded
    }

    const recordEmailFailure = async () => {
      try {
        await authKV?.put?.(emailRateKey, String(failedAttempts + 1), { expirationTtl: 300 });
      } catch {
        // Ignore transient KV write failure
      }
    };

    const user = await findLoginUser(env as unknown as Env, loginId);
    if (user?.email && String(user.email).includes('@')) {
      canonicalEmail = String(user.email).trim();
    }
    const failedPassword = async () => {
      await recordEmailFailure();
      const failedTenant = String(user?.tenant_id ?? '').trim();
      const failedTags: Record<string, string | number | boolean> =
        failedTenant && failedTenant !== 'default' && failedTenant !== '*'
          ? { reason: 'wrong_password', tenant_id: failedTenant }
          : { reason: 'wrong_password' };
      ctx?.waitUntil?.(createMetricsCollector(env.AURA_DB as Env['AURA_DB']).recordMetric('login_failed', 1, failedTags));
      return errorResponse('Email hoặc mật khẩu không đúng', 401);
    };
    if (!user) {
      await recordEmailFailure();
      const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
      const mc = createMetricsCollector(db);
      const reqTenant = String(
        request.headers?.get?.('x-tenant-id') ||
          request.headers?.get?.('X-Tenant-ID') ||
          (typeof env.PILOT_TENANT_ID === 'string' ? env.PILOT_TENANT_ID : '') ||
          ''
      ).trim();
      const notFoundTags: Record<string, string | number | boolean> =
        reqTenant && reqTenant !== 'default' && reqTenant !== '*'
          ? { reason: 'user_not_found', tenant_id: reqTenant }
          : { reason: 'user_not_found' };
      ctx?.waitUntil?.(mc.recordMetric('login_failed', 1, notFoundTags));
      return errorResponse('Email hoặc mật khẩu không đúng', 401);
    }

    let token: string;
    let sessionUser: Record<string, unknown>;
    let maxAge = Number(env.JWT_EXPIRY_SECONDS as string) || 86400;
    if (user.role && user.role !== 'customer') {
      const db = (env as unknown as Env).AURA_DB;
      const state = await loadStaffAccount(db, user.id);
      if (!state.ok) throw new StaffSessionError('SESSION_REVOKED');
      if (!await verifyStaffPassword(db, state.account, password, user.password)) return failedPassword();
      const session = await issueStaffSession(env as unknown as Env, state.account, { email: normalizedEmail, sessionType: 'staff-web' });
      token = session.token;
      sessionUser = session.user;
      maxAge = session.expires_in;
      user.role = state.account.role;
      user.name = state.account.name || state.account.id;
      user.tenant_id = state.account.tenant_id;
    } else {
      if (!await verifyPassword(password, user.password)) return failedPassword();
      if (user.email_verified === false) {
        return jsonResponse(
          {
            success: false,
            error: 'Vui lòng xác thực email trước khi đăng nhập',
            code: 'EMAIL_NOT_VERIFIED',
          },
          403
        );
      }
      if (!String(user.password).startsWith('pbkdf2$')) {
        user.password = await hashPassword(password);
        await authKV.put(`user:${canonicalEmail}`, JSON.stringify(user));
      }
      let tenantId: string | undefined;
      let tier: string | undefined;
      try {
        const db = (env as unknown as Env).AURA_DB;
        if (db?.prepare && user.id) {
          const userStateRow = await db
            .prepare('SELECT id, tenant_id, is_active, name, phone FROM users WHERE id = ?')
            .bind(user.id)
            .first<{ id?: string | null; tenant_id?: string | null; is_active?: number | boolean | null; name?: string | null; phone?: string | null }>()
            .catch(() =>
              db
                .prepare('SELECT tenant_id FROM users WHERE id = ?')
                .bind(user.id)
                .first<{ id?: string | null; tenant_id?: string | null; is_active?: number | boolean | null; name?: string | null; phone?: string | null }>()
                .catch(() => null),
            );
          if (userStateRow && (!userStateRow.id || String(userStateRow.id) === String(user.id))) {
            tenantId = userStateRow.tenant_id || undefined;
          }
        }
        if (!tenantId && db?.prepare) {
          const tenant = await db.prepare('SELECT id, tier FROM saas_tenants WHERE owner_user_id = ?').bind(user.id).first<{ id: string; tier: string }>().catch(() => null);
          tenantId = tenant?.id; tier = tenant?.tier;
        }
        const defaultPilotTenant = typeof env.PILOT_TENANT_ID === 'string' && env.PILOT_TENANT_ID.trim() && env.PILOT_TENANT_ID.trim() !== '*'
          ? env.PILOT_TENANT_ID.trim()
          : 'default';
        const isLegacyGeneratedTenant = (val: unknown) => /^tenant_[a-z0-9]{7,}_[a-z0-9]+$/i.test(String(val || ''));
        if (!tenantId) {
          tenantId = (user.tenant_id && !isLegacyGeneratedTenant(user.tenant_id)) ? String(user.tenant_id).trim() : defaultPilotTenant;
        }
        const effectiveTenant = tenantId || defaultPilotTenant;
        if (db?.prepare) {
          let existingCust: { id: string; email?: string | null; name?: string | null; phone?: string | null; tenant_id?: string | null; anonymized_at?: string | null } | null = null;
          let canProvisionCustomer = true;
          try {
            existingCust = await db.prepare(
              `SELECT id, email, name, phone, tenant_id, anonymized_at FROM customers
               WHERE (id = ? OR lower(email) = lower(?))
                 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
               LIMIT 1`
            ).bind(user.id, normalizedEmail, effectiveTenant).first<{ id: string; email?: string | null; tenant_id?: string | null }>();
          } catch {
            try {
              existingCust = await db.prepare(
                'SELECT id, email FROM customers WHERE id = ? OR lower(email) = lower(?) LIMIT 1'
              ).bind(user.id, normalizedEmail).first<{ id: string; email?: string | null; tenant_id?: string | null }>().catch(() => null);
            } catch {}
          }
          const custTenant = String(existingCust?.tenant_id || '').trim() || effectiveTenant;
          const custEmail = String(existingCust?.email || '').trim().toLowerCase();
          const canBindCust = Boolean(
            existingCust?.id &&
            custTenant === effectiveTenant &&
            (!custEmail || custEmail === normalizedEmail)
          );
          if (canBindCust && existingCust) {
            user.id = existingCust.id;
            tenantId = custTenant;
          } else if (canProvisionCustomer) {
            const nowIso = new Date().toISOString();
            const _customerPhone = String(user.phone || '').trim() || null;
            try {
              await db.prepare(
                'INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)'
              ).bind(user.id, normalizedEmail, user.name || 'Thành viên', user.phone || '', 'bronze', effectiveTenant, nowIso, nowIso).run();
            } catch {
              if (effectiveTenant === 'default') {
                await db.prepare(
                  'INSERT INTO customers (id, email, name, phone, loyalty_points, loyalty_tier, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
                ).bind(user.id, normalizedEmail, user.name || 'Thành viên', user.phone || '', 'bronze', nowIso).run().catch(() => {});
              }
            }
            const walletId = `wal_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            await db.prepare(
              'INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, tenant_id, created_at, updated_at) VALUES (?, ?, 0, 0, 0, ?, ?, ?)'
            ).bind(walletId, user.id, effectiveTenant, nowIso, nowIso).run().catch(async () => {
              if (effectiveTenant === 'default') {
                await db.prepare(
                  'INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at) VALUES (?, ?, 0, 0, 0, ?, ?)'
                ).bind(walletId, user.id, nowIso, nowIso).run().catch(() => {});
              }
            });
          }
        }
      } catch { /* Customer enrichment keeps its pre-existing optional contract. */ }
      let d1AuthVer = 0;
      let kvAuthVer = 0;
      try {
        const db = (env as unknown as Env).AURA_DB;
        if (db?.prepare && user.id) {
          const verRow = await db
            .prepare('SELECT auth_version FROM customers WHERE id = ? LIMIT 1')
            .bind(user.id)
            .first<{ auth_version?: number | null }>()
            .catch(() => null);
          d1AuthVer = Number(verRow?.auth_version || 0);
        }
      } catch {
        // Ignore optional D1 auth_version read failure
      }
      try {
        if (authKV?.get && user.id) {
          kvAuthVer = Number((await authKV.get(`cust_auth_ver:${user.id}`)) || 0);
        }
      } catch {
        // Ignore optional KV auth_version read failure
      }
      const authVersion = Math.max(Number(user.auth_version || 1), d1AuthVer, kvAuthVer);
      user.auth_version = authVersion;
      token = await generateJWT({ email: canonicalEmail, name: user.name, id: user.id, role: 'customer', tenantId, tier, sessionId: crypto.randomUUID(), authVersion, emailVerified: Boolean(user.email_verified) }, env.JWT_SECRET as string, env.JWT_EXPIRY_SECONDS as string);
      sessionUser = { id: user.id, email: canonicalEmail, name: user.name, phone: user.phone, role: 'customer', tenantId };
    }

    user.last_login = new Date().toISOString();
    user.updated_at = new Date().toISOString();
    if (failedAttempts > 0) {
      try {
        await authKV?.delete?.(emailRateKey);
      } catch {
        // Ignore transient cleanup failure
      }
    }
    if (user.role && user.role !== 'customer') await authKV.put(`user:${canonicalEmail}`, JSON.stringify(user)).catch(() => {});
    else await authKV.put(`user:${canonicalEmail}`, JSON.stringify(user));

    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const mc = createMetricsCollector(db);
    const successTenant = String(
      (sessionUser as Record<string, unknown>)?.tenantId ??
        (sessionUser as Record<string, unknown>)?.tenant_id ??
        user?.tenant_id ??
        ''
    ).trim();
    const successTags =
      successTenant && successTenant !== 'default' && successTenant !== '*'
        ? { tenant_id: successTenant }
        : undefined;
    ctx?.waitUntil?.(mc.recordMetric('login_success', 1, successTags));

    // Session cookie — FE EventSource (SSE) cannot set Authorization headers,
    // so the web client relies on this cookie; getAuthToken() reads it as fallback.
    // SameSite=None + Secure required for cross-origin cookie (FE domain ≠ workers.dev).
    const sessionCookie = `access_token=${token}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${maxAge}`;

    return jsonResponse({
      success: true,
      user: sessionUser,
      token,
      message: 'Đăng nhập thành công'
    }, 200, { 'Set-Cookie': sessionCookie });
  } catch (error) {
    const response = staffSessionErrorResponse(error);
    if (response) return response;
    log.error('Login error:', { message: (error as Error).message });
    return errorResponse('Đăng nhập thất bại', 500);
  }
}
