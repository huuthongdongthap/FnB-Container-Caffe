/**
 * Tenant-isolated ERPNext credential resolution.
 *
 * Non-default tenants resolve credentials exclusively from tenant-namespaced KV keys
 * (`erpnext:<tenantId>:*`) and never fall back to global Worker env credentials,
 * even when `AUTH_KV` is unavailable.
 */

import { ErpnextClient } from '../erpnext/client/core';

export interface ErpnextCredentials {
  url: string;
  apiKey: string;
  apiSecret: string;
  source: 'kv' | 'env';
}

export interface ErpnextCredentialEnv {
  AUTH_KV?: { get: (key: string) => Promise<string | null> };
  ERPNEXT_URL?: string;
  ERPNEXT_API_KEY?: string;
  ERPNEXT_API_SECRET?: string;
  ERPNEXT_SYNC_ENABLED?: string;
}

export function normalizeErpnextTenant(tenantId?: string | null): string {
  const trimmed = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'hq') {
    return 'default';
  }
  return trimmed;
}

export async function resolveTenantErpnextCredentials(
  env: ErpnextCredentialEnv | Record<string, unknown> | undefined | null,
  tenantId?: string | null,
): Promise<ErpnextCredentials | null> {
  if (!env) return null;
  const typedEnv = env as ErpnextCredentialEnv;
  const effectiveTenant = normalizeErpnextTenant(tenantId);
  const isNonDefaultTenant = effectiveTenant !== 'default';

  const kv = typedEnv.AUTH_KV;
  if (kv && typeof kv.get === 'function') {
    try {
      const prefixes = isNonDefaultTenant
        ? [`erpnext:${effectiveTenant}`]
        : ['erpnext:default', 'erpnext'];
      for (const prefix of prefixes) {
        const [kvUrl, kvKey, kvSecret] = await Promise.all([
          kv.get(`${prefix}:api_url`),
          kv.get(`${prefix}:api_key`),
          kv.get(`${prefix}:api_secret`),
        ]);
        if (kvUrl && kvKey && kvSecret) {
          return {
            url: kvUrl.trim().replace(/\/$/, ''),
            apiKey: kvKey.trim(),
            apiSecret: kvSecret.trim(),
            source: 'kv',
          };
        }
      }
    } catch {
      if (isNonDefaultTenant) {
        return null;
      }
    }
  }

  // Non-default tenants never inherit global env ERPNext credentials.
  if (isNonDefaultTenant) {
    return null;
  }

  const envUrl = typeof typedEnv.ERPNEXT_URL === 'string' ? typedEnv.ERPNEXT_URL.trim().replace(/\/$/, '') : '';
  const envKey = typeof typedEnv.ERPNEXT_API_KEY === 'string' ? typedEnv.ERPNEXT_API_KEY.trim() : '';
  const envSecret = typeof typedEnv.ERPNEXT_API_SECRET === 'string' ? typedEnv.ERPNEXT_API_SECRET.trim() : '';

  if (!envUrl || !envKey || !envSecret) {
    return null;
  }

  return {
    url: envUrl,
    apiKey: envKey,
    apiSecret: envSecret,
    source: 'env',
  };
}

export async function resolveTenantErpnextClient(
  env: ErpnextCredentialEnv | Record<string, unknown> | undefined | null,
  tenantId?: string | null,
): Promise<ErpnextClient | null> {
  const creds = await resolveTenantErpnextCredentials(env, tenantId);
  if (!creds) return null;
  const syncEnabled = (env as ErpnextCredentialEnv | undefined)?.ERPNEXT_SYNC_ENABLED === 'true';
  return new ErpnextClient({
    url: creds.url,
    apiKey: creds.apiKey,
    apiSecret: creds.apiSecret,
    isMock: !syncEnabled,
  });
}
