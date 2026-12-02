/** Email verification helpers — D1-backed, 6-char codes, 10 min TTL */

const CODE_TTL_MINUTES = 10;

export function generateVerifyToken(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(100000 + (buf[0] % 900000));
}

export function expiresAtFromNow(): string {
  return new Date(Date.now() + CODE_TTL_MINUTES * 60_000).toISOString();
}

export function isExpired(expiresAt: string): boolean {
  return Date.now() > new Date(expiresAt).getTime();
}

/** Store verification code. */
export async function storeVerifyCode(
  db: { prepare(_sql: string): { bind(..._args: unknown[]): { run(): Promise<{ rowCount?: number; meta?: { changes?: number } }> } } },
  id: string,
  email: string,
  code: string,
  expiresAt: string,
  tenantId = 'default'
): Promise<void> {
  const now = new Date().toISOString();
  const normalizedTenant = String(tenantId || 'default').trim() || 'default';
  try {
    await db
      .prepare(
        `INSERT OR REPLACE INTO email_verifications (id, email, code, type, used, tenant_id, expires_at, created_at)
         VALUES (?, ?, ?, 'verify_email', 0, ?, ?, ?)`
      )
      .bind(id, email, code, normalizedTenant, expiresAt, now)
      .run();
  } catch (err) {
    if (String((err as Error)?.message || '').includes('column')) {
      try {
        await db
          .prepare(
            `INSERT OR REPLACE INTO email_verifications (id, email, code, type, used, expires_at, created_at)
             VALUES (?, ?, ?, 'verify_email', 0, ?, ?)`
          )
          .bind(id, email, code, expiresAt, now)
          .run();
        return;
      } catch {
        await db
          .prepare(
            'INSERT OR REPLACE INTO email_verifications (id, user_id, email, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .bind(id, email, email, code, expiresAt, now)
          .run();
        return;
      }
    }
    throw err;
  }
}

/** Look up pending verify_email code by email (strictly type='verify_email', used=0, unexpired, tenant-scoped). */
export async function lookupVerifyCode(
  db: { prepare(_sql: string): { bind(..._args: unknown[]): { first<T = Record<string, unknown>>(): Promise<T | null> } } },
  email: string,
  tenantId?: string
): Promise<{ id: string; code: string; expires_at: string; tenant_id?: string | null } | null> {
  const normalizedTenant = tenantId ? String(tenantId).trim() || 'default' : null;
  try {
    if (normalizedTenant) {
      const row = await db
        .prepare(
          `SELECT id, code, expires_at, tenant_id
           FROM email_verifications
           WHERE email = ?
             AND type = 'verify_email'
             AND COALESCE(used, 0) = 0
             AND expires_at > datetime('now')
             AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .bind(email, normalizedTenant)
        .first<{ id: string; code: string; expires_at: string; tenant_id?: string | null }>();
      return row ?? null;
    }
    const row = await db
      .prepare(
        `SELECT id, code, expires_at, tenant_id
         FROM email_verifications
         WHERE email = ?
           AND type = 'verify_email'
           AND COALESCE(used, 0) = 0
           AND expires_at > datetime('now')
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(email)
      .first<{ id: string; code: string; expires_at: string; tenant_id?: string | null }>();
    return row ?? null;
  } catch (err) {
    if (String((err as Error)?.message || '').includes('column')) {
      try {
        const row = await db
          .prepare(
            `SELECT id, code, expires_at
             FROM email_verifications
             WHERE email = ?
               AND type = 'verify_email'
               AND COALESCE(used, 0) = 0
               AND expires_at > datetime('now')
             ORDER BY created_at DESC LIMIT 1`
          )
          .bind(email)
          .first<{ id: string; code: string; expires_at: string }>();
        return row ?? null;
      } catch {
        const row = await db
          .prepare(
            `SELECT id, token AS code, expires_at
             FROM email_verifications
             WHERE email = ?
               AND expires_at > datetime('now')
             ORDER BY created_at DESC LIMIT 1`
          )
          .bind(email)
          .first<{ id: string; code: string; expires_at: string }>();
        return row ?? null;
      }
    }
    throw err;
  }
}

/** Atomically burn a verify_email code so concurrent requests cannot reuse it. */
export async function consumeVerifyCode(
  db: { prepare(_sql: string): { bind(..._args: unknown[]): { run(): Promise<{ rowCount?: number; meta?: { changes?: number } }> } } },
  id: string
): Promise<boolean> {
  try {
    const res = await db
      .prepare(
        `UPDATE email_verifications
         SET used = 1
         WHERE id = ?
           AND type = 'verify_email'
           AND COALESCE(used, 0) = 0
           AND expires_at > datetime('now')`
      )
      .bind(id)
      .run();
    const changes = typeof res?.meta?.changes === 'number' ? res.meta.changes : (res?.rowCount ?? 0);
    return changes === 1;
  } catch (err) {
    if (String((err as Error)?.message || '').includes('column')) {
      const res = await db
        .prepare("DELETE FROM email_verifications WHERE id = ? AND expires_at > datetime('now')")
        .bind(id)
        .run();
      const changes = typeof res?.meta?.changes === 'number' ? res.meta.changes : (res?.rowCount ?? 0);
      return changes === 1;
    }
    throw err;
  }
}

/** Mark code used (delete after successful verification). */
export async function deleteVerifyCode(
  db: { prepare(_sql: string): { bind(..._args: unknown[]): { run(): Promise<{ rowCount?: number; meta?: { changes?: number } }> } } },
  id: string
): Promise<void> {
  await db.prepare('DELETE FROM email_verifications WHERE id = ?').bind(id).run();
}
