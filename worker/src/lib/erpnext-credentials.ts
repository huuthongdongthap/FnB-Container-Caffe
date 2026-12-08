/**
 * Tenant-isolated ERPNext credential resolution.
 *
 * Non-default tenants resolve credentials exclusively from tenant-namespaced KV keys
 * (`erpnext:<tenantId>:*`) and never fall back to global Worker env credentials,
 * even when `AUTH_KV` is unavailable.
 */

import { ErpnextClient } from '../erpnext/client/core';
import { decryptTenantSecretOrPlaintext } from './tenant-secrets';

export interface ErpnextCredentials {
  url: string;
  apiKey: string;
  apiSecret: string;
  source: 'kv' | 'env';
}

export interface ErpnextCredentialResolution {
  credentials: ErpnextCredentials | null;
  decryptFailed: boolean;
}

export interface ErpnextCredentialEnv {
  AUTH_KV?: { get: (key: string) => Promise<string | null> };
  ERPNEXT_URL?: string;
  ERPNEXT_API_KEY?: string;
  ERPNEXT_API_SECRET?: string;
  ERPNEXT_SYNC_ENABLED?: string;
  TENANT_SECRETS_KEY?: string;
  JWT_SECRET?: string;
}

export function normalizeErpnextTenant(tenantId?: string | null): string {
  const trimmed = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'hq') {
    return 'default';
  }
  return trimmed;
}

export async function resolveTenantErpnextCredentialsDetailed(
  env: ErpnextCredentialEnv | Record<string, unknown> | undefined | null,
  tenantId?: string | null,
): Promise<ErpnextCredentialResolution> {
  if (!env) return { credentials: null, decryptFailed: false };
  const typedEnv = env as ErpnextCredentialEnv;
  const effectiveTenant = normalizeErpnextTenant(tenantId);
  const isNonDefaultTenant = effectiveTenant !== 'default';
  const masterKey = typedEnv.TENANT_SECRETS_KEY || typedEnv.JWT_SECRET;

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
          try {
            const [plainKey, plainSecret] = await Promise.all([
              decryptTenantSecretOrPlaintext(kvKey, masterKey, effectiveTenant),
              decryptTenantSecretOrPlaintext(kvSecret, masterKey, effectiveTenant),
            ]);
            return {
              credentials: {
                url: kvUrl.trim().replace(/\/$/, ''),
                apiKey: plainKey,
                apiSecret: plainSecret,
                source: 'kv',
              },
              decryptFailed: false,
            };
          } catch {
            return { credentials: null, decryptFailed: true };
          }
        }
      }
    } catch {
      if (isNonDefaultTenant) {
        return { credentials: null, decryptFailed: false };
      }
    }
  }

  // Non-default tenants never inherit global env ERPNext credentials.
  if (isNonDefaultTenant) {
    return { credentials: null, decryptFailed: false };
  }

  const envUrl = typeof typedEnv.ERPNEXT_URL === 'string' ? typedEnv.ERPNEXT_URL.trim().replace(/\/$/, '') : '';
  const envKey = typeof typedEnv.ERPNEXT_API_KEY === 'string' ? typedEnv.ERPNEXT_API_KEY.trim() : '';
  const envSecret = typeof typedEnv.ERPNEXT_API_SECRET === 'string' ? typedEnv.ERPNEXT_API_SECRET.trim() : '';

  if (!envUrl || !envKey || !envSecret) {
    return { credentials: null, decryptFailed: false };
  }

  try {
    const [plainKey, plainSecret] = await Promise.all([
      decryptTenantSecretOrPlaintext(envKey, masterKey, effectiveTenant),
      decryptTenantSecretOrPlaintext(envSecret, masterKey, effectiveTenant),
    ]);
    return {
      credentials: {
        url: envUrl,
        apiKey: plainKey,
        apiSecret: plainSecret,
        source: 'env',
      },
      decryptFailed: false,
    };
  } catch {
    return { credentials: null, decryptFailed: true };
  }
}

export async function resolveTenantErpnextCredentials(
  env: ErpnextCredentialEnv | Record<string, unknown> | undefined | null,
  tenantId?: string | null,
): Promise<ErpnextCredentials | null> {
  const result = await resolveTenantErpnextCredentialsDetailed(env, tenantId);
  return result.credentials;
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
