import { authenticateRequest } from '../../middleware/auth';
import { getTenantId, isHQSuperAdmin } from '../../middleware/tenant';

export const FORBIDDEN_TENANT_SENTINEL = '__forbidden_tenant_override__';

export const INVENTORY_READ_ROLES = [
  'owner',
  'admin',
  'manager',
  'supervisor',
  'warehouse',
  'staff',
  'barista',
  'chef',
  'kitchen',
  'cashier',
  'waiter',
] as const;

export const INVENTORY_OUTBOUND_ROLES = [
  'owner',
  'admin',
  'manager',
  'supervisor',
  'warehouse',
  'staff',
  'barista',
  'chef',
  'kitchen',
] as const;

export const INVENTORY_MUTATION_ROLES = ['owner', 'admin', 'manager'] as const;

export const INVENTORY_PO_RECEIVE_ROLES = ['owner', 'admin', 'manager', 'warehouse'] as const;

export function normalizeInventoryRole(role: unknown): string {
  return String(role ?? '').trim().toLowerCase();
}

function collectTenantCandidates(c: any): string[] {
  const candidates = [
    c.req?.query?.('tenant_id'),
    c.req?.query?.('tenantId'),
    c.req?.query?.('store_id'),
    c.req?.query?.('storeId'),
    c.req?.header?.('X-Tenant-ID'),
    c.req?.header?.('x-tenant-id'),
    c.req?.header?.('X-Store-ID'),
    c.req?.header?.('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  return candidates;
}

export function resolveInventoryTenant(c: any): string {
  const candidates = collectTenantCandidates(c);
  if (new Set(candidates).size > 1) {
    return FORBIDDEN_TENANT_SENTINEL;
  }
  const reqTenant = candidates[0] || '';
  const user = c.get?.('user') as { id?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  const ctxTenant = (c.get?.('tenantId') as string | undefined)?.trim() || '';

  if (user) {
    const role = normalizeInventoryRole(user.role);
    const userTenant = String(user.tenantId ?? user.tenant_id ?? '').trim();
    const isWildcardHQ = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
    const hqAdmin = isHQSuperAdmin(c) || isWildcardHQ;

    if (hqAdmin) {
      if (reqTenant) {
        return reqTenant.toLowerCase() === 'hq' ? '*' : reqTenant;
      }
      const target = ctxTenant || getTenantId(c).trim() || '*';
      return target.toLowerCase() === 'hq' ? '*' : target;
    }

    const boundTenant = userTenant || 'default';
    const resolvedTenant = getTenantId(c).trim() || 'default';
    if (
      boundTenant === '*' ||
      boundTenant.toLowerCase() === 'hq' ||
      (reqTenant && (reqTenant === '*' || reqTenant.toLowerCase() === 'hq' || reqTenant !== boundTenant)) ||
      (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== boundTenant)) ||
      resolvedTenant !== boundTenant
    ) {
      return FORBIDDEN_TENANT_SENTINEL;
    }
    return boundTenant;
  }

  if (reqTenant) {
    return reqTenant.toLowerCase() === 'hq' ? '*' : reqTenant;
  }
  const resolved = getTenantId(c).trim() || 'default';
  return resolved.toLowerCase() === 'hq' ? '*' : resolved;
}

export async function verifyInventoryAccess(
  c: any,
  allowedRoles: readonly string[],
): Promise<
  | { user: { id: string; role: string; tenantId?: string }; tenantId: string; errorResponse: null }
  | { user: null; tenantId: string; errorResponse: Response }
> {
  let user = c.get?.('user') as { id?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (
    !user &&
    c.req?.raw &&
    c.env?.JWT_SECRET &&
    (c.req?.header?.('Authorization') ||
      c.req?.header?.('authorization') ||
      c.req?.header?.('Cookie') ||
      c.req?.header?.('cookie'))
  ) {
    try {
      const session = await authenticateRequest(c.req.raw, c.env, { optional: true });
      if (session && 'blocked' in session) {
        return {
          user: null,
          tenantId: FORBIDDEN_TENANT_SENTINEL,
          errorResponse: c.json({ success: false, error: session.blocked, code: 'FORBIDDEN' }, 403),
        };
      }
      if (session && 'payload' in session) {
        user = {
          id: session.payload.id,
          role: session.payload.role,
          tenantId: session.payload.tenantId,
        };
        c.set?.('user', user);
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'status' in err && 'code' in err) {
        const sErr = err as { status: number; message?: string; code?: string };
        return {
          user: null,
          tenantId: FORBIDDEN_TENANT_SENTINEL,
          errorResponse: c.json(
            { success: false, error: sErr.message || 'Authentication required', code: sErr.code || 'UNAUTHORIZED' },
            sErr.status
          ),
        };
      }
    }
  }

  const role = normalizeInventoryRole(user?.role);
  if (!user || !role) {
    return {
      user: null,
      tenantId: FORBIDDEN_TENANT_SENTINEL,
      errorResponse: c.json({ success: false, error: 'Authentication required', code: 'UNAUTHORIZED' }, 401),
    };
  }

  const normalizedAllowed = allowedRoles.map((r) => r.toLowerCase());
  if (!normalizedAllowed.includes(role)) {
    return {
      user: null,
      tenantId: FORBIDDEN_TENANT_SENTINEL,
      errorResponse: c.json({ success: false, error: 'Insufficient permissions', code: 'FORBIDDEN' }, 403),
    };
  }

  const candidates = collectTenantCandidates(c);
  if (new Set(candidates).size > 1) {
    return {
      user: null,
      tenantId: FORBIDDEN_TENANT_SENTINEL,
      errorResponse: c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403),
    };
  }

  const reqTenant = candidates[0] || '';
  const userTenant = String(user.tenantId ?? user.tenant_id ?? '').trim();
  const isWildcardHQ = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
  const hqAdmin = isHQSuperAdmin(c) || isWildcardHQ;
  const boundTenant = userTenant || 'default';
  const ctxTenant = (c.get?.('tenantId') as string | undefined)?.trim() || '';
  const resolvedTenant = getTenantId(c).trim() || 'default';

  if (!hqAdmin) {
    if (
      boundTenant === '*' ||
      boundTenant.toLowerCase() === 'hq' ||
      (reqTenant && (reqTenant === '*' || reqTenant.toLowerCase() === 'hq' || reqTenant !== boundTenant)) ||
      (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== boundTenant)) ||
      resolvedTenant !== boundTenant
    ) {
      return {
        user: null,
        tenantId: FORBIDDEN_TENANT_SENTINEL,
        errorResponse: c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403),
      };
    }
  } else if (
    !isWildcardHQ &&
    ctxTenant &&
    ctxTenant !== '*' &&
    ctxTenant.toLowerCase() !== 'hq' &&
    ctxTenant !== boundTenant &&
    !reqTenant
  ) {
    return {
      user: null,
      tenantId: FORBIDDEN_TENANT_SENTINEL,
      errorResponse: c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403),
    };
  }

  const tenantId = resolveInventoryTenant(c);
  if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
    return {
      user: null,
      tenantId: FORBIDDEN_TENANT_SENTINEL,
      errorResponse: c.json({ success: false, error: 'Cross-tenant access denied', code: 'FORBIDDEN' }, 403),
    };
  }

  return {
    user: { id: user.id || 'system', role, tenantId: userTenant || user.tenantId },
    tenantId,
    errorResponse: null,
  };
}
