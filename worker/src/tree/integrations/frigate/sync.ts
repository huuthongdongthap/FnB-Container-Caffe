/**
 * Frigate — NVR event sync (tree/integrations layer)
 *
 * Pulls camera/motion events from Frigate and surfaces them through the
 * api/integrations/frigate gateway. When enabled, a background poller runs
 * via the cron path and the /events endpoint exposes human-readable data.
 *
 * Follows ERPNext sync pattern: env-gated, mock-friendly.
 */

import { createLogger } from '../../../middleware/logger';
import { createFrigateClient } from '../../../clients/frigate-client';
import { matchesTenantRow } from '../../../lib/db';

const log = createLogger({ route: 'frigate-sync' });

export interface FrigateSyncEnv {
  FRIGATE_URL?: string;
  FRIGATE_API_KEY?: string;
  FRIGATE_SYNC_ENABLED?: string;
  AURA_DB?: import('@cloudflare/workers-types').D1Database;
  DB?: import('@cloudflare/workers-types').D1Database;
}

interface FrigateEventRow {
  id: string;
  camera: string;
  label: string;
  start_time: number;
  end_time: number | null;
  score: number | null;
  payload: string | null;
  received_at: string;
  tenant_id?: string | null;
}

export function matchesFrigateTenant(
  row: Record<string, unknown> | null | undefined,
  tenantId?: string
): boolean {
  if (!row) return false;
  const raw = tenantId ? tenantId.trim() : '';
  const clean = raw.toLowerCase() === 'hq' ? '*' : raw;
  if (!clean || clean === '*') return true;
  return matchesTenantRow(row, clean);
}

/**
 * Poll Frigate for recent events and persist them into frigate_events.
 */
export async function syncFrigateEvents(
  env: FrigateSyncEnv,
  opts?: { camera?: string; limit?: number; tenantId?: string; allowedCameras?: string[] },
  ctx?: ExecutionContext
): Promise<{ ok: boolean; mock?: boolean; synced?: number; reason?: string }> {
  const client = createFrigateClient(env);

  if (!client) {
    return { ok: true, mock: false, synced: 0, reason: 'disabled' };
  }

  const limit = Math.min(opts?.limit ?? 50, 500);
  const camera = opts?.camera;
  const allowedCameraSet = opts?.allowedCameras ? new Set(opts.allowedCameras) : null;
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database | undefined;

  const promise = (async() => {
    try {
      if (!db) {
        throw new Error('AURA_DB missing');
      }
      const { events, mock } = await client.getRecentEvents(camera, limit);
      if (mock) {
        return { ok: true, mock: true, synced: 0, reason: 'mock_mode' };
      }

      let persisted = 0;
      const rawTenant = opts?.tenantId ? opts.tenantId.trim() : '';
      const effectiveTenant = rawTenant && rawTenant !== '*' && rawTenant.toLowerCase() !== 'hq' ? rawTenant : 'default';
      for (const evt of events) {
        if (allowedCameraSet && !allowedCameraSet.has(evt.camera)) {
          continue;
        }
        let changes = 0;
        try {
          const res = await db
            .prepare(
              `INSERT INTO frigate_events
               (id, camera, label, start_time, end_time, score, payload, received_at, tenant_id)
               VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
               ON CONFLICT(id) DO UPDATE SET
                 camera = excluded.camera,
                 label = excluded.label,
                 start_time = excluded.start_time,
                 end_time = excluded.end_time,
                 score = COALESCE(excluded.score, frigate_events.score),
                 payload = COALESCE(excluded.payload, frigate_events.payload),
                 received_at = datetime('now')
               WHERE COALESCE(NULLIF(TRIM(frigate_events.tenant_id), ''), 'default') = excluded.tenant_id`
            )
            .bind(
              evt.id,
              evt.camera,
              evt.label,
              Number(evt.start_time),
              evt.end_time ?? null,
              evt.score ?? null,
              evt.data ? JSON.stringify(evt.data) : null,
              effectiveTenant
            )
            .run();
          changes = Number(
            (res as unknown as { meta?: { changes?: number }; changes?: number })?.meta?.changes ??
              (res as unknown as { changes?: number })?.changes ??
              0
          );
        } catch (err) {
          if (!/no such column.*tenant_id/i.test(String(err))) {
            throw err;
          }
          const fallbackRes = await db
            .prepare(
              `INSERT INTO frigate_events
               (id, camera, label, start_time, end_time, score, payload, received_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
               ON CONFLICT(id) DO UPDATE SET
                 camera = excluded.camera,
                 label = excluded.label,
                 start_time = excluded.start_time,
                 end_time = excluded.end_time,
                 score = COALESCE(excluded.score, frigate_events.score),
                 payload = COALESCE(excluded.payload, frigate_events.payload),
                 received_at = datetime('now')`
            )
            .bind(
              evt.id,
              evt.camera,
              evt.label,
              Number(evt.start_time),
              evt.end_time ?? null,
              evt.score ?? null,
              evt.data ? JSON.stringify(evt.data) : null
            )
            .run();

          changes = Number(
            (fallbackRes as unknown as { meta?: { changes?: number }; changes?: number })?.meta?.changes ??
              (fallbackRes as unknown as { changes?: number })?.changes ??
              0
          );
          if (changes > 0 && effectiveTenant !== 'default') {
            await db
              .prepare("UPDATE frigate_events SET tenant_id = ? WHERE id = ? AND (tenant_id IS NULL OR TRIM(tenant_id) = '')")
              .bind(effectiveTenant, evt.id)
              .run()
              .catch(() => {});
          }
        }

        if (changes > 0) {
          persisted++;
        }
      }

      log.info('frigate_events_synced', { persisted, camera });
      return { ok: true, mock: false, synced: persisted };
    } catch (err) {
      log.error('frigate_sync_error', { error: (err as Error).message });
      return { ok: false, mock: false, synced: 0, reason: (err as Error).message };
    }
  })();

  if (ctx) {
    ctx.waitUntil(promise);
  }
  return promise;
}

/**
 * Retrieve stored events, optionally filtered by camera, with limit.
 */
export async function getFrigateEvents(
  env: FrigateSyncEnv,
  opts?: { camera?: string; since?: string; limit?: number; tenantId?: string }
): Promise<{ events: FrigateEventRow[] }> {
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database | undefined;

  if (!db) {
    return { events: [] };
  }

  const limit = Math.min(Math.max(1, opts?.limit ?? 100), 500);
  const camera = opts?.camera;
  const since = opts?.since;

  let sql = 'SELECT id, camera, label, start_time, end_time, score, payload, received_at FROM frigate_events WHERE 1=1';
  const binds: unknown[] = [];

  if (camera) {
    sql += ' AND camera = ?';
    binds.push(camera);
  }
  if (since !== undefined && since !== '') {
    const parsedSince = Number(since);
    if (Number.isFinite(parsedSince) && parsedSince >= 0) {
      sql += ' AND start_time >= ?';
      binds.push(parsedSince);
    }
  }

  sql += ' ORDER BY start_time DESC LIMIT ?';
  binds.push(limit);

  let rows: { results?: FrigateEventRow[] };
  const rawCleanTenant = opts?.tenantId ? opts.tenantId.trim() : '';
  const cleanTenant = rawCleanTenant.toLowerCase() === 'hq' ? '*' : rawCleanTenant;
  try {
    let tenantSql = sql.replace(
      'SELECT id, camera, label, start_time, end_time, score, payload, received_at FROM frigate_events',
      'SELECT id, camera, label, start_time, end_time, score, payload, received_at, tenant_id FROM frigate_events'
    );
    const tenantBinds = [...binds];
    if (cleanTenant && cleanTenant !== '*') {
      tenantSql = tenantSql.replace(
        ' ORDER BY start_time DESC LIMIT ?',
        " AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?) ORDER BY start_time DESC LIMIT ?"
      );
      const limitBind = tenantBinds.pop();
      tenantBinds.push(cleanTenant, cleanTenant, limitBind);
    }
    rows = await db.prepare(tenantSql).bind(...tenantBinds).all<FrigateEventRow>();
  } catch (err) {
    const message = (err as Error).message;
    log.warn('frigate_events_tenant_query_failed', { error: message });
    const scopedToConcreteTenant = Boolean(cleanTenant) && cleanTenant !== '*';
    if (scopedToConcreteTenant && cleanTenant !== 'default') {
      // Unscoped rows cannot be attributed to a non-default tenant; never expose them.
      rows = { results: [] };
    } else if (/no such column.*tenant_id/i.test(message)) {
      // Legacy schema without tenant_id: every row belongs to the default tenant.
      rows = await db.prepare(sql).bind(...binds).all<FrigateEventRow>();
    } else {
      throw err;
    }
  }
  const rawEvents = rows.results ?? [];
  const filtered = rawEvents.filter((r) =>
    matchesFrigateTenant(r as unknown as Record<string, unknown>, opts?.tenantId)
  );
  return { events: filtered };
}
