/**
 * Mautic Bridge — Contact sync (batch upsert from DB to Mautic)
 * Extracted from routes/mautic-bridge.ts to tree/mautic/.
 */

import { getMauticClient } from './client-factory';
import { getSyncStatus, matchesMauticTenant } from './sync-state';
import type { MauticContactInput } from '../../lib/mautic-client';
import type { CustomerContact, SyncContactsResponse, MauticBridgeEnv, MauticClientDuck } from './types';

export async function syncContacts(
  env: MauticBridgeEnv,
  tenantId?: string
): Promise<{ success: boolean; synced: number; errors: string[] }> {
  const client = getMauticClient(env) as MauticClientDuck | null;
  if (!client) {
    return { success: false, synced: 0, errors: ['Mautic not configured'] };
  }

  const db = env.AURA_DB;
  if (!db) {
    return { success: false, synced: 0, errors: ['Database not available'] };
  }

  const state = getSyncStatus(tenantId);
  state.status = 'running';
  state.errors = [];
  let synced = 0;
  const errors: string[] = [];

  try {
    const since = state.last_sync || new Date(Date.now() - 3600000).toISOString();
    const rawTenant = !tenantId || !tenantId.trim() ? 'default' : tenantId.trim();
    const normalizedTenant = rawTenant.toLowerCase() === 'hq' ? '*' : rawTenant;
    const isWildcard = normalizedTenant === '*';
    const tenantSql = isWildcard ? '' : " AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
    const tenantParams = isWildcard ? [] : [normalizedTenant];

    const cTenantSql = isWildcard ? '' : " AND COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default') = ?";
    const excludedOrderStatusClause =
      "AND COALESCE(orders.status, '') NOT IN ('cancelled', 'rejected', 'failed', 'expired') AND COALESCE(orders.status, '') NOT IN ('canceled', 'refunded')";
    type ContactRow = CustomerContact & { cashback_balance?: number };
    let results: ContactRow[] = [];
    try {
      const res = await db.prepare(
        `SELECT c.id, c.name, c.phone, c.email,
          COALESCE(NULLIF(TRIM(c.loyalty_tier), ''), NULLIF(TRIM(c.tier), ''), 'bronze') as tier,
          COALESCE(cw.balance, c.cashback_balance, 0) as cashback_balance,
          CASE WHEN EXISTS (SELECT 1 FROM orders WHERE (orders.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND orders.customer_phone = c.phone)) AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default'))
               THEN COALESCE((SELECT SUM(orders.total) FROM orders WHERE (orders.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND orders.customer_phone = c.phone)) ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')), 0)
               ELSE COALESCE(c.total_spent, 0) END as total_spent,
          CASE WHEN EXISTS (SELECT 1 FROM orders WHERE (orders.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND orders.customer_phone = c.phone)) AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default'))
               THEN (SELECT COUNT(*) FROM orders WHERE (orders.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND orders.customer_phone = c.phone)) ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default'))
               ELSE COALESCE(c.visit_count, 0) END as visit_count,
          c.tenant_id,
          (SELECT MAX(created_at) FROM orders WHERE (orders.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND orders.customer_phone = c.phone)) ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')) as last_visit
         FROM customers c
         LEFT JOIN cashback_wallets cw ON cw.customer_id = c.id AND COALESCE(NULLIF(TRIM(cw.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')
         WHERE c.updated_at >= ? AND c.anonymized_at IS NULL AND COALESCE(c.marketing_consent, 1) = 1${cTenantSql} ORDER BY c.updated_at ASC LIMIT 200`
      ).bind(since, ...tenantParams).all<ContactRow>();
      results = (res.results || []).filter((r) =>
        matchesMauticTenant(r as unknown as Record<string, unknown>, tenantId)
      );
    } catch (colErr) {
      const msg = String((colErr as Error)?.message || '');
      if (msg.includes('no such column') || msg.includes('no such table')) {
        try {
          const fallbackTenant = await db.prepare(
            `SELECT c.id, c.name, c.phone, c.email, c.loyalty_tier as tier,
              COALESCE(cw.balance, 0) as cashback_balance,
              COALESCE(NULLIF((SELECT SUM(orders.total) FROM orders WHERE orders.customer_id = c.id ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')), 0), c.total_spent, 0) as total_spent,
              (SELECT COUNT(*) FROM orders WHERE orders.customer_id = c.id ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')) as visit_count,
              c.tenant_id,
              (SELECT MAX(created_at) FROM orders WHERE orders.customer_id = c.id ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')) as last_visit
             FROM customers c
             LEFT JOIN cashback_wallets cw ON cw.customer_id = c.id
             WHERE c.updated_at >= ?${cTenantSql} ORDER BY c.updated_at ASC LIMIT 200`
          ).bind(since, ...tenantParams).all<ContactRow>();
          results = (fallbackTenant.results || []).filter((r) =>
            matchesMauticTenant(r as unknown as Record<string, unknown>, tenantId)
          );
        } catch {
          try {
            const fallbackNoWallet = await db.prepare(
              `SELECT id, name, phone, email, loyalty_tier as tier, total_spent,
                (SELECT COUNT(*) FROM orders WHERE orders.customer_id = customers.id ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(customers.tenant_id), ''), 'default')) as visit_count,
                tenant_id,
                (SELECT MAX(created_at) FROM orders WHERE customer_id = customers.id ${excludedOrderStatusClause} AND COALESCE(NULLIF(TRIM(orders.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(customers.tenant_id), ''), 'default')) as last_visit
               FROM customers WHERE updated_at >= ?${tenantSql} ORDER BY updated_at ASC LIMIT 200`
            ).bind(since, ...tenantParams).all<ContactRow>();
            results = (fallbackNoWallet.results || []).filter((r) =>
              matchesMauticTenant(r as unknown as Record<string, unknown>, tenantId)
            );
          } catch {
            if (isWildcard || normalizedTenant === 'default') {
              const fallback = await db.prepare(
                `SELECT id, name, phone, email, loyalty_tier as tier, total_spent, 0 as visit_count,
                  (SELECT MAX(created_at) FROM orders WHERE customer_id = customers.id ${excludedOrderStatusClause}) as last_visit
                 FROM customers WHERE updated_at >= ? ORDER BY updated_at ASC LIMIT 200`
              ).bind(since).all<ContactRow>();
              results = (fallback.results || []).filter((r) =>
                matchesMauticTenant(r as unknown as Record<string, unknown>, tenantId)
              );
            } else {
              results = [];
            }
          }
        }
      } else {
        throw colErr;
      }
    }

    if (!results || results.length === 0) {
      state.status = 'completed';
      state.last_sync = new Date().toISOString();
      return { success: true, synced: 0, errors: [] };
    }

    const batchSize = 20;
    for (let i = 0; i < results.length; i += batchSize) {
      const batch = results.slice(i, i + batchSize);
      const contacts: MauticContactInput[] = batch.map(c => {
        const rawRowTenant = (c as unknown as Record<string, unknown>).tenant_id;
        const rowTenant = (typeof rawRowTenant === 'string' && rawRowTenant.trim()) ? rawRowTenant.trim() : normalizedTenant;
        const fallbackLocalPart = rowTenant && rowTenant !== 'default' && rowTenant !== '*'
          ? `${rowTenant}+${c.phone || c.id}`
          : `${c.phone || c.id}`;
        return {
          firstname: c.name || 'Unknown',
          email: c.email || `${fallbackLocalPart}@aura-cafe.internal`,
          mobile: c.phone || '',
          tier: c.tier || 'BASIC',
          total_spent: String(c.total_spent || 0),
          visit_count: String(c.visit_count || 0),
          last_visit: c.last_visit || ''
        };
      });

      try {
        const result = await client.syncContacts(contacts) as SyncContactsResponse;
        synced += result.created + result.updated;
        if (result.errors && result.errors.length > 0) {
          errors.push(...result.errors.map((e: { email: string; error: string }) => `Batch ${i}: ${e.error || e.email}`));
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        errors.push(`Batch ${i}: ${msg}`);
      }
    }

    state.contacts_synced += synced;
    if (errors.length > 0) {
      state.status = 'failed';
      return { success: false, synced, errors };
    }
    state.status = 'completed';
    state.last_sync = new Date().toISOString();

    return { success: true, synced, errors };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    state.status = 'failed';
    state.errors.push({ customer_id: 'batch', error: msg });
    return { success: false, synced, errors: [...errors, msg] };
  }
}
