// Helper functions extracted from routes/auth.ts

export function generateId(prefix = 'ID_') {
  return prefix + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
}

export async function parseJSON(request: Request): Promise<Record<string, unknown>> {
  try {
    return await request.json();
  } catch {
    throw new Error('Invalid JSON body');
  }
}

export async function findExistingOwner(
  env: {
    AUTH_KV?: import('@cloudflare/workers-types').KVNamespace;
    AURA_DB?: import('@cloudflare/workers-types').D1Database;
  },
  tenantId = 'default'
) {
  const normalizedTenant = String(tenantId || 'default').trim() || 'default';
  if (env.AURA_DB) {
    try {
      const dbOwner = await env.AURA_DB
        .prepare("SELECT id, name, created_at FROM users WHERE role = 'owner' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1")
        .bind(normalizedTenant)
        .first<{ id: string; name: string | null; created_at: string | null }>();
      if (dbOwner) {
        return { email: dbOwner.id, name: dbOwner.name || '', created_at: dbOwner.created_at || null };
      }
      return null;
    } catch {
      if (normalizedTenant === 'default') {
        const dbOwner = await env.AURA_DB
          .prepare("SELECT id, name, created_at FROM users WHERE role = 'owner' LIMIT 1")
          .first<{ id: string; name: string | null; created_at: string | null }>()
          .catch(() => null);
        if (dbOwner) {
          return { email: dbOwner.id, name: dbOwner.name || '', created_at: dbOwner.created_at || null };
        }
      }
      return null;
    }
  }
  return null;
}
