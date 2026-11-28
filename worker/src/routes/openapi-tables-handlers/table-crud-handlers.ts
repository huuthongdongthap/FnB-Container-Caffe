import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from '../../types/env';
import { assertTenantResourceLimit } from '../../lib/saas-entitlement';
import { TableRoutes } from '../../schemas/tables';
import { formatTable, isAllowedLocationForTenant, resolveOpenApiTablesTenant, writeTableAuditLog } from './helpers';
import { getDatabase } from '../../lib/db';
import { matchesTenantRow, resolvePilotStore } from '../../middleware/tenant';

export async function hasUnpaidActiveOrdersOnTable(
  db: { prepare: (sql: string) => { bind: (...args: unknown[]) => { all: () => Promise<{ results?: Array<Record<string, unknown>> }> } } },
  tableId: string,
  effectiveTableTenant: string,
  tableMeta?: { current_session_id?: string | null; table_number?: string | number | null },
): Promise<boolean> {
  const isOrderRowUnpaid = (row: Record<string, unknown> | null | undefined): boolean => {
    if (!row || typeof row !== 'object') return false;
    const status = String(row.status ?? 'pending').trim().toLowerCase();
    if (['completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded'].includes(status)) {
      return false;
    }
    const payStatus = String(row.payment_status ?? 'unpaid').trim().toLowerCase();
    if (['paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired'].includes(payStatus)) {
      return false;
    }
    return true;
  };
  const unpaidStatusClause =
    "LOWER(TRIM(COALESCE(status, 'pending'))) NOT IN ('completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded') AND LOWER(TRIM(COALESCE(payment_status, 'unpaid'))) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired')";

  const queryUnpaidByPredicate = async (
    predicateSql: string,
    predicateBinds: unknown[],
    optionalColPattern?: RegExp,
  ): Promise<boolean> => {
    const whereSql = `${predicateSql} AND ${unpaidStatusClause}`;
    try {
      let res: { results?: Array<Record<string, unknown>> } | null = null;
      if (effectiveTableTenant && effectiveTableTenant !== '*') {
        try {
          res = await db
            .prepare(
              `SELECT id, status, payment_status, tenant_id FROM orders WHERE ${whereSql} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1`
            )
            .bind(...predicateBinds, effectiveTableTenant)
            .all();
        } catch (err) {
          const msg = String(err);
          if (/no such table:.*orders/i.test(msg)) return false;
          if (optionalColPattern && optionalColPattern.test(msg)) return false;
          if (effectiveTableTenant === 'default' && /no such column:.*tenant_id/i.test(msg)) {
            res = await db
              .prepare(`SELECT id, status, payment_status FROM orders WHERE ${whereSql} LIMIT 1`)
              .bind(...predicateBinds)
              .all();
          } else {
            return true;
          }
        }
      } else {
        res = await db
          .prepare(`SELECT id, status, payment_status, tenant_id FROM orders WHERE ${whereSql} LIMIT 1`)
          .bind(...predicateBinds)
          .all();
      }
      return (res?.results || []).some((r: Record<string, unknown>) => isOrderRowUnpaid(r));
    } catch (err) {
      const msg = String(err);
      if (/no such table:.*orders/i.test(msg)) return false;
      if (optionalColPattern && optionalColPattern.test(msg)) return false;
      return true;
    }
  };

  if (await queryUnpaidByPredicate('table_id = ?', [tableId])) {
    return true;
  }

  const sessionIds = new Set<string>();
  if (typeof tableMeta?.current_session_id === 'string' && tableMeta.current_session_id.trim()) {
    sessionIds.add(tableMeta.current_session_id.trim());
  }
  try {
    const sessSql =
      effectiveTableTenant && effectiveTableTenant !== '*'
        ? "SELECT id FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, 'active')) IN ('active', 'ordering', 'occupied', 'seated', 'paying', 'paid') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        : "SELECT id FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, 'active')) IN ('active', 'ordering', 'occupied', 'seated', 'paying', 'paid')";
    const sessBinds = effectiveTableTenant && effectiveTableTenant !== '*' ? [tableId, effectiveTableTenant] : [tableId];
    const sessRes = await db.prepare(sessSql).bind(...sessBinds).all();
    for (const r of sessRes?.results || []) {
      if (typeof r?.id === 'string' && r.id.trim()) sessionIds.add(r.id.trim());
    }
  } catch {
    // table_sessions optional in minimal schemas
  }
  if (sessionIds.size > 0) {
    const ids = [...sessionIds];
    const placeholders = ids.map(() => '?').join(', ');
    if (await queryUnpaidByPredicate(`session_id IN (${placeholders})`, ids, /no such column:.*session_id/i)) {
      return true;
    }
  }

  const rawTableNum =
    tableMeta?.table_number !== undefined && tableMeta?.table_number !== null
      ? String(tableMeta.table_number).trim()
      : '';
  if (rawTableNum) {
    const tableNumCandidates = new Set<string>([rawTableNum]);
    const numericVal = Number(rawTableNum);
    if (Number.isInteger(numericVal) && String(numericVal) !== rawTableNum) {
      tableNumCandidates.add(String(numericVal));
    }
    const candidates = [...tableNumCandidates];
    const placeholders = candidates.map(() => '?').join(', ');
    if (
      await queryUnpaidByPredicate(
        `table_number IS NOT NULL AND TRIM(CAST(table_number AS TEXT)) IN (${placeholders})`,
        candidates,
        /no such column:.*table_number/i,
      )
    ) {
      return true;
    }
  }

  return false;
}

async function releaseTableSessionsAndOrder(db: any, tableId: string, effectiveTableTenant: string, now: string): Promise<void> {
  try {
    if (effectiveTableTenant && effectiveTableTenant !== '*') {
      await db
        .prepare("UPDATE cafe_tables SET current_order_id = NULL WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(tableId, effectiveTableTenant)
        .run()
        .catch(() =>
          effectiveTableTenant === 'default'
            ? db.prepare('UPDATE cafe_tables SET current_order_id = NULL WHERE id = ?').bind(tableId).run()
            : undefined
        );
    } else {
      await db.prepare('UPDATE cafe_tables SET current_order_id = NULL WHERE id = ?').bind(tableId).run();
    }
  } catch {
    // current_order_id may be absent
  }
  try {
    if (effectiveTableTenant && effectiveTableTenant !== '*') {
      await db
        .prepare(
          "UPDATE table_sessions SET status = 'closed', closed_at = ?, updated_at = ? WHERE table_id = ? AND status IN ('active', 'occupied', 'seated', 'ordering', 'paying', 'paid') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        )
        .bind(now, now, tableId, effectiveTableTenant)
        .run()
        .catch(() =>
          effectiveTableTenant === 'default'
            ? db
                .prepare(
                  "UPDATE table_sessions SET status = 'closed', closed_at = ?, updated_at = ? WHERE table_id = ? AND status IN ('active', 'occupied', 'seated', 'ordering', 'paying', 'paid')"
                )
                .bind(now, now, tableId)
                .run()
            : undefined
        );
    } else {
      await db
        .prepare(
          "UPDATE table_sessions SET status = 'closed', closed_at = ?, updated_at = ? WHERE table_id = ? AND status IN ('active', 'occupied', 'seated', 'ordering', 'paying', 'paid')"
        )
        .bind(now, now, tableId)
        .run();
    }
  } catch {
    // table_sessions table or columns may be absent
  }
}

function vietnamTodayIso(now = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * Release tables stuck in `Reserved` when no active reservation exists for today or later.
 * Enforces tenant isolation (`tenant_id`) on every query, guards writes with a fast read probe,
 * and falls back to legacy `reservations.date` when `reservation_date` is absent.
 */
export async function releaseStaleReservedTables(db: D1Database, tenantId: string): Promise<void> {
  try {
    const scopedTenant = tenantId && tenantId !== '*' ? tenantId : '';
    const tenantFilter = scopedTenant
      ? "AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
      : '';
    const probeBinds = scopedTenant ? [scopedTenant] : [];
    const hasReserved = await db
      .prepare(
        `SELECT 1 AS found FROM cafe_tables
         WHERE LOWER(TRIM(COALESCE(status, ''))) = 'reserved'
           ${tenantFilter}
         LIMIT 1`
      )
      .bind(...probeBinds)
      .first<{ found: number }>();

    if (!hasReserved) return;

    const today = vietnamTodayIso();
    const subTenantFilter = scopedTenant
      ? "AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?"
      : "AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(cafe_tables.tenant_id), ''), 'default')";
    const updateBinds: string[] = [today];
    if (scopedTenant) {
      updateBinds.push(scopedTenant, scopedTenant);
    }

    const buildUpdateSql = (dateExpr: string) =>
      `UPDATE cafe_tables
       SET status = 'Available'
       WHERE LOWER(TRIM(COALESCE(status, ''))) = 'reserved'
         AND id NOT IN (
           SELECT DISTINCT r.table_id
           FROM reservations r
           WHERE r.table_id IS NOT NULL
             AND TRIM(r.table_id) != ''
             AND LOWER(TRIM(COALESCE(r.status, ''))) IN ('pending', 'confirmed', 'approved', 'checked_in', 'seated')
             AND DATE(${dateExpr}) >= DATE(?)
             ${subTenantFilter}
         )
         ${tenantFilter}`;

    try {
      await db
        .prepare(buildUpdateSql("COALESCE(NULLIF(TRIM(r.reservation_date), ''), r.date, '')"))
        .bind(...updateBinds)
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/no such column.*reservation_date/i.test(msg)) {
        await db.prepare(buildUpdateSql("COALESCE(r.date, '')")).bind(...updateBinds).run();
      } else if (/no such column.*\bdate\b/i.test(msg)) {
        await db.prepare(buildUpdateSql("COALESCE(r.reservation_date, '')")).bind(...updateBinds).run();
      }
    }
  } catch {
    // reservations table or columns may be absent in minimal test schemas
  }
}

export function registerTableCrudHandlers(app: OpenAPIHono<{ Bindings: Env }>) {
  // GET /api/tables - List tables with pagination and filtering
  app.openapi(TableRoutes.list as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'read');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    await releaseStaleReservedTables(db, tenantId);
    const query = c.req.valid('query');
    const { page: rawPage = 1, limit: rawLimit = 20, sort = 'name', order = 'asc', zoneId, status, capacity, locationId, search } = query;
    const page = Math.max(1, Number(rawPage) || 1);
    const limit = Math.min(100, Math.max(1, Number(rawLimit) || 20));

    let whereClause = 'WHERE 1=1';
    const params: (string | number)[] = [];

    if (search) {
      whereClause += ' AND (t.name LIKE ? OR t.code LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }
    if (zoneId) {
      whereClause += ' AND t.zone_id = ?';
      params.push(zoneId);
    }
    if (status) {
      whereClause += ' AND LOWER(t.status) = LOWER(?)';
      params.push(status);
    }
    if (capacity) {
      whereClause += ' AND t.capacity >= ?';
      params.push(Number(capacity));
    }
    if (locationId) {
      whereClause += ' AND t.location_id = ?';
      params.push(locationId);
    }

    const offset = (page - 1) * limit;
    const fetchLimit = tenantId === '*' ? limit : Math.max(limit + offset, 200);
    const fetchOffset = tenantId === '*' ? offset : 0;
    const allowedSorts: Record<string, string> = {
      name: 't.name',
      code: 't.code',
      table_number: 't.table_number',
      capacity: 't.capacity',
      status: 't.status',
      sort_order: 't.sort_order',
      created_at: 't.updated_at',
      updated_at: 't.updated_at',
    };
    const safeSort = allowedSorts[sort] || 't.table_number';
    const safeDirection = (order?.toLowerCase() === 'desc') ? 'DESC' : 'ASC';
    const orderClause = `${safeSort} ${safeDirection}`;
    const legacySort = safeSort === 't.table_number' ? 't.code' : safeSort;
    const legacyOrderClause = `${legacySort} ${safeDirection}`;

    let cafeWhere = 'WHERE 1=1';
    const cafeParams: (string | number)[] = [];
    if (tenantId !== '*') {
      cafeWhere += " AND COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default') = ?";
      cafeParams.push(tenantId);
    }
    if (search) {
      cafeWhere += ' AND (t.name LIKE ? OR COALESCE(t.code, CAST(t.table_number AS TEXT)) LIKE ?)';
      cafeParams.push(`%${search}%`, `%${search}%`);
    }
    if (zoneId) {
      cafeWhere += ' AND (t.zone_id = ? OR LOWER(t.zone) = LOWER(?))';
      cafeParams.push(zoneId, zoneId);
    }
    if (status) {
      cafeWhere += ' AND LOWER(t.status) = LOWER(?)';
      cafeParams.push(status);
    }
    if (capacity) {
      cafeWhere += ' AND COALESCE(t.capacity, t.seats, 2) >= ?';
      cafeParams.push(Number(capacity));
    }
    if (locationId) {
      cafeWhere += ' AND t.location_id = ?';
      cafeParams.push(locationId);
    }

    let total = 0;
    let tableRows: any[] = [];
    try {
      const countResult = (await db.prepare(
        `SELECT COUNT(*) as total FROM cafe_tables t ${cafeWhere}`
      ).bind(...cafeParams).first()) as { total: number } | null;
      total = countResult?.total || 0;

      let rows: { results: any[] };
      try {
        rows = (await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id AND COALESCE(NULLIF(TRIM(z.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default')
           ${cafeWhere}
           ORDER BY ${orderClause}
           LIMIT ? OFFSET ?`
        ).bind(...cafeParams, limit, offset).all()) as { results: any[] };
      } catch {
        rows = (await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id
           ${cafeWhere}
           ORDER BY ${orderClause}
           LIMIT ? OFFSET ?`
        ).bind(...cafeParams, limit, offset).all()) as { results: any[] };
      }
      tableRows = (rows.results || []).filter((r) => matchesTenantRow(r, tenantId));
    } catch {
      try {
        if (tenantId !== '*') {
          try {
            const tenantWhere = `${whereClause} AND COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default') = ?`;
            const tenantParams = [...params, tenantId];
            const countResult = (await db.prepare(
              `SELECT COUNT(*) as total FROM tables t ${tenantWhere}`
            ).bind(...tenantParams).first()) as { total: number } | null;
            total = countResult?.total || 0;

            const rows = (await db.prepare(
              `SELECT t.*, z.name as zone_name
               FROM tables t
               LEFT JOIN table_zones z ON t.zone_id = z.id
               ${tenantWhere}
               ORDER BY ${legacyOrderClause}
               LIMIT ? OFFSET ?`
            ).bind(...tenantParams, limit, offset).all()) as { results: any[] };
            const rawRows = rows.results || [];
            const filteredRows = rawRows.filter((r) => matchesTenantRow(r, tenantId));
            if (filteredRows.length !== rawRows.length) {
              total = filteredRows.length;
            }
            tableRows = filteredRows;
          } catch {
            const countResult = (await db.prepare(
              `SELECT COUNT(*) as total FROM tables t ${whereClause}`
            ).bind(...params).first()) as { total: number } | null;
            total = countResult?.total || 0;

            const rows = (await db.prepare(
              `SELECT t.*, z.name as zone_name
               FROM tables t
               LEFT JOIN table_zones z ON t.zone_id = z.id
               ${whereClause}
               ORDER BY ${legacyOrderClause}
               LIMIT ? OFFSET ?`
            ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
            const filteredRows = (rows.results || []).filter((r) => matchesTenantRow(r, tenantId));
            total = filteredRows.length;
            tableRows = filteredRows.slice(offset, offset + limit);
          }
        } else {
          const countResult = (await db.prepare(
            `SELECT COUNT(*) as total FROM tables t ${whereClause}`
          ).bind(...params).first()) as { total: number } | null;
          total = countResult?.total || 0;

          const rows = (await db.prepare(
            `SELECT t.*, z.name as zone_name
             FROM tables t
             LEFT JOIN table_zones z ON t.zone_id = z.id
             ${whereClause}
             ORDER BY ${legacyOrderClause}
             LIMIT ? OFFSET ?`
          ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
          tableRows = (rows.results || []).filter((r) => matchesTenantRow(r, tenantId));
        }
      } catch {
        let legacyWhere = 'WHERE 1=1';
        const legacyParams: (string | number)[] = [];
        if (search) {
          legacyWhere += ' AND (t.name LIKE ? OR CAST(t.table_number AS TEXT) LIKE ?)';
          legacyParams.push(`%${search}%`, `%${search}%`);
        }
        if (zoneId) {
          legacyWhere += ' AND t.zone = ?';
          legacyParams.push(zoneId);
        }
        if (status) {
          legacyWhere += ' AND LOWER(t.status) = LOWER(?)';
          legacyParams.push(status);
        }
        if (capacity) {
          legacyWhere += ' AND t.capacity >= ?';
          legacyParams.push(Number(capacity));
        }
        if (tenantId !== '*') {
          try {
            const tenantLegacyWhere = `${legacyWhere} AND COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default') = ?`;
            const tenantLegacyParams = [...legacyParams, tenantId];
            const countResult = (await db.prepare(
              `SELECT COUNT(*) as total FROM cafe_tables t ${tenantLegacyWhere}`
            ).bind(...tenantLegacyParams).first()) as { total: number } | null;
            total = countResult?.total || 0;

            const rows = (await db.prepare(
              `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
               FROM cafe_tables t
               ${tenantLegacyWhere}
               ORDER BY t.table_number ${safeDirection}
               LIMIT ? OFFSET ?`
            ).bind(...tenantLegacyParams, limit, offset).all()) as { results: any[] };
            const rawRows = rows.results || [];
            const filteredRows = rawRows.filter((r) => matchesTenantRow(r, tenantId));
            if (filteredRows.length !== rawRows.length) {
              total = filteredRows.length;
            }
            tableRows = filteredRows;
          } catch {
            const countResult = (await db.prepare(
              `SELECT COUNT(*) as total FROM cafe_tables t ${legacyWhere}`
            ).bind(...legacyParams).first()) as { total: number } | null;
            total = countResult?.total || 0;

            const rows = (await db.prepare(
              `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
               FROM cafe_tables t
               ${legacyWhere}
               ORDER BY t.table_number ${safeDirection}
               LIMIT ? OFFSET ?`
            ).bind(...legacyParams, fetchLimit, fetchOffset).all()) as { results: any[] };
            const filteredRows = (rows.results || []).filter((r) => matchesTenantRow(r, tenantId));
            total = filteredRows.length;
            tableRows = filteredRows.slice(offset, offset + limit);
          }
        } else {
          const countResult = (await db.prepare(
            `SELECT COUNT(*) as total FROM cafe_tables t ${legacyWhere}`
          ).bind(...legacyParams).first()) as { total: number } | null;
          total = countResult?.total || 0;

          const rows = (await db.prepare(
            `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
             FROM cafe_tables t
             ${legacyWhere}
             ORDER BY t.table_number ${safeDirection}
             LIMIT ? OFFSET ?`
          ).bind(...legacyParams, fetchLimit, fetchOffset).all()) as { results: any[] };
          tableRows = (rows.results || []).filter((r) => matchesTenantRow(r, tenantId));
        }
      }
    }

    const tables = tableRows.map(formatTable);

    return c.json({
      success: true,
      data: { tables, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } },
    });
  });

  // GET /api/tables/:id - Get table by ID
  app.openapi(TableRoutes.get as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'read');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    const { id } = c.req.valid('param');

    let row: any = null;
    try {
      try {
        row = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id AND COALESCE(NULLIF(TRIM(z.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default')
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        row = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      }
    } catch {
      try {
        row = await db.prepare(
          `SELECT t.*, z.name as zone_name
           FROM tables t
           LEFT JOIN table_zones z ON t.zone_id = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        row = await db.prepare(
          `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
           FROM cafe_tables t
           WHERE t.id = ?`
        ).bind(id).first();
      }
    }

    if (!row || !matchesTenantRow(row, tenantId)) {
      return c.json({ success: false, error: 'Table not found' }, 404);
    }

    return c.json({
      success: true,
      data: formatTable(row),
    });
  });

  // POST /api/tables - Create table
  // POST /api/tables - Create table
  app.openapi(TableRoutes.create as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'write');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    const body = c.req.valid('json');
    let writeTenant = tenantId === '*' ? 'default' : tenantId;
    if (tenantId === '*') {
      if (body.zoneId) {
        const zoneRow = await db.prepare('SELECT tenant_id FROM table_zones WHERE id = ?').bind(body.zoneId).first<{ tenant_id?: string | null }>().catch(() => null);
        const zt = String(zoneRow?.tenant_id ?? '').trim();
        if (zt && zt !== '*' && zt.toLowerCase() !== 'hq') {
          writeTenant = zt;
        }
      }
      if (writeTenant === 'default' && body.locationId) {
        const locRow = await db.prepare('SELECT tenant_id FROM locations WHERE id = ?').bind(body.locationId).first<{ tenant_id?: string | null }>().catch(() => null);
        const lt = String(locRow?.tenant_id ?? '').trim();
        if (lt && lt !== '*' && lt.toLowerCase() !== 'hq') {
          writeTenant = lt;
        } else if (String(body.locationId).trim() && String(body.locationId).trim() !== '*' && String(body.locationId).trim().toLowerCase() !== 'hq') {
          writeTenant = String(body.locationId).trim();
        }
      }
      if (writeTenant === 'default') {
        writeTenant = resolvePilotStore(c.env) || 'default';
      }
    }
    const user = c.get('user');
    if (user?.role && !['owner', 'admin', 'manager', 'supervisor'].includes(user.role)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const tableLimitCheck = await assertTenantResourceLimit(db, writeTenant, 'tables');
    if (!tableLimitCheck.allowed) {
      return c.json(
        {
          success: false,
          code: tableLimitCheck.code,
          error: tableLimitCheck.message,
          limit: tableLimitCheck.limit,
          currentUsage: tableLimitCheck.currentUsage,
        },
        tableLimitCheck.status || 402
      );
    }
    const now = new Date().toISOString();

    const id = crypto.randomUUID();

    if (body.locationId !== undefined && !(await isAllowedLocationForTenant(db, body.locationId, tenantId))) {
      return c.json({ success: false, error: 'Invalid location for tenant' }, 403);
    }
    const effectiveLocationId = body.locationId || writeTenant;

    // Check code uniqueness within tenant + location
    let existing: unknown = null;
    try {
      const candidates = await db.prepare('SELECT * FROM cafe_tables WHERE code = ? AND COALESCE(location_id, \'default\') = COALESCE(?, \'default\')').bind(body.code, effectiveLocationId).all();
      existing = (candidates.results || []).find((r: any) => matchesTenantRow(r, writeTenant)) ?? null;
    } catch {
      try {
        const candidates = await db.prepare('SELECT * FROM tables WHERE code = ? AND COALESCE(location_id, \'default\') = COALESCE(?, \'default\')').bind(body.code, effectiveLocationId).all();
        existing = (candidates.results || []).find((r: any) => matchesTenantRow(r, writeTenant)) ?? null;
      } catch {
        const tableNum = parseInt(String(body.code).replace(/\D/g, ''), 10) || 0;
        const candidates = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ? OR name = ?').bind(tableNum, body.name || body.code).all().catch(() => ({ results: [] }));
        existing = (candidates.results || []).find((r: any) => matchesTenantRow(r, writeTenant)) ?? null;
      }
    }
    if (existing) {
      return c.json({ success: false, error: 'Table code already exists in this location' }, 409);
    }

    const posX = body.position?.x ?? body.x ?? 0;
    const posY = body.position?.y ?? body.y ?? 0;
    const dimW = body.dimensions?.width ?? body.width ?? 80;
    const dimH = body.dimensions?.height ?? body.height ?? 80;
    const dimR = body.dimensions?.rotation ?? body.rotation ?? 0;
    const tableName = body.name ?? body.code;
    let tableNum = parseInt(String(body.code).replace(/\D/g, ''), 10) || Math.floor(Date.now() % 100000);
    let numTakenRows: Record<string, unknown>[] = [];
    try {
      const res = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ?').bind(tableNum).all<Record<string, unknown>>();
      numTakenRows = res.results || [];
    } catch {
      numTakenRows = [];
    }
    if (numTakenRows.length === 0) {
      const single = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ?').bind(tableNum).first<Record<string, unknown>>().catch(() => null);
      if (single) numTakenRows = [single];
    }
    const numTakenInTenant = numTakenRows.some((r) => matchesTenantRow(r, writeTenant));
    if (numTakenInTenant) {
      let tenantTableNums: Record<string, unknown>[] = [];
      try {
        const res = await db.prepare('SELECT table_number, tenant_id FROM cafe_tables').all<Record<string, unknown>>();
        tenantTableNums = (res.results || []).filter((r) => matchesTenantRow(r, writeTenant));
      } catch {
        tenantTableNums = [];
      }
      if (tenantTableNums.length > 0) {
        const maxTenantNum = tenantTableNums.reduce((max, r) => {
          const n = Number(r.table_number) || 0;
          return n > max ? n : max;
        }, 0);
        tableNum = maxTenantNum + 1;
      } else {
        const nextNumRow = await db.prepare('SELECT COALESCE(MAX(table_number), 0) + 1 as next_num FROM cafe_tables').first<{ next_num: number }>().catch(() => null);
        tableNum = nextNumRow?.next_num ?? Math.floor(Date.now() % 100000);
      }
    }

    try {
      await db.prepare(
        `INSERT INTO cafe_tables (id, table_number, code, name, capacity, zone, zone_id, status, position_x, position_y, width, height, rotation, is_active, location_id, qr_code, metadata, tenant_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        tableNum,
        body.code,
        tableName,
        body.capacity || 4,
        body.zoneId || 'indoor',
        body.zoneId || 'indoor',
        body.status || 'available',
        posX,
        posY,
        dimW,
        dimH,
        dimR,
        body.isActive !== false ? 1 : 0,
        effectiveLocationId,
        body.qrCode || null,
        JSON.stringify(body.metadata || {}),
        writeTenant,
        now
      ).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO cafe_tables (id, table_number, code, name, capacity, zone, zone_id, status, position_x, position_y, width, height, rotation, is_active, location_id, qr_code, metadata, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          tableNum,
          body.code,
          tableName,
          body.capacity || 4,
          body.zoneId || 'indoor',
          body.zoneId || 'indoor',
          body.status || 'available',
          posX,
          posY,
          dimW,
          dimH,
          dimR,
          body.isActive !== false ? 1 : 0,
          effectiveLocationId,
          body.qrCode || null,
          JSON.stringify(body.metadata || {}),
          now
        ).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO tables (id, code, name, zone_id, capacity, status, position_x, position_y, width, height, rotation, is_active, location_id, metadata, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            id,
            body.code,
            tableName,
            body.zoneId || null,
            body.capacity || 4,
            body.status || 'available',
            posX,
            posY,
            dimW,
            dimH,
            dimR,
            body.isActive !== false ? 1 : 0,
            effectiveLocationId,
            JSON.stringify(body.metadata || {}),
            now,
            now
          ).run();
        } catch {
          await db.prepare(
            `INSERT INTO cafe_tables (id, table_number, name, capacity, zone, status, qr_code)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            id,
            tableNum,
            tableName,
            body.capacity || 4,
            body.zoneId || 'indoor',
            body.status || 'available',
            body.qrCode || null
          ).run();
        }
      }
    }

    // Audit log
    await writeTableAuditLog(db, user.id, 'table_create', 'table', id, JSON.stringify(body), now, writeTenant);

    let created: any = null;
    try {
      try {
        created = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id AND COALESCE(NULLIF(TRIM(z.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default')
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        created = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      }
    } catch {
      try {
        created = await db.prepare(
          `SELECT t.*, z.name as zone_name
           FROM tables t
           LEFT JOIN table_zones z ON t.zone_id = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        created = await db.prepare(
          `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
           FROM cafe_tables t
           WHERE t.id = ?`
        ).bind(id).first();
      }
    }

    return c.json({
      success: true,
      data: formatTable(created!),
    }, 201);
  });

  // PATCH /api/tables/:id - Update table
  app.openapi(TableRoutes.update as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'write');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const user = c.get('user');
    const hasStructuralUpdate = [
      'code',
      'name',
      'zoneId',
      'capacity',
      'position',
      'x',
      'y',
      'dimensions',
      'width',
      'height',
      'rotation',
      'isActive',
      'locationId',
      'metadata',
    ].some((field) => body[field] !== undefined);
    if (hasStructuralUpdate && user?.role && !['owner', 'admin', 'manager', 'supervisor'].includes(user.role)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const now = new Date().toISOString();

    let existing: any = null;
    try {
      existing = await db.prepare('SELECT *, COALESCE(zone_id, zone) as zone_id, COALESCE(code, CAST(table_number AS TEXT)) as code FROM cafe_tables WHERE id = ?').bind(id).first();
    } catch {
      try {
        existing = await db.prepare('SELECT * FROM tables WHERE id = ?').bind(id).first();
      } catch {
        existing = await db.prepare('SELECT *, zone as zone_id, CAST(table_number AS TEXT) as code FROM cafe_tables WHERE id = ?').bind(id).first();
      }
    }
    if (!existing || !matchesTenantRow(existing, tenantId)) {
      return c.json({ success: false, error: 'Table not found' }, 404);
    }

    if (body.locationId !== undefined && !(await isAllowedLocationForTenant(db, body.locationId, tenantId))) {
      return c.json({ success: false, error: 'Invalid location for tenant' }, 403);
    }

    // Check code uniqueness if code is being changed
    if (body.code && body.code !== existing.code) {
      let codeExists: unknown = null;
      try {
        const candidates = await db.prepare('SELECT * FROM cafe_tables WHERE code = ? AND COALESCE(location_id, \'default\') = COALESCE(?, \'default\') AND id != ?').bind(body.code, body.locationId || existing.location_id || 'default', id).all();
        codeExists = (candidates.results || []).find((r: any) => matchesTenantRow(r, tenantId)) ?? null;
      } catch {
        try {
          const candidates = await db.prepare('SELECT * FROM tables WHERE code = ? AND COALESCE(location_id, \'default\') = COALESCE(?, \'default\') AND id != ?').bind(body.code, body.locationId || existing.location_id || 'default', id).all();
          codeExists = (candidates.results || []).find((r: any) => matchesTenantRow(r, tenantId)) ?? null;
        } catch {
          const tableNum = parseInt(String(body.code).replace(/\D/g, ''), 10) || 0;
          const candidates = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ? AND id != ?').bind(tableNum, id).all().catch(() => ({ results: [] }));
          codeExists = (candidates.results || []).find((r: any) => matchesTenantRow(r, tenantId)) ?? null;
        }
      }
      if (codeExists) {
        return c.json({ success: false, error: 'Table code already exists in this location' }, 409);
      }
    }

    const updates: string[] = [];
    const params: (string | number | null)[] = [];
    const cafeUpdates: string[] = [];
    const cafeParams: (string | number | null)[] = [];

    let canUpdateTableNum: number | null = null;
    if (body.code !== undefined) {
      updates.push('code = ?');
      params.push(body.code);
      const tableNum = parseInt(String(body.code).replace(/\D/g, ''), 10);
      if (!Number.isNaN(tableNum)) {
        const effectiveTenant =
          existing.tenant_id &&
          String(existing.tenant_id).trim() &&
          String(existing.tenant_id).trim() !== '*' &&
          String(existing.tenant_id).trim().toLowerCase() !== 'hq'
            ? String(existing.tenant_id).trim()
            : tenantId === '*'
              ? 'default'
              : tenantId;
        let collisionRows: Record<string, unknown>[] = [];
        try {
          const res = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ? AND id != ?').bind(tableNum, id).all<Record<string, unknown>>();
          collisionRows = res.results || [];
        } catch {
          collisionRows = [];
        }
        if (collisionRows.length === 0) {
          const single = await db.prepare('SELECT * FROM cafe_tables WHERE table_number = ? AND id != ?').bind(tableNum, id).first<Record<string, unknown>>().catch(() => null);
          if (single) collisionRows = [single];
        }
        const numCollision = collisionRows.some((r) => matchesTenantRow(r, effectiveTenant));
        if (!numCollision) {
          canUpdateTableNum = tableNum;
          cafeUpdates.push('table_number = ?');
          cafeParams.push(tableNum);
        }
      }
    }
    if (body.name !== undefined) {
      updates.push('name = ?');
      params.push(body.name);
      cafeUpdates.push('name = ?');
      cafeParams.push(body.name);
    }
    if (body.zoneId !== undefined) {
      updates.push('zone_id = ?');
      params.push(body.zoneId);
      cafeUpdates.push('zone = ?');
      cafeParams.push(body.zoneId);
    }
    if (body.capacity !== undefined) {
      updates.push('capacity = ?');
      params.push(body.capacity);
      cafeUpdates.push('capacity = ?');
      cafeParams.push(body.capacity);
    }
    if (body.status !== undefined) {
      updates.push('status = ?');
      params.push(body.status);
      cafeUpdates.push('status = ?');
      cafeParams.push(body.status);
    }
    const updX = body.position?.x ?? body.x;
    const updY = body.position?.y ?? body.y;
    const updW = body.dimensions?.width ?? body.width;
    const updH = body.dimensions?.height ?? body.height;
    const updR = body.dimensions?.rotation ?? body.rotation;
    if (updX !== undefined) { updates.push('position_x = ?'); params.push(updX); }
    if (updY !== undefined) { updates.push('position_y = ?'); params.push(updY); }
    if (updW !== undefined) { updates.push('width = ?'); params.push(updW); }
    if (updH !== undefined) { updates.push('height = ?'); params.push(updH); }
    if (updR !== undefined) { updates.push('rotation = ?'); params.push(updR); }
    if (body.isActive !== undefined) { updates.push('is_active = ?'); params.push(body.isActive ? 1 : 0); }
    if (body.locationId !== undefined) { updates.push('location_id = ?'); params.push(body.locationId); }
    if (body.metadata !== undefined) { updates.push('metadata = ?'); params.push(JSON.stringify(body.metadata)); }

    updates.push('updated_at = ?');
    params.push(now);
    params.push(id);

    const effectiveTableTenant = tenantId === '*'
      ? ((typeof existing.tenant_id === 'string' && existing.tenant_id.trim() && existing.tenant_id.trim() !== '*' && existing.tenant_id.trim().toLowerCase() !== 'hq') ? existing.tenant_id.trim() : 'default')
      : tenantId;

    const isReleasingToAvailable = body.status !== undefined && String(body.status).trim().toLowerCase() === 'available';
    if (
      isReleasingToAvailable &&
      (await hasUnpaidActiveOrdersOnTable(db, id, effectiveTableTenant, {
        current_session_id: existing.current_session_id as string | null | undefined,
        table_number: existing.table_number as string | number | null | undefined,
      }))
    ) {
      return c.json({ success: false, error: 'Cannot release table with unpaid active orders' }, 409);
    }

    if (updates.length > 1) {
      const fullCafeUpdates = [...updates];
      const fullCafeParams = [...params];
      if (body.zoneId !== undefined) {
        fullCafeUpdates.unshift('zone = ?');
        fullCafeParams.unshift(body.zoneId);
      }
      if (canUpdateTableNum !== null) {
        fullCafeUpdates.unshift('table_number = ?');
        fullCafeParams.unshift(canUpdateTableNum);
      }
      try {
        if (effectiveTableTenant !== '*') {
          try {
            await db.prepare(
              `UPDATE cafe_tables SET ${fullCafeUpdates.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            ).bind(...fullCafeParams, effectiveTableTenant).run();
          } catch {
            await db.prepare(`UPDATE cafe_tables SET ${fullCafeUpdates.join(', ')} WHERE id = ?`).bind(...fullCafeParams).run();
          }
        } else {
          await db.prepare(`UPDATE cafe_tables SET ${fullCafeUpdates.join(', ')} WHERE id = ?`).bind(...fullCafeParams).run();
        }
      } catch {
        try {
          if (effectiveTableTenant !== '*') {
            try {
              await db.prepare(
                `UPDATE tables SET ${updates.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
              ).bind(...params, effectiveTableTenant).run();
            } catch {
              await db.prepare(`UPDATE tables SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
            }
          } else {
            await db.prepare(`UPDATE tables SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
          }
        } catch {
          if (cafeUpdates.length > 0) {
            if (effectiveTableTenant !== '*') {
              try {
                await db.prepare(
                  `UPDATE cafe_tables SET ${cafeUpdates.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
                ).bind(...cafeParams, id, effectiveTableTenant).run();
              } catch {
                await db.prepare(`UPDATE cafe_tables SET ${cafeUpdates.join(', ')} WHERE id = ?`).bind(...cafeParams, id).run();
              }
            } else {
              await db.prepare(`UPDATE cafe_tables SET ${cafeUpdates.join(', ')} WHERE id = ?`).bind(...cafeParams, id).run();
            }
          }
        }
      }
    }

    if (isReleasingToAvailable) {
      await releaseTableSessionsAndOrder(db, id, effectiveTableTenant, now);
    }

    // Audit log
    await writeTableAuditLog(db, user.id, 'table_update', 'table', id, JSON.stringify(body), now, effectiveTableTenant);

    let updated: any = null;
    try {
      try {
        updated = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id AND COALESCE(NULLIF(TRIM(z.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(t.tenant_id), ''), 'default')
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        updated = await db.prepare(
          `SELECT t.*, COALESCE(t.zone_id, t.zone) as zone_id, COALESCE(z.name, t.zone) as zone_name, COALESCE(t.code, CAST(t.table_number AS TEXT)) as code, COALESCE(t.is_active, 1) as is_active
           FROM cafe_tables t
           LEFT JOIN table_zones z ON COALESCE(t.zone_id, LOWER(t.zone)) = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      }
    } catch {
      try {
        updated = await db.prepare(
          `SELECT t.*, z.name as zone_name
           FROM tables t
           LEFT JOIN table_zones z ON t.zone_id = z.id
           WHERE t.id = ?`
        ).bind(id).first();
      } catch {
        updated = await db.prepare(
          `SELECT t.*, t.zone as zone_id, t.zone as zone_name, CAST(t.table_number AS TEXT) as code, 1 as is_active
           FROM cafe_tables t
           WHERE t.id = ?`
        ).bind(id).first();
      }
    }

    return c.json({
      success: true,
      data: formatTable(updated!),
    });
  });

  // DELETE /api/tables/:id - Delete table
  app.openapi(TableRoutes.delete as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'write');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    const { id } = c.req.valid('param');
    const user = c.get('user');
    if (user?.role && !['owner', 'admin', 'manager', 'supervisor'].includes(user.role)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const now = new Date().toISOString();

    let existing: any = null;
    try {
      existing = await db.prepare('SELECT *, COALESCE(code, CAST(table_number AS TEXT)) as code FROM cafe_tables WHERE id = ?').bind(id).first();
    } catch {
      try {
        existing = await db.prepare('SELECT * FROM tables WHERE id = ?').bind(id).first();
      } catch {
        existing = await db.prepare('SELECT *, CAST(table_number AS TEXT) as code FROM cafe_tables WHERE id = ?').bind(id).first();
      }
    }
    if (!existing || !matchesTenantRow(existing, tenantId)) {
      return c.json({ success: false, error: 'Table not found' }, 404);
    }

    if (existing.status && String(existing.status).toLowerCase() === 'occupied') {
      return c.json({ success: false, error: 'Cannot delete occupied table' }, 409);
    }
    let sessions: { count: number } | null = null;
    try {
      sessions = (await db.prepare(
        "SELECT COUNT(*) as count FROM table_sessions WHERE table_id = ? AND status IN ('active', 'occupied', 'seated', 'ordering', 'paying', 'paid') AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
      ).bind(id, tenantId, tenantId).first()) as { count: number } | null;
    } catch {
      try {
        sessions = (await db.prepare(
          "SELECT COUNT(*) as count FROM table_sessions WHERE table_id = ? AND status IN ('active', 'occupied', 'seated', 'ordering', 'paying', 'paid')"
        ).bind(id).first()) as { count: number } | null;
      } catch {
        sessions = null;
      }
    }
    if (sessions && sessions.count > 0) {
      return c.json({ success: false, error: 'Cannot delete table with active sessions' }, 409);
    }

    // Check for orders
    let orders: { count: number } | null = null;
    try {
      orders = (await db.prepare(
        "SELECT COUNT(*) as count FROM orders WHERE table_id = ? AND status NOT IN ('completed', 'cancelled') AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"
      ).bind(id, tenantId, tenantId).first()) as { count: number } | null;
    } catch {
      try {
        orders = (await db.prepare(
          "SELECT COUNT(*) as count FROM orders WHERE table_id = ? AND status NOT IN ('completed', 'cancelled')"
        ).bind(id).first()) as { count: number } | null;
      } catch {
        orders = null;
      }
    }
    if (orders && orders.count > 0) {
      return c.json({ success: false, error: 'Cannot delete table with active orders' }, 409);
    }

    const effectiveTableTenant = tenantId === '*'
      ? ((typeof existing.tenant_id === 'string' && existing.tenant_id.trim() && existing.tenant_id.trim() !== '*' && existing.tenant_id.trim().toLowerCase() !== 'hq') ? existing.tenant_id.trim() : 'default')
      : tenantId;

    try {
      if (effectiveTableTenant !== '*') {
        try {
          await db.prepare(
            "DELETE FROM cafe_tables WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(id, effectiveTableTenant).run();
        } catch {
          await db.prepare('DELETE FROM cafe_tables WHERE id = ?').bind(id).run();
        }
      } else {
        await db.prepare('DELETE FROM cafe_tables WHERE id = ?').bind(id).run();
      }
    } catch {
      if (effectiveTableTenant !== '*') {
        try {
          await db.prepare(
            "DELETE FROM tables WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
          ).bind(id, effectiveTableTenant).run();
        } catch {
          await db.prepare('DELETE FROM tables WHERE id = ?').bind(id).run();
        }
      } else {
        await db.prepare('DELETE FROM tables WHERE id = ?').bind(id).run();
      }
    }

    // Audit log
    await writeTableAuditLog(db, user.id, 'table_delete', 'table', id, JSON.stringify({ name: existing.name, code: existing.code }), now, effectiveTableTenant);

    return c.json({ success: true, data: { success: true } });
  });

  registerTableBulkStatusHandler(app);
}

export function registerTableBulkStatusHandler(app: OpenAPIHono<{ Bindings: Env }>) {
  // POST /api/tables/bulk-status - Bulk update table status
  app.openapi(TableRoutes.bulkStatus as any, async (c: any) => {
    const tenantCheck = resolveOpenApiTablesTenant(c, 'write');
    if (!tenantCheck.ok) return tenantCheck.response;
    const db = getDatabase(c);
    const tenantId = tenantCheck.tenantId;
    const body = c.req.valid('json');
    const user = c.get('user');
    if (user?.role && !['owner', 'admin', 'manager', 'supervisor'].includes(user.role)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const now = new Date().toISOString();

    const { tableIds, status } = body;

    if (!tableIds?.length) {
      return c.json({ success: false, error: 'No table IDs provided' }, 400);
    }

    const matchedTenants = new Set<string>();
    const tableRowTenants = new Map<string, string>();
    const isBulkReleasingToAvailable = String(status ?? '').trim().toLowerCase() === 'available';
    for (const tableId of tableIds) {
      let existingRow: Record<string, unknown> | null = null;
      try {
        existingRow = await db.prepare('SELECT * FROM cafe_tables WHERE id = ?').bind(tableId).first();
      } catch {
        existingRow = null;
      }
      if (!existingRow) {
        existingRow = await db.prepare('SELECT * FROM tables WHERE id = ?').bind(tableId).first().catch(() => null);
      }
      if (tenantId !== '*' && (!existingRow || !matchesTenantRow(existingRow, tenantId))) {
        return c.json({ success: false, error: 'Table not found' }, 404);
      }
      let rowTenant = tenantId === '*' ? 'default' : tenantId;
      if (existingRow && 'tenant_id' in existingRow && existingRow.tenant_id !== undefined && existingRow.tenant_id !== null) {
        const rawT = String(existingRow.tenant_id).trim();
        if (rawT && rawT !== '*' && rawT.toLowerCase() !== 'hq') {
          matchedTenants.add(rawT);
          rowTenant = rawT;
        }
      }
      tableRowTenants.set(tableId, rowTenant);
      if (
        isBulkReleasingToAvailable &&
        (await hasUnpaidActiveOrdersOnTable(db, tableId, rowTenant, {
          current_session_id: existingRow?.current_session_id as string | null | undefined,
          table_number: existingRow?.table_number as string | number | null | undefined,
        }))
      ) {
        return c.json({ success: false, error: 'Cannot release table with unpaid active orders' }, 409);
      }
    }

    for (const tableId of tableIds) {
      try {
        if (tenantId !== '*') {
          try {
            await db.prepare(
              "UPDATE cafe_tables SET status = ?, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
            ).bind(status, now, tableId, tenantId).run();
          } catch {
            await db.prepare(
              'UPDATE cafe_tables SET status = ?, updated_at = ? WHERE id = ?'
            ).bind(status, now, tableId).run();
          }
        } else {
          await db.prepare(
            'UPDATE cafe_tables SET status = ?, updated_at = ? WHERE id = ?'
          ).bind(status, now, tableId).run();
        }
      } catch {
        try {
          if (tenantId !== '*') {
            try {
              await db.prepare(
                "UPDATE tables SET status = ?, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
              ).bind(status, now, tableId, tenantId).run();
            } catch {
              await db.prepare(
                'UPDATE tables SET status = ?, updated_at = ? WHERE id = ?'
              ).bind(status, now, tableId).run();
            }
          } else {
            await db.prepare(
              'UPDATE tables SET status = ?, updated_at = ? WHERE id = ?'
            ).bind(status, now, tableId).run();
          }
        } catch {
          if (tenantId !== '*') {
            try {
              await db.prepare(
                "UPDATE cafe_tables SET status = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
              ).bind(status, tableId, tenantId).run();
            } catch {
              await db.prepare(
                'UPDATE cafe_tables SET status = ? WHERE id = ?'
              ).bind(status, tableId).run();
            }
          } else {
            await db.prepare(
              'UPDATE cafe_tables SET status = ? WHERE id = ?'
            ).bind(status, tableId).run();
          }
        }
      }
      if (isBulkReleasingToAvailable) {
        await releaseTableSessionsAndOrder(db, tableId, tableRowTenants.get(tableId) || (tenantId === '*' ? 'default' : tenantId), now);
      }
    }

    // Audit log
    const effectiveBulkTenant = tenantId === '*'
      ? (matchedTenants.size === 1 ? Array.from(matchedTenants)[0] : 'default')
      : tenantId;
    await writeTableAuditLog(db, user.id, 'table_bulk_status', 'table', 'multiple', JSON.stringify({ tableIds, status }), now, effectiveBulkTenant);

    return c.json({ success: true, data: { success: true, updated: tableIds.length } });
  });
}
