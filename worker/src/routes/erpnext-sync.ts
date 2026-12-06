/**
 * ERPNext Inventory Sync — /api/erpnext/sync/inventory
 * Pushes local inventory_transactions to ERPNext Bin doctype.
 * Fire-and-forget: failures are counted, never raised to the caller.
 *
 * Mock mode: when ERPNEXT_BASE_URL / keys are missing or ERPNEXT_SYNC_ENABLED=false,
 * createErpnextClient returns null → endpoint returns a stub response.
 */

import { resolveTenantErpnextClient, resolveTenantErpnextCredentials } from '../lib/erpnext-credentials';
import { requireAuth } from '../middleware/auth';
import { createLogger } from '../middleware/logger';
import { getTenantId, matchesTenantRow } from '../lib/db';
import { isHQSuperAdmin } from '../middleware/tenant';
import type { Env } from '../types/env';

const log = createLogger({ route: 'erpnext-sync' });

function sanitizeSyncError(raw: unknown): string {
  const str = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b(?:token|bearer|basic)\s+[A-Za-z0-9._:/-]+/gi, '[redacted]')
    .replace(/\b(?:api_?key|api_?secret|secret|password|token)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/\bat\s+\S+(?:\s*\([^)]*\))?/g, '')
    .replace(/\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^;]*/gi, '[sql]')
    .replace(/\/[\w./-]+\.(?:ts|js|mjs|cjs|sql):\d+(?::\d+)?/g, '[path]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!str) {
    return 'ERPNext sync error';
  }
  return str.length > 160 ? `${str.slice(0, 157)}...` : str;
}

export const FORBIDDEN_TENANT_SENTINEL = '__forbidden_tenant_override__';

export function resolveErpnextTenant(c: import('hono').Context<{ Bindings: Env }>): string {
  const headerCandidates = [
    c.req.header('X-Tenant-ID'),
    c.req.header('x-tenant-id'),
    c.req.header('X-Store-ID'),
    c.req.header('x-store-id'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const queryCandidates = [
    c.req.query('tenant_id'),
    c.req.query('tenantId'),
    c.req.query('store_id'),
    c.req.query('storeId'),
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  const allCandidates = [...headerCandidates, ...queryCandidates];
  if (new Set(allCandidates).size > 1) {
    return FORBIDDEN_TENANT_SENTINEL;
  }
  const user = (typeof c.get === 'function' ? c.get('user' as never) : undefined) as
    | { id?: string; role?: string; tenantId?: string; tenant_id?: string }
    | undefined;
  const reqOverride = allCandidates[0] || '';
  const ctxTenant = (typeof c.get === 'function' ? (c.get('tenantId' as never) as string | undefined) : undefined)?.trim() || '';
  if (user) {
    if (isHQSuperAdmin(user)) {
      const target = reqOverride || ctxTenant || getTenantId(c).trim() || '*';
      return target.toLowerCase() === 'hq' ? '*' : target;
    }
    const rawUserTenant = (user.tenantId ?? user.tenant_id ?? '').trim();
    if (rawUserTenant === '*' || rawUserTenant.toLowerCase() === 'hq') {
      return FORBIDDEN_TENANT_SENTINEL;
    }
    const userTenant = rawUserTenant || 'default';
    const resolvedTenant = getTenantId(c).trim() || 'default';
    if (
      (reqOverride && (reqOverride === '*' || reqOverride.toLowerCase() === 'hq' || reqOverride !== userTenant)) ||
      (ctxTenant && (ctxTenant === '*' || ctxTenant.toLowerCase() === 'hq' || ctxTenant !== userTenant)) ||
      resolvedTenant !== userTenant
    ) {
      return FORBIDDEN_TENANT_SENTINEL;
    }
    return userTenant;
  }
  const resolved = getTenantId(c).trim() || reqOverride || 'default';
  return resolved.toLowerCase() === 'hq' ? '*' : resolved;
}

interface InventoryTxnRow {
  item_id: string;
  sku: string | null;
  name: string | null;
  quantity: number;
  current_stock?: number | null;
  reference_type: string | null;
  created_at: string;
  tenant_id?: string | null;
}

async function writeSyncLog(
  db: import('@cloudflare/workers-types').D1Database | undefined,
  method: string,
  endpoint: string,
  requestBody: string,
  responseBody: string | null,
  error: string | null,
  tenantId?: string
): Promise<void> {
  if (!db) return;
  const id = crypto.randomUUID();
  const status = error ? 'failed' : 'synced';
  const effectiveTenant =
    tenantId && tenantId.trim() && tenantId.trim() !== '*' && tenantId.trim().toLowerCase() !== 'hq'
      ? tenantId.trim()
      : 'default';
  try {
    await db
      .prepare(
        `INSERT INTO erpnext_sync_logs (id, method, endpoint, request_body, response_body, error, tenant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, method, endpoint, requestBody, responseBody, error, effectiveTenant)
      .run();
    return;
  } catch {
    // Fall through to legacy schema variants
  }
  try {
    await db
      .prepare(
        `INSERT INTO erpnext_sync_logs (id, method, endpoint, request_body, response_body, error)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(id, method, endpoint, requestBody, responseBody, error)
      .run();
  } catch {
    try {
      await db
        .prepare(
          `INSERT INTO erpnext_sync_logs (status, method, endpoint, request_body, response_body, error, error_message)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(status, method, endpoint, requestBody, responseBody, error, error)
        .run();
    } catch {
      try {
        await db
          .prepare(
            `INSERT INTO erpnext_sync_log (id, method, endpoint, request_body, response_body, error)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .bind(id, method, endpoint, requestBody, responseBody, error)
          .run();
      } catch {
        // Non-blocking log write
      }
    }
  }
}

function matchesSyncLogTenant(row: Record<string, unknown> | null | undefined, tenantId: string): boolean {
  if (!row) return false;
  if (!tenantId || tenantId === '*') return true;
  if ('tenant_id' in row && row.tenant_id !== undefined && row.tenant_id !== null && String(row.tenant_id).trim() !== '') {
    return String(row.tenant_id).trim() === tenantId;
  }
  if (typeof row.request_body === 'string' && row.request_body.startsWith('{')) {
    try {
      const parsed = JSON.parse(row.request_body) as { tenant_id?: string };
      if (parsed.tenant_id && String(parsed.tenant_id).trim()) {
        return String(parsed.tenant_id).trim() === tenantId;
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return tenantId === 'default';
}

const allow = requireAuth(['owner', 'manager', 'supervisor', 'admin']);
const adminStatusAllow = requireAuth(['owner', 'manager', 'supervisor', 'admin']);
const adminTriggerAllow = requireAuth(['owner', 'manager', 'supervisor', 'admin']);

export function erpnextSyncRoutes(app: import('hono').Hono<{ Bindings: Env }>): void {
  const handleInventorySync = async(c: import('hono').Context<{ Bindings: Env }>) => {
    try {
      const tenantId = resolveErpnextTenant(c);
      if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
        return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
      }
      const db = c.env.AURA_DB;
      if (!db) {
        return c.json({ success: false, error: 'AURA_DB missing', mock: false }, 503);
      }

      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      let transactions: InventoryTxnRow[] = [];
      try {
        let res: { results?: InventoryTxnRow[] };
        if (tenantId !== '*') {
          try {
            res = await db
              .prepare(
                `SELECT it.item_id, ii.sku, ii.name, it.quantity, ii.current_stock, it.reference_type, it.created_at,
                        COALESCE(NULLIF(TRIM(it.tenant_id), ''), ii.tenant_id) AS tenant_id
                 FROM inventory_transactions it
                 JOIN inventory_items ii ON it.item_id = ii.id
                 WHERE it.created_at >= ?
                 AND it.reference_type != 'sync'
                 AND COALESCE(NULLIF(TRIM(it.tenant_id), ''), COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default')) = ?
                 AND COALESCE(NULLIF(TRIM(it.tenant_id), ''), 'default') = ?
                 AND COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default') = ?
                 ORDER BY it.created_at DESC
                 LIMIT 500`
              )
              .bind(cutoff, tenantId, tenantId, tenantId)
              .all<InventoryTxnRow>();
          } catch {
            try {
              res = await db
                .prepare(
                  `SELECT it.item_id, ii.sku, ii.name, it.quantity, ii.current_stock, it.reference_type, it.created_at, ii.tenant_id
                   FROM inventory_transactions it
                   JOIN inventory_items ii ON it.item_id = ii.id
                   WHERE it.created_at >= ?
                   AND it.reference_type != 'sync'
                   AND COALESCE(NULLIF(TRIM(ii.tenant_id), ''), 'default') = ?
                   ORDER BY it.created_at DESC
                   LIMIT 500`
                )
                .bind(cutoff, tenantId)
                .all<InventoryTxnRow>();
            } catch {
              if (tenantId === 'default') {
                res = await db
                  .prepare(
                    `SELECT it.item_id, ii.sku, ii.name, it.quantity, ii.current_stock, it.reference_type, it.created_at, ii.tenant_id
                     FROM inventory_transactions it
                     JOIN inventory_items ii ON it.item_id = ii.id
                     WHERE it.created_at >= ?
                     AND it.reference_type != 'sync'
                     ORDER BY it.created_at DESC
                     LIMIT 500`
                  )
                  .bind(cutoff)
                  .all<InventoryTxnRow>();
              } else {
                res = { results: [] };
              }
            }
          }
        } else {
          try {
            res = await db
              .prepare(
                `SELECT it.item_id, ii.sku, ii.name, it.quantity, ii.current_stock, it.reference_type, it.created_at, ii.tenant_id
                 FROM inventory_transactions it
                 JOIN inventory_items ii ON it.item_id = ii.id
                 WHERE it.created_at >= ?
                 AND it.reference_type != 'sync'
                 ORDER BY it.created_at DESC
                 LIMIT 500`
              )
              .bind(cutoff)
              .all<InventoryTxnRow>();
          } catch {
            res = await db
              .prepare(
                `SELECT it.item_id, ii.sku, ii.name, it.quantity, it.reference_type, it.created_at, ii.tenant_id
                 FROM inventory_transactions it
                 JOIN inventory_items ii ON it.item_id = ii.id
                 WHERE it.created_at >= ?
                 AND it.reference_type != 'sync'
                 ORDER BY it.created_at DESC
                 LIMIT 500`
              )
              .bind(cutoff)
              .all<InventoryTxnRow>();
          }
        }
        transactions = (res.results || []).filter((r) => matchesTenantRow(r as unknown as Record<string, unknown>, tenantId));
      } catch {
        let res: { results?: InventoryTxnRow[] };
        try {
          res = await db
            .prepare(
              `SELECT it.item_id, ii.sku, ii.name, it.quantity, ii.current_stock, it.reference_type, it.created_at
               FROM inventory_transactions it
               JOIN inventory_items ii ON it.item_id = ii.id
               WHERE it.created_at >= ?
               AND it.reference_type != 'sync'
               ORDER BY it.created_at DESC
               LIMIT 500`
            )
            .bind(cutoff)
            .all<InventoryTxnRow>();
        } catch {
          res = await db
            .prepare(
              `SELECT it.item_id, ii.sku, ii.name, it.quantity, it.reference_type, it.created_at
               FROM inventory_transactions it
               JOIN inventory_items ii ON it.item_id = ii.id
               WHERE it.created_at >= ?
               AND it.reference_type != 'sync'
               ORDER BY it.created_at DESC
               LIMIT 500`
            )
            .bind(cutoff)
            .all<InventoryTxnRow>();
        }
        transactions = tenantId === 'default' || tenantId === '*' ? (res.results || []) : [];
      }

      const client = await resolveTenantErpnextClient(c.env, tenantId);
      let synced = 0;
      let failed = 0;

      const seenItemIds = new Set<string>();
      const uniqueTransactions: InventoryTxnRow[] = [];
      for (const txn of transactions) {
        const dedupeKey = txn.item_id || txn.sku || '';
        if (!dedupeKey || seenItemIds.has(dedupeKey)) {
          continue;
        }
        seenItemIds.add(dedupeKey);
        uniqueTransactions.push(txn);
      }

      const effectiveTenant = tenantId && tenantId !== '*' ? tenantId : 'default';
      if (!client) {
        // no real ERPNext bindings → idle mode — log shapes for replay
        const idleTenant =
          (uniqueTransactions[0]?.tenant_id && uniqueTransactions[0].tenant_id.trim() !== '*'
            ? uniqueTransactions[0].tenant_id.trim()
            : '') || effectiveTenant;
        await writeSyncLog(
          db,
          'POST',
          '/api/erpnext/sync/inventory',
          JSON.stringify({ count: uniqueTransactions.length, since: cutoff, tenant_id: idleTenant }),
          JSON.stringify({ mock: true, matched: uniqueTransactions.length }),
          null,
          idleTenant
        );

        return c.json({
          success: true,
          synced: 0,
          failed: 0,
          total: uniqueTransactions.length,
          mock: true,
          message: 'ERPNext not configured — shapes logged to erpnext_sync_log'
        });
      }

      const postingDate = new Date().toISOString().slice(0, 10);
      for (const txn of uniqueTransactions) {
        const itemCode = txn.sku || txn.item_id;
        const txnTenant =
          (typeof txn.tenant_id === 'string' && txn.tenant_id.trim() && txn.tenant_id.trim() !== '*'
            ? txn.tenant_id.trim()
            : '') || effectiveTenant;
        const parsedStock =
          typeof txn.current_stock === 'number'
            ? txn.current_stock
            : txn.current_stock !== undefined && txn.current_stock !== null && String(txn.current_stock).trim() !== ''
              ? Number(txn.current_stock)
              : NaN;
        if (!Number.isFinite(parsedStock) || parsedStock < 0) {
          continue;
        }
        const actualQty = parsedStock;
        const reconciliationPayload = {
          purpose: 'Stock Reconciliation',
          posting_date: postingDate,
          items: [{ item_code: itemCode, qty: actualQty }],
        };
        try {
          // ERPNext Bin is read-only; reconcile inventory balances via Stock Reconciliation documents.
          const result = await client.create('Stock Reconciliation', reconciliationPayload);

          if (result.error) {
            failed++;
            await writeSyncLog(
              db,
              'POST',
              'Stock Reconciliation',
              JSON.stringify({ ...reconciliationPayload, txnId: txn.item_id, tenant_id: txnTenant }),
              JSON.stringify(result.data ?? {}),
              String((result.data as Record<string, string> | undefined)?.message || result.error || 'Unknown error'),
              txnTenant
            );
          } else {
            synced++;
          }
        } catch (e: unknown) {
          failed++;
          const msg = e instanceof Error ? e.message : String(e);
          await writeSyncLog(
            db,
            'POST',
            'Stock Reconciliation',
            JSON.stringify({ ...reconciliationPayload, tenant_id: txnTenant }),
            null,
            msg,
            txnTenant
          );
        }
      }

      return c.json({ success: true, synced, failed, total: uniqueTransactions.length, mock: client.isMock });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error('erpnext_inventory_sync_failed', { error: msg });
      return c.json({ success: false, error: 'Inventory sync failed', mock: false }, 500);
    }
  };

  app.get('/api/erpnext/sync/inventory', allow, (c) => {
    c.header('Allow', 'POST');
    return c.json(
      { success: false, error: 'Method Not Allowed. Use POST /api/erpnext/sync/inventory.' },
      405
    );
  });
  app.post('/api/erpnext/sync/inventory', allow, handleInventorySync);

  // GET /api/admin/erpnext-sync/status — Admin ERPNext sync status widget
  app.get('/api/admin/erpnext-sync/status', adminStatusAllow, async (c) => {
    try {
      const tenantId = resolveErpnextTenant(c);
      if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
        return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
      }
      const db = c.env.AURA_DB;
      let lastSync: string | null = null;
      let pendingItems = 0;
      let errorMessage: string | undefined;
      let logs: Array<Record<string, unknown>> = [];

      if (db) {
        try {
          let logRows: { results?: Array<Record<string, unknown>> } = { results: [] };
          let scopedLogsFailed = false;
          if (tenantId !== '*') {
            try {
              logRows = await db
                .prepare(
                  `SELECT id, method, endpoint, request_body, response_body, error, created_at, tenant_id
                   FROM erpnext_sync_logs
                   WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
                   ORDER BY created_at DESC LIMIT 20`
                )
                .bind(tenantId, tenantId)
                .all<Record<string, unknown>>();
            } catch {
              scopedLogsFailed = true;
              logRows = { results: [] };
            }
          }
          if (tenantId === '*' || scopedLogsFailed || (tenantId === 'default' && (!logRows.results || logRows.results.length === 0))) {
            const selectSql = tenantId !== '*'
              ? 'SELECT id, method, endpoint, request_body, response_body, error, created_at, tenant_id FROM erpnext_sync_logs ORDER BY created_at DESC LIMIT 50'
              : 'SELECT id, method, endpoint, request_body, response_body, error, created_at FROM erpnext_sync_logs ORDER BY created_at DESC LIMIT 20';
            try {
              logRows = await db.prepare(selectSql).all<Record<string, unknown>>();
            } catch {
              logRows = await db
                .prepare('SELECT id, method, endpoint, request_body, response_body, error, created_at FROM erpnext_sync_logs ORDER BY created_at DESC LIMIT 20')
                .all<Record<string, unknown>>();
            }
          }
          const filteredLogs = (logRows?.results || []).filter((r) => matchesSyncLogTenant(r, tenantId)).slice(0, 20);
          logs = filteredLogs.map((r) => {
            const endpoint = String(r.endpoint || '');
            const entitySegment = endpoint.split('/').filter(Boolean).pop() || 'sync';
            const entity = entitySegment === 'sync-all'
              ? 'All'
              : entitySegment.charAt(0).toUpperCase() + entitySegment.slice(1);
            const hasError = Boolean(r.error);
            const safeError = hasError ? sanitizeSyncError(r.error) : null;
            const createdAt = String(r.created_at || '');
            return {
              id: String(r.id ?? ''),
              entity,
              action: entitySegment === 'sync-all' ? 'sync-all' : 'sync',
              status: hasError ? 'error' : 'success',
              message: safeError ?? `${String(r.method || 'POST')} ${endpoint}`,
              timestamp: createdAt,
              method: r.method,
              endpoint: r.endpoint,
              error: safeError,
              created_at: createdAt,
            };
          });

          if (tenantId === '*') {
            const latestLog = await db
              .prepare('SELECT created_at, error FROM erpnext_sync_logs ORDER BY created_at DESC LIMIT 1')
              .first<{ created_at?: string; error?: string | null }>();
            if (latestLog?.created_at) lastSync = latestLog.created_at;
            if (latestLog?.error) errorMessage = sanitizeSyncError(latestLog.error);
          } else if (filteredLogs.length > 0) {
            lastSync = (filteredLogs[0].created_at as string) || null;
            if (filteredLogs[0].error) errorMessage = sanitizeSyncError(filteredLogs[0].error);
          }
        } catch {
          try {
            let logRows: { results?: Array<Record<string, unknown>> } = { results: [] };
            let legacyScopedLogsFailed = false;
            if (tenantId !== '*') {
              try {
                logRows = await db
                  .prepare(
                    `SELECT id, method, endpoint, request_body, response_body, error, created_at, tenant_id
                     FROM erpnext_sync_log
                     WHERE (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)
                     ORDER BY created_at DESC LIMIT 20`
                  )
                  .bind(tenantId, tenantId)
                  .all<Record<string, unknown>>();
              } catch {
                legacyScopedLogsFailed = true;
                logRows = { results: [] };
              }
            }
            if (tenantId === '*' || legacyScopedLogsFailed || (tenantId === 'default' && (!logRows.results || logRows.results.length === 0))) {
              try {
                logRows = await db
                  .prepare('SELECT id, method, endpoint, request_body, response_body, error, created_at, tenant_id FROM erpnext_sync_log ORDER BY created_at DESC LIMIT 50')
                  .all<Record<string, unknown>>();
              } catch {
                logRows = await db
                  .prepare('SELECT id, method, endpoint, request_body, response_body, error, created_at FROM erpnext_sync_log ORDER BY created_at DESC LIMIT 20')
                  .all<Record<string, unknown>>();
              }
            }
            const filteredLogs = (logRows?.results || []).filter((r) => matchesSyncLogTenant(r, tenantId));
            if (filteredLogs.length > 0) {
              lastSync = (filteredLogs[0].created_at as string) || null;
              if (filteredLogs[0].error) errorMessage = sanitizeSyncError(filteredLogs[0].error);
            }
            logs = filteredLogs.map((r) => {
              const endpoint = String(r.endpoint || '');
              const entitySegment = endpoint.split('/').filter(Boolean).pop() || 'sync';
              const entity = entitySegment === 'sync-all'
                ? 'All'
                : entitySegment.charAt(0).toUpperCase() + entitySegment.slice(1);
              const hasError = Boolean(r.error);
              const safeError = hasError ? sanitizeSyncError(r.error) : null;
              const createdAt = String(r.created_at || '');
              return {
                id: String(r.id ?? ''),
                entity,
                action: entitySegment === 'sync-all' ? 'sync-all' : 'sync',
                status: hasError ? 'error' : 'success',
                message: safeError ?? `${String(r.method || 'POST')} ${endpoint}`,
                timestamp: createdAt,
                method: r.method,
                endpoint: r.endpoint,
                error: safeError,
                created_at: createdAt,
              };
            });
          } catch {
            // Table may not exist in minimal test environment
          }
        }
        try {
          if (tenantId && tenantId !== '*') {
            try {
              const queueRow = await db
                .prepare("SELECT COUNT(*) AS cnt FROM erpnext_sync_queue WHERE status = 'pending' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
                .bind(tenantId)
                .first<{ cnt?: number }>();
              pendingItems = Number(queueRow?.cnt ?? 0);
            } catch {
              if (tenantId === 'default') {
                const queueRow = await db
                  .prepare("SELECT COUNT(*) AS cnt FROM erpnext_sync_queue WHERE status = 'pending'")
                  .first<{ cnt?: number }>();
                pendingItems = Number(queueRow?.cnt ?? 0);
              } else {
                pendingItems = 0;
              }
            }
          } else {
            const queueRow = await db
              .prepare("SELECT COUNT(*) AS cnt FROM erpnext_sync_queue WHERE status = 'pending'")
              .first<{ cnt?: number }>();
            pendingItems = Number(queueRow?.cnt ?? 0);
          }
        } catch {
          pendingItems = 0;
        }
      }

      const creds = await resolveTenantErpnextCredentials(c.env, tenantId === '*' ? 'default' : tenantId);
      const status: 'synced' | 'pending' | 'error' = errorMessage
        ? 'error'
        : pendingItems > 0
          ? 'pending'
          : 'synced';

      return c.json({
        lastSync,
        status,
        pendingItems,
        logs,
        configured: Boolean(creds),
        manualSyncSupported: false,
        ...(errorMessage ? { errorMessage } : {}),
      });
    } catch {
      return c.json({ lastSync: null, status: 'error', pendingItems: 0, logs: [], configured: false, manualSyncSupported: false, errorMessage: 'Failed to load sync status' }, 500);
    }
  });

  // POST /api/admin/erpnext-sync/sync-all — Manual full entity sync is not implemented
  app.post('/api/admin/erpnext-sync/sync-all', adminTriggerAllow, async (c) => {
    const tenantId = resolveErpnextTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
    return c.json(
      {
        success: false,
        code: 'ERPNEXT_SYNC_NOT_IMPLEMENTED',
        error: 'Manual ERPNext bulk sync is not implemented. Use order retry queue or POST /api/erpnext/sync/inventory.',
      },
      501
    );
  });

  // POST /api/admin/erpnext-sync/:entity — Manual single entity sync is not implemented
  app.post('/api/admin/erpnext-sync/:entity', adminTriggerAllow, async (c) => {
    const tenantId = resolveErpnextTenant(c);
    if (tenantId === FORBIDDEN_TENANT_SENTINEL) {
      return c.json({ success: false, error: 'Cross-tenant access denied' }, 403);
    }
    const entity = String(c.req.param('entity') || '').toLowerCase();
    const validEntities = new Set(['orders', 'products', 'customers', 'inventory', 'invoices']);
    if (!validEntities.has(entity)) {
      return c.json({ success: false, error: `Unsupported sync entity: ${entity}` }, 400);
    }
    return c.json(
      {
        success: false,
        code: 'ERPNEXT_SYNC_NOT_IMPLEMENTED',
        entity,
        error: `Manual ERPNext sync for "${entity}" is not implemented.`,
      },
      501
    );
  });
}
