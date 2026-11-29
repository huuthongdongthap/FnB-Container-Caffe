/**
 * ERPNext Client Factory
 * Functions to create client instances from environment variables or KV
 */

import { ErpnextClient, type ErpnextEnv } from './core';
import { resolveTenantErpnextClient } from '../../lib/erpnext-credentials';

export function createErpnextClient(env: ErpnextEnv): ErpnextClient | null {
  if (!env.ERPNEXT_URL || !env.ERPNEXT_API_KEY || !env.ERPNEXT_API_SECRET) {
    return null;
  }
  return new ErpnextClient({
    url: env.ERPNEXT_URL,
    apiKey: env.ERPNEXT_API_KEY,
    apiSecret: env.ERPNEXT_API_SECRET,
    isMock: env.ERPNEXT_SYNC_ENABLED !== 'true'
  });
}

export async function createErpnextClientWithKv(
  env: ErpnextEnv & {
    AUTH_KV?: import('@cloudflare/workers-types').KVNamespace;
    TENANT_SECRETS_KEY?: string;
    JWT_SECRET?: string;
  },
  tenantId?: string,
): Promise<ErpnextClient | null> {
  return resolveTenantErpnextClient(env, tenantId);
}
