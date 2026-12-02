import type { Env } from '../types/env';
import { SessionUnavailableError } from './staff-session';

export async function staffEmailInUse(env: Env, email: string, staffId?: string, tenantId?: string) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const effectiveTenant = String(tenantId || 'default').trim() || 'default';
  try {
    // Prefer tenant-scoped KV key so staff emails shared across tenants do not
    // collide globally. Only fall back to the legacy global key when no tenant
    // is requested, which happens for default-tenant accounts created before
    // tenant-scoping was introduced.
    const tenantKey = `user:${effectiveTenant}:${normalizedEmail}`;
    const legacyKey = `user:${normalizedEmail}`;
    const raw = await env.AUTH_KV?.get(tenantKey);
    if (raw) {
      const existing = JSON.parse(raw);
      return !staffId || existing.id !== staffId;
    }
    const legacy = await env.AUTH_KV?.get(legacyKey);
    if (!legacy) return false;
    const existing = JSON.parse(legacy);
    const legacyTenant = String(existing?.tenant_id || existing?.tenantId || '').trim();
    if (legacyTenant && legacyTenant !== effectiveTenant) return false;
    return !staffId || existing.id !== staffId;
  } catch { throw new SessionUnavailableError(); }
}

/** D1 locates new Staff accounts even while optional KV metadata is unavailable. */
export async function findLoginUser(
  env: Env,
  email: string,
  tenantId?: string
): Promise<Record<string, any> | null> {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const rawTenant = typeof tenantId === 'string' ? tenantId.trim() : '';
  const requestedTenant =
    rawTenant && rawTenant !== '*' && rawTenant.toLowerCase() !== 'hq'
      ? rawTenant
      : undefined;

  let legacy: Record<string, any> | null = null;
  let kvFailed = false;
  try {
    // Tenant-scoped KV reads first so staff emails shared across tenants do not
    // clobber one another. Fall back to legacy global key only when no tenant
    // is requested or the tenant-scoped read misses.
    let tenantKvRaw: string | null = null;
    if (requestedTenant) {
      tenantKvRaw = await env.AUTH_KV.get(`user:${requestedTenant}:${normalizedEmail}`);
    }
    const rawKv = tenantKvRaw
      || await env.AUTH_KV.get(`user:${normalizedEmail}`)
      || (normalizedEmail !== email ? await env.AUTH_KV.get(`user:${email}`) : null);
    legacy = JSON.parse(rawKv || 'null');
  }
  catch { kvFailed = true; }
  try {
    let identity: { staff_id: string; tenant_id?: string | null } | null = null;
    if (requestedTenant) {
      identity = await env.AURA_DB.prepare(
        `SELECT sli.staff_id, u.tenant_id
         FROM staff_login_identities sli
         JOIN users u ON u.id = sli.staff_id
         WHERE LOWER(sli.email) = ?
           AND (
             COALESCE(NULLIF(TRIM(u.tenant_id), ''), 'default') = ?
             OR (
               LOWER(TRIM(COALESCE(u.role, ''))) IN ('owner', 'admin')
               AND LOWER(TRIM(COALESCE(u.tenant_id, ''))) IN ('hq', '*')
             )
           )
         ORDER BY CASE WHEN COALESCE(NULLIF(TRIM(u.tenant_id), ''), 'default') = ? THEN 0 ELSE 1 END
         LIMIT 1`
      )
        .bind(normalizedEmail, requestedTenant, requestedTenant)
        .first<{ staff_id: string; tenant_id?: string | null }>();
    }
    if (!identity && !requestedTenant) {
      identity = await env.AURA_DB.prepare('SELECT staff_id FROM staff_login_identities WHERE LOWER(email) = ?')
        .bind(normalizedEmail).first<{ staff_id: string }>();
    }
    if (identity?.staff_id) {
      return {
        ...legacy,
        id: identity.staff_id,
        email: normalizedEmail,
        role: 'staff',
        ...(requestedTenant ? { tenant_id: identity.tenant_id ?? requestedTenant } : {}),
        password: legacy?.id === identity.staff_id ? legacy.password : '',
      };
    }
    if (legacy?.role && legacy.role !== 'customer') {
      const canonical = await env.AURA_DB.prepare('SELECT email FROM staff_login_identities WHERE staff_id = ?')
        .bind(legacy.id).first<{ email: string }>();
      if (canonical?.email && canonical.email.trim().toLowerCase() !== normalizedEmail) return null;
    }
  } catch {
    // Customer authentication keeps its existing optional-D1 contract. Staff
    // schema/authority failures must never become a KV authorization fallback.
    if (!legacy || (legacy.role && legacy.role !== 'customer')) throw new SessionUnavailableError();
  }
  if (kvFailed) throw new SessionUnavailableError();
  if (legacy && requestedTenant) {
    const legacyRole = String(legacy.role || '').trim().toLowerCase();
    const legacyTenant = String(legacy.tenant_id || legacy.tenantId || '').trim() || 'default';
    const isLegacyHqSuperAdmin =
      (legacyRole === 'owner' || legacyRole === 'admin') &&
      (legacyTenant.toLowerCase() === 'hq' || legacyTenant === '*');
    if (!isLegacyHqSuperAdmin && legacyTenant !== requestedTenant) {
      return null;
    }
  }
  return legacy;
}

export async function loadStaffAccountForLogin(
  envOrDb: Env | Env['AURA_DB'],
  email: string,
  tenantId?: string
): Promise<Record<string, any> | null> {
  if (envOrDb && 'AURA_DB' in (envOrDb as unknown as Record<string, unknown>)) {
    return findLoginUser(envOrDb as Env, email, tenantId);
  }
  const db = envOrDb as Env['AURA_DB'];
  if (!db?.prepare) return null;
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const rawTenant = typeof tenantId === 'string' ? tenantId.trim() : '';
  const requestedTenant =
    rawTenant && rawTenant !== '*' && rawTenant.toLowerCase() !== 'hq'
      ? rawTenant
      : undefined;
  try {
    if (requestedTenant) {
      return await db
        .prepare(
          `SELECT u.*
           FROM staff_login_identities sli
           JOIN users u ON u.id = sli.staff_id
           WHERE LOWER(sli.email) = ?
             AND (
               COALESCE(NULLIF(TRIM(u.tenant_id), ''), 'default') = ?
               OR (
                 LOWER(TRIM(COALESCE(u.role, ''))) IN ('owner', 'admin')
                 AND LOWER(TRIM(COALESCE(u.tenant_id, ''))) IN ('hq', '*')
               )
             )
           ORDER BY CASE WHEN COALESCE(NULLIF(TRIM(u.tenant_id), ''), 'default') = ? THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .bind(normalizedEmail, requestedTenant, requestedTenant)
        .first<Record<string, any>>();
    }
    return await db
      .prepare(
        'SELECT u.* FROM staff_login_identities sli JOIN users u ON u.id = sli.staff_id WHERE LOWER(sli.email) = ? LIMIT 1'
      )
      .bind(normalizedEmail)
      .first<Record<string, any>>();
  } catch {
    throw new SessionUnavailableError();
  }
}

export async function createStaffIdentity(env: Env, user: {
  id: string; name: string; role: string; phone: string; tenant_id: string;
  password: string; email: string; active?: boolean;
}, firstOwner = false) {
  const normalizedEmail = String(user.email || '').trim().toLowerCase();
  const effectiveTenant = String(user.tenant_id || 'default').trim() || 'default';
  // Legacy customer/Staff accounts may not yet have a D1 login directory entry.
  if (await staffEmailInUse(env, normalizedEmail, user.id, effectiveTenant)) return false;
  const now = new Date().toISOString();
  const values = [user.id, user.name, user.role, user.phone, user.tenant_id,
    user.active === false ? 0 : 1, user.password, now, now];
  const account = env.AURA_DB.prepare(`INSERT INTO users
    (id, name, role, phone, tenant_id, is_active, auth_version, password_hash, created_at, updated_at)
    ${firstOwner ? "SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner')" : 'VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)'}`)
    .bind(...values);
  const identity = env.AURA_DB.prepare(`INSERT INTO staff_login_identities (tenant_id, email, staff_id)
    SELECT ?, ?, id FROM users WHERE id = ?`).bind(effectiveTenant, normalizedEmail, user.id);
  try {
    const result = await env.AURA_DB.batch([account, identity]);
    return (result[0]?.meta.changes || 0) > 0 && (result[1]?.meta.changes || 0) > 0;
  } catch (error) {
    const message = String(error);
    if (/UNIQUE constraint failed/i.test(message)) return false;
    // Older installs do not yet have tenant_id on the identity directory.
    if (/no such column:\s*tenant_id|has no column named tenant_id/i.test(message)) {
      try {
        const legacyIdentity = env.AURA_DB.prepare(`INSERT INTO staff_login_identities (email, staff_id)
          SELECT ?, id FROM users WHERE id = ?`).bind(normalizedEmail, user.id);
        const result = await env.AURA_DB.batch([account, legacyIdentity]);
        return (result[0]?.meta.changes || 0) > 0 && (result[1]?.meta.changes || 0) > 0;
      } catch (legacyError) {
        if (/UNIQUE constraint failed/i.test(String(legacyError))) return false;
        throw new SessionUnavailableError();
      }
    }
    throw new SessionUnavailableError();
  }
}
