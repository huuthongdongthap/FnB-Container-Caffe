import { Hono } from 'hono';
import { z } from 'zod';
import { optionalAuth, requireAuth } from 'worker/src/middleware/auth';
import { getTenantId, matchesTenantRow, resolvePublicTenantId } from 'worker/src/middleware/tenant';

function resolveRequestTenantId(c: any): string {
  const user = c.get?.('user') as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  const reqTenant = (
    c.req?.query?.('tenant_id') ||
    c.req?.query?.('tenantId') ||
    c.req?.query?.('store_id') ||
    c.req?.query?.('storeId') ||
    c.req?.header?.('X-Tenant-ID') ||
    c.req?.header?.('x-tenant-id') ||
    c.req?.header?.('X-Store-ID') ||
    c.req?.header?.('x-store-id') ||
    ''
  ).trim();
  if (user) {
    const rawUserTenant = user.tenantId ?? user.tenant_id;
    const userTenant = rawUserTenant !== undefined && rawUserTenant !== null ? String(rawUserTenant).trim() : '';
    const role = String(user.role || '').trim().toLowerCase();
    const isHqAdmin = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
    if (isHqAdmin) {
      if (reqTenant && reqTenant.toLowerCase() !== 'hq') return reqTenant;
      const ctxTenant = typeof c.get?.('tenantId') === 'string' ? String(c.get('tenantId')).trim() : '';
      return ctxTenant && ctxTenant.toLowerCase() !== 'hq' ? ctxTenant : '*';
    }
    return getTenantId(c).trim() || 'default';
  }
  return resolvePublicTenantId(c).trim() || 'default';
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isValidTimeHHMM(timeStr: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(timeStr);
  if (!m) return false;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

function normalizePhoneForMatch(phone: string): string {
  const digits = String(phone || '').replace(/[\s\-().]/g, '');
  if (digits.startsWith('+84')) return `0${digits.slice(3)}`;
  if (digits.startsWith('84') && digits.length >= 10) return `0${digits.slice(2)}`;
  return digits;
}

function isValidReservationPhone(phone: string): boolean {
  const cleaned = String(phone || '').trim().replace(/[\s\-().]/g, '');
  return /^\+?\d{8,15}$/.test(cleaned);
}

const reservationSchema = z.object({
  table_id: z.string().trim().min(1),
  customer_name: z.string().trim().min(1, 'Tên khách không được để trống').max(100),
  customer_phone: z.string().trim().min(8).max(20).refine(isValidReservationPhone, 'Số điện thoại không hợp lệ'),
  guest_count: z.number().int().min(1).max(200).optional(),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ (YYYY-MM-DD)').refine(isValidCalendarDate, 'Ngày không tồn tại'),
  time: z.string().trim().regex(/^\d{2}:\d{2}$/, 'Giờ không hợp lệ (HH:MM)').refine(isValidTimeHHMM, 'Giờ không hợp lệ (00:00–23:59)'),
  notes: z.string().max(500).optional(),
});

function getTodayVN(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
}

function getNowVNMinutes(): number {
  const vn = new Date(Date.now() + 7 * 3600_000);
  return vn.getUTCHours() * 60 + vn.getUTCMinutes();
}

function parseTimeToMinutes(timeStr: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

const RESERVATION_LOCK_WINDOW_MINUTES = 60;
const RESERVATION_DURATION_MINUTES = 90;

function isWithinReservationWindow(date: string, time: string): boolean {
  if (date !== getTodayVN()) return false;
  const rsvMin = parseTimeToMinutes(time);
  if (rsvMin === null) return false;
  const nowMin = getNowVNMinutes();
  return rsvMin - nowMin <= RESERVATION_LOCK_WINDOW_MINUTES && rsvMin >= nowMin - 30;
}

function isPastTimeToday(date: string, time: string): boolean {
  if (date !== getTodayVN()) return false;
  const rsvMin = parseTimeToMinutes(time);
  if (rsvMin === null) return false;
  return rsvMin < getNowVNMinutes() - 5;
}

function isSameReservationTime(a: string, b: string): boolean {
  const trimA = a.trim();
  const trimB = b.trim();
  if (trimA === trimB) return true;
  const minA = parseTimeToMinutes(trimA);
  const minB = parseTimeToMinutes(trimB);
  return minA !== null && minB !== null && minA === minB;
}

function isNoSuchColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column/i.test(msg);
}

const ACTIVE_SESSION_STATUS_SQL = "('active', 'ordering', 'paying', 'paid', 'occupied', 'seated')";

function buildReservationOverlapNotExists(
  dateCol: 'date' | 'reservation_date' | 'reserved_date',
  timeCol: 'time' | 'reservation_time' | 'reserved_time',
  hasTenantCol: boolean,
  excludeId?: string,
): {
  sql: string;
  bindArgs: (
    tableId: string,
    dateVal: string,
    timeVal: string,
    timeMin: number | null,
    tenantVal: string,
  ) => unknown[];
} {
  const selfClause = excludeId ? ' AND existing.id <> ?' : '';
  const tenantClause = hasTenantCol
    ? " AND COALESCE(NULLIF(TRIM(existing.tenant_id), ''), 'default') = ?"
    : '';
  const timeMatchClause =
    `existing.${timeCol} = ?` +
    ` OR (LENGTH(TRIM(COALESCE(existing.${timeCol}, ''))) >= 4 AND INSTR(existing.${timeCol}, ':') > 0` +
    ` AND ABS((CAST(SUBSTR(TRIM(existing.${timeCol}), 1, INSTR(TRIM(existing.${timeCol}), ':') - 1) AS INTEGER) * 60` +
    ` + CAST(SUBSTR(TRIM(existing.${timeCol}), INSTR(TRIM(existing.${timeCol}), ':') + 1, 2) AS INTEGER)) - ?) < ${RESERVATION_DURATION_MINUTES})`;
  const sql =
    `NOT EXISTS (` +
    `SELECT 1 FROM reservations existing` +
    ` WHERE existing.table_id = ?` +
    ` AND existing.${dateCol} = ?` +
    ` AND LOWER(COALESCE(existing.status, '')) IN ('confirmed', 'pending', 'approved', 'seated')` +
    selfClause +
    tenantClause +
    ` AND (${timeMatchClause})` +
    `)`;
  return {
    sql,
    bindArgs: (tableId, dateVal, timeVal, timeMin, tenantVal) => {
      const args: unknown[] = [tableId, dateVal];
      if (excludeId) args.push(excludeId);
      if (hasTenantCol) args.push(tenantVal);
      args.push(timeVal, timeMin ?? -99999);
      return args;
    },
  };
}

async function ensureActiveTableSession(
  db: D1Database,
  tableId: string,
  tenantId: string,
  guestCount = 2,
  reservationId?: string
): Promise<string | null> {
  const normTenant = tenantId && tenantId !== '*' && tenantId.toLowerCase() !== 'hq' ? tenantId : 'default';
  const findExistingSession = () =>
    db
      .prepare(
        `SELECT id FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1`
      )
      .bind(tableId, normTenant)
      .first<{ id?: string }>()
      .catch(() => null);
  try {
    const existing = await findExistingSession();
    let sessionId = existing?.id ? String(existing.id) : '';
    let sessionReady = Boolean(sessionId);
    if (!sessionId) {
      const rand = new Uint8Array(3);
      crypto.getRandomValues(rand);
      sessionId = `ts_${Date.now()}_${Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('')}`;
      const now = new Date().toISOString();
      const sessionNote = reservationId
        ? `reservation:${reservationId}`
        : Number.isFinite(guestCount) && guestCount > 0
          ? `party_size:${guestCount}`
          : null;
      const notExistsClause = `WHERE NOT EXISTS (SELECT 1 FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`;
      const insertVariants: Array<() => Promise<{ meta?: { changes?: number } }>> = [
        () =>
          db
            .prepare(
              `INSERT INTO table_sessions (id, table_id, status, notes, tenant_id, opened_at, started_at, created_at, updated_at) SELECT ?, ?, 'active', ?, ?, ?, ?, ?, ? ${notExistsClause}`
            )
            .bind(sessionId, tableId, sessionNote, normTenant, now, now, now, now, tableId, normTenant)
            .run(),
        () =>
          db
            .prepare(
              `INSERT INTO table_sessions (id, table_id, status, notes, tenant_id, started_at, created_at, updated_at) SELECT ?, ?, 'active', ?, ?, ?, ?, ? ${notExistsClause}`
            )
            .bind(sessionId, tableId, sessionNote, normTenant, now, now, now, tableId, normTenant)
            .run(),
        () =>
          db
            .prepare(
              `INSERT INTO table_sessions (id, table_id, status, tenant_id, started_at, created_at, updated_at) SELECT ?, ?, 'active', ?, ?, ?, ? ${notExistsClause}`
            )
            .bind(sessionId, tableId, normTenant, now, now, now, tableId, normTenant)
            .run(),
        () =>
          db
            .prepare(`INSERT INTO table_sessions (id, table_id, status, tenant_id) SELECT ?, ?, 'active', ? ${notExistsClause}`)
            .bind(sessionId, tableId, normTenant, tableId, normTenant)
            .run(),
      ];
      let insertResult: { meta?: { changes?: number } } | null = null;
      for (const attempt of insertVariants) {
        try {
          insertResult = await attempt();
          break;
        } catch {
          // Try narrower table_sessions schema variant
        }
      }
      if (!insertResult) {
        sessionReady = false;
        sessionId = '';
      } else if (insertResult.meta?.changes === 0) {
        const winner = await findExistingSession();
        sessionId = winner?.id ? String(winner.id) : '';
        sessionReady = Boolean(sessionId);
      } else {
        sessionReady = true;
      }
    }
    if (sessionReady && sessionId) {
      await db
        .prepare("UPDATE cafe_tables SET current_session_id = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(sessionId, tableId, normTenant)
        .run()
        .catch(() =>
          normTenant === 'default'
            ? db.prepare('UPDATE cafe_tables SET current_session_id = ? WHERE id = ?').bind(sessionId, tableId).run().catch(() => undefined)
            : undefined
        );
      return sessionId;
    }
    return null;
  } catch {
    return null;
  }
}

function zodErrorResponse(c: import('hono').Context, error: z.ZodError) {
  return c.json({ success: false, errors: error.issues.map(i => i.message) }, 400);
}

interface Env {
  AURA_DB: D1Database;
  AUTH_KV: {
    get: (key: string) => Promise<string | null>;
    put: (key: string, value: string, opts?: { expirationTtl?: number }) => Promise<void>;
  };
}

export const reservationsRouter = new Hono<{ Bindings: Env }>();

const INACTIVE_TABLE_STATUSES = new Set(['maintenance', 'outoforder', 'out_of_order', 'disabled', 'inactive']);

/** The partial unique slot index rejects a concurrent booking of the same table, date and time. */
function isSlotUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(msg);
}

function slotAlreadyBooked(c: { json: (body: unknown, status: 409) => Response }): Response {
  return c.json({ success: false, code: 'TABLE_SLOT_ALREADY_BOOKED', error: 'Table already reserved for this time slot' }, 409);
}
const ACTIVE_RESERVATION_STATUSES = new Set(['pending', 'confirmed', 'approved', 'seated']);
const TERMINAL_RESERVATION_STATUSES = new Set(['cancelled', 'completed', 'rejected', 'no_show']);
const ALL_RESERVATION_STATUSES = new Set([...ACTIVE_RESERVATION_STATUSES, ...TERMINAL_RESERVATION_STATUSES]);
const RESERVATION_STAFF_ROLES = ['staff', 'owner', 'manager', 'supervisor', 'admin', 'cashier', 'waiter'];

function verifyReservationStaffTenant(c: any): Response | null {
  const user = c.get?.('user') as { role?: string; tenantId?: string; tenant_id?: string } | undefined;
  if (!user) return null;
  const rawUserTenant = user.tenantId ?? user.tenant_id;
  const candidateOverrides = [
    c.req?.query?.('tenant_id'),
    c.req?.query?.('tenantId'),
    c.req?.query?.('store_id'),
    c.req?.query?.('storeId'),
    c.req?.header?.('X-Tenant-ID'),
    c.req?.header?.('x-tenant-id'),
    c.req?.header?.('X-Store-ID'),
    c.req?.header?.('x-store-id'),
  ]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  if (new Set(candidateOverrides).size > 1) {
    return c.json({ success: false, error: 'Cross-tenant reservation access denied' }, 403);
  }
  const reqTenant = candidateOverrides[0] || '';
  const ctxTenant = typeof c.get?.('tenantId') === 'string' ? c.get('tenantId').trim() : '';
  const userTenant =
    rawUserTenant !== undefined && rawUserTenant !== null && String(rawUserTenant).trim()
      ? String(rawUserTenant).trim()
      : (!reqTenant && ctxTenant && ctxTenant !== '*' ? ctxTenant : 'default');
  const role = String(user.role || '').trim().toLowerCase();
  const isHqAdmin = (role === 'owner' || role === 'admin') && (userTenant === '*' || userTenant.toLowerCase() === 'hq');
  if (isHqAdmin) return null;
  if (
    userTenant === '*' ||
    userTenant.toLowerCase() === 'hq' ||
    reqTenant === '*' ||
    reqTenant.toLowerCase() === 'hq' ||
    (reqTenant && reqTenant !== userTenant) ||
    (ctxTenant && ctxTenant !== '*' && ctxTenant.toLowerCase() !== 'hq' && ctxTenant !== userTenant) ||
    (!rawUserTenant && ctxTenant.toLowerCase() === 'hq')
  ) {
    return c.json({ success: false, error: 'Cross-tenant reservation access denied' }, 403);
  }
  return null;
}

function requireReservationStaff() {
  return async (c: any, next: () => Promise<void>) => {
    const existingUser = c.get?.('user');
    if (existingUser && typeof existingUser === 'object') {
      const role = String(existingUser.role || '').trim().toLowerCase();
      if (!RESERVATION_STAFF_ROLES.includes(role)) {
        return c.json({ success: false, error: 'Insufficient permissions' }, 403);
      }
      const tenantErr = verifyReservationStaffTenant(c);
      if (tenantErr) return tenantErr;
      return next();
    }
    const middleware = requireAuth(RESERVATION_STAFF_ROLES) as any;
    return middleware(c, async () => {
      const tenantErr = verifyReservationStaffTenant(c);
      if (tenantErr) {
        c.res = tenantErr;
        return;
      }
      await next();
    });
  };
}

function isBookableTableRow(row: Record<string, unknown> | null | undefined): boolean {
  if (!row) return false;
  if (row.is_active !== undefined && row.is_active !== null && (row.is_active === false || Number(row.is_active) === 0)) {
    return false;
  }
  const rawStatus = row.status !== undefined && row.status !== null ? String(row.status).trim().toLowerCase() : '';
  return !INACTIVE_TABLE_STATUSES.has(rawStatus);
}

async function checkRateLimit(c: { env: Env; req: { header: (n: string) => string | undefined } }, key: string, max = 5, windowSec = 3600): Promise<boolean> {
  const kv = c.env.AUTH_KV;
  if (!kv) return true;
  const rawCur = parseInt((await kv.get(key)) || '0', 10);
  const cur = Number.isFinite(rawCur) && rawCur >= 0 ? rawCur : 0;
  if (cur >= max) return false;
  await kv.put(key, String(cur + 1), { expirationTtl: windowSec });
  return true;
}

// GET /api/reservations/availability?date=YYYY-MM-DD&time=HH:MM
reservationsRouter.get('/availability', optionalAuth() as any, async (c) => {
  const tenantErr = verifyReservationStaffTenant(c);
  if (tenantErr) return tenantErr;
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const date = c.req.query('date');
  if (!date) {
    return c.json({ success: false, error: 'date is required (YYYY-MM-DD)' }, 400);
  }
  const time = c.req.query('time');

  const { results: rawTables } = await db.prepare(
    'SELECT * FROM cafe_tables ORDER BY zone ASC, table_number ASC'
  ).all<Record<string, unknown>>();
  const tables = (tenantId === '*'
    ? (rawTables || [])
    : (rawTables || []).filter((t) => matchesTenantRow(t, tenantId))
  ).filter((t) => isBookableTableRow(t));

  let rawReservations: Array<Record<string, unknown>> = [];
  try {
    const query = "SELECT table_id, time AS reservation_time, guest_count AS party_size, status, tenant_id FROM reservations WHERE date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated') AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)";
    const res = await db.prepare(query).bind(date, tenantId, tenantId).all<Record<string, unknown>>();
    rawReservations = res.results || [];
  } catch {
    try {
      const query = "SELECT table_id, reservation_time, party_size, status, tenant_id FROM reservations WHERE reservation_date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated') AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)";
      const res = await db.prepare(query).bind(date, tenantId, tenantId).all<Record<string, unknown>>();
      rawReservations = res.results || [];
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        try {
          const query = "SELECT * FROM reservations WHERE date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated')";
          const res = await db.prepare(query).bind(date).all<Record<string, unknown>>();
          rawReservations = res.results || [];
        } catch {
          const fallbackQuery = "SELECT *, reservation_time AS time FROM reservations WHERE reservation_date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated')";
          const res = await db.prepare(fallbackQuery).bind(date).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
          rawReservations = res.results || [];
        }
      }
    }
  }
  const requestedTimeMin = time ? parseTimeToMinutes(time) : null;
  const reservations: Array<Record<string, unknown>> = [];
  for (const r of rawReservations) {
    if (tenantId === '*' || (await matchesReservationTenant(db, r, tenantId))) {
      if (requestedTimeMin !== null) {
        const rTime = String(r.reservation_time ?? r.time ?? '');
        const rMin = parseTimeToMinutes(rTime);
        if (rMin !== null && Math.abs(rMin - requestedTimeMin) >= RESERVATION_DURATION_MINUTES) {
          continue;
        }
      }
      reservations.push(r);
    }
  }
  const bookedIds = new Set(reservations.map(r => String(r.table_id)));
  const todayVN = getTodayVN();
  const isNearTermToday =
    date === todayVN &&
    (requestedTimeMin === null || Math.abs(requestedTimeMin - getNowVNMinutes()) < RESERVATION_DURATION_MINUTES);
  const reservedSlots = reservations.map((r) => ({
    table_id: r.table_id ?? null,
    time: r.reservation_time ?? r.time ?? null,
    reservation_time: r.reservation_time ?? r.time ?? null,
    party_size: Number(r.party_size ?? r.guest_count ?? r.pax ?? 1),
    status: r.status ?? 'confirmed',
  }));
  const data = tables.map((t) => {
    const safeTable = { ...t };
    delete safeTable.guest_name;
    delete safeTable.guest_phone;
    delete safeTable.customer_name;
    delete safeTable.customer_phone;
    delete safeTable.phone;
    const tblStatus = String(t.status ?? '').trim().toLowerCase();
    const blockedByCurrentStatus = isNearTermToday && (tblStatus === 'occupied' || tblStatus === 'overdue');
    return {
      ...safeTable,
      available: !blockedByCurrentStatus && !bookedIds.has(String(t.id)) && !bookedIds.has(String(t.table_number)),
    };
  });

  return c.json({ success: true, data, reserved_slots: reservedSlots });
});

// POST /api/reservations
reservationsRouter.post('/', optionalAuth() as any, async (c) => {
  const tenantErr = verifyReservationStaffTenant(c);
  if (tenantErr) return tenantErr;
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);

  const reqUser = c.get('user' as never) as { id?: string; sub?: string; role?: string } | undefined;
  const isStaffCaller = !!reqUser?.role && RESERVATION_STAFF_ROLES.includes(String(reqUser.role).trim().toLowerCase());
  if (!isStaffCaller) {
    const cfIp = c.req.header('CF-Connecting-IP')?.trim();
    const xffIp = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim();
    const ip = cfIp || xffIp || 'unknown';
    const allowed = await checkRateLimit(c, `rl:rsv:${tenantId}:${ip}`, 5, 3600);
    if (!allowed) {
      return c.json({ success: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau' }, 429);
    }
  }

  const rawBody = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const todayVN = getTodayVN();
  const rawDateCandidate = String(rawBody.date ?? rawBody.reservation_date ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDateCandidate) && rawDateCandidate < todayVN) {
    return c.json({ success: false, error: 'Không thể đặt bàn cho ngày trong quá khứ' }, 400);
  }
  const normalizedBody: Record<string, unknown> = {
    ...rawBody,
    table_id: rawBody.table_id !== undefined ? String(rawBody.table_id) : undefined,
    customer_name: rawBody.customer_name ?? rawBody.guest_name,
    customer_phone: rawBody.customer_phone ?? rawBody.guest_phone ?? rawBody.phone,
    guest_count: rawBody.guest_count !== undefined
      ? Number(rawBody.guest_count)
      : rawBody.party_size !== undefined
        ? Number(rawBody.party_size)
        : rawBody.pax !== undefined
          ? Number(rawBody.pax)
          : undefined,
    date: rawBody.date ?? rawBody.reservation_date,
    time: rawBody.time ?? rawBody.reservation_time ?? '18:00',
    notes: rawBody.notes ?? rawBody.special_requests,
  };
  const parsed = reservationSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return zodErrorResponse(c, parsed.error);
  }
  const { table_id, customer_name, customer_phone, date, time, notes, guest_count } = parsed.data;

  const today = todayVN;
  if (date < today) {
    return c.json({ success: false, error: 'Không thể đặt bàn cho ngày trong quá khứ' }, 400);
  }
  if (isPastTimeToday(date, time)) {
    return c.json({ success: false, error: 'Không thể đặt bàn cho khung giờ đã qua' }, 400);
  }
  const guests = guest_count || 2;

  let candidateTables: Record<string, unknown>[] = [];
  try {
    const tblRes = await db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
      .bind(table_id, table_id)
      .all<Record<string, unknown>>();
    candidateTables = (tblRes.results || []).filter(
      (t) =>
        (!('id' in t) && !('table_number' in t)) ||
        String(t.id ?? '') === String(table_id) ||
        String(t.table_number ?? '') === String(table_id)
    );
  } catch {
    candidateTables = [];
  }
  if (candidateTables.length === 0) {
    const singleTable = await db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
      .bind(table_id, table_id)
      .first<Record<string, unknown>>()
      .catch(() =>
        db
          .prepare('SELECT * FROM cafe_tables WHERE id = ?')
          .bind(table_id)
          .first<Record<string, unknown>>()
          .catch(() => null)
      );
    if (singleTable) candidateTables = [singleTable];
  }
  const tenantMatchedTables = candidateTables.filter((t) => matchesTenantRow(t, tenantId));
  if (tenantMatchedTables.length === 0) {
    return c.json({ success: false, error: 'Table not found' }, 404);
  }
  const table = tenantMatchedTables.find((t) => isBookableTableRow(t)) ?? null;
  if (!table) {
    return c.json({ success: false, error: 'Table is unavailable for reservation' }, 400);
  }
  const tableCapacity = Number(table.capacity ?? 0);
  if (Number.isFinite(tableCapacity) && tableCapacity > 0 && guests > tableCapacity) {
    return c.json({ success: false, error: 'Guest count exceeds table capacity' }, 400);
  }

  const canonicalTableId = String(table.id ?? table_id);
  const effectiveTenant =
    table.tenant_id &&
    String(table.tenant_id).trim() &&
    String(table.tenant_id).trim() !== '*' &&
    String(table.tenant_id).trim().toLowerCase() !== 'hq'
      ? String(table.tenant_id).trim()
      : tenantId === '*' || tenantId.toLowerCase() === 'hq'
        ? 'default'
        : tenantId;
  let existingRows: Record<string, unknown>[] = [];
  try {
    const res = await db.prepare(
      "SELECT * FROM reservations WHERE table_id = ? AND date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated')"
    ).bind(canonicalTableId, date).all<Record<string, unknown>>();
    existingRows = (res.results || []).filter((r) => 'table_id' in r || 'date' in r || 'reservation_date' in r);
  } catch {
    const res = await db.prepare(
      "SELECT * FROM reservations WHERE table_id = ? AND reservation_date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated')"
    ).bind(canonicalTableId, date).all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    existingRows = (res.results || []).filter((r) => 'table_id' in r || 'date' in r || 'reservation_date' in r);
  }
  const newTimeMin = parseTimeToMinutes(time);
  let hasConflict = false;
  for (const row of existingRows) {
    const existingTime = String(row.time ?? row.reservation_time ?? '');
    const existingTimeMin = parseTimeToMinutes(existingTime);
    const overlaps =
      existingTime === time ||
      (newTimeMin !== null && existingTimeMin !== null && Math.abs(existingTimeMin - newTimeMin) < RESERVATION_DURATION_MINUTES);
    if (!overlaps) continue;
    if (await matchesReservationTenant(db, row, effectiveTenant)) {
      hasConflict = true;
      break;
    }
  }
  if (hasConflict) {
    return c.json({ success: false, error: 'Table already reserved for this time slot' }, 409);
  }

  const rsvRand = new Uint8Array(3);
  crypto.getRandomValues(rsvRand);
  const id = `rsv_${Date.now()}_${Array.from(rsvRand, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  const now = new Date().toISOString();
  const reqRole = String(reqUser?.role || '').trim().toLowerCase();
  const isCustomerCaller = Boolean(reqUser && (!reqRole || reqRole === 'customer'));
  const customerId = isCustomerCaller ? String(reqUser?.id ?? reqUser?.sub ?? '').trim() || null : null;

  const overlapTenantedModern = buildReservationOverlapNotExists('date', 'time', true);
  const overlapTenantedLegacy = buildReservationOverlapNotExists('reservation_date', 'reservation_time', true);
  const overlapUntenantedModern = buildReservationOverlapNotExists('date', 'time', false);
  const overlapUntenantedLegacy = buildReservationOverlapNotExists('reservation_date', 'reservation_time', false);
  const clippedNotes = String(notes || '').slice(0, 500);
  const tableZone = (table.zone as string) || '';

  let insertResult: { meta?: { changes?: number } } | undefined;
  try {
    insertResult = await db.prepare(
      `INSERT INTO reservations (id, table_id, customer_id, customer_name, customer_phone, guest_count, date, time, zone, notes, status, tenant_id, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?
       WHERE ${overlapTenantedModern.sql}`
    ).bind(
      id, canonicalTableId, customerId, customer_name, customer_phone, guests, date, time, tableZone, clippedNotes, effectiveTenant, now, now,
      ...overlapTenantedModern.bindArgs(canonicalTableId, date, time, newTimeMin, effectiveTenant),
    ).run();
  } catch (err) {
    if (isSlotUniqueViolation(err)) return slotAlreadyBooked(c);
    try {
      insertResult = await db.prepare(
        `INSERT INTO reservations (id, table_id, customer_name, customer_phone, guest_count, date, time, zone, notes, status, tenant_id, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?
         WHERE ${overlapTenantedModern.sql}`
      ).bind(
        id, canonicalTableId, customer_name, customer_phone, guests, date, time, tableZone, clippedNotes, effectiveTenant, now, now,
        ...overlapTenantedModern.bindArgs(canonicalTableId, date, time, newTimeMin, effectiveTenant),
      ).run();
    } catch (noCustomerIdErr) {
      if (isSlotUniqueViolation(noCustomerIdErr)) return slotAlreadyBooked(c);
      try {
        insertResult = await db.prepare(
          `INSERT INTO reservations (id, table_id, guest_name, guest_phone, party_size, reservation_date, reservation_time, status, tenant_id, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?
           WHERE ${overlapTenantedLegacy.sql}`
        ).bind(
          id, canonicalTableId, customer_name, customer_phone, guests, date, time, effectiveTenant, now, now,
          ...overlapTenantedLegacy.bindArgs(canonicalTableId, date, time, newTimeMin, effectiveTenant),
        ).run();
      } catch (legacyErr) {
        if (isSlotUniqueViolation(legacyErr)) return slotAlreadyBooked(c);
        if (effectiveTenant !== 'default') {
          throw err;
        }
        try {
          insertResult = await db.prepare(
            `INSERT INTO reservations (id, table_id, customer_name, customer_phone, guest_count, date, time, zone, notes, status, created_at, updated_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?
             WHERE ${overlapUntenantedModern.sql}`
          ).bind(
            id, canonicalTableId, customer_name, customer_phone, guests, date, time, tableZone, clippedNotes, now, now,
            ...overlapUntenantedModern.bindArgs(canonicalTableId, date, time, newTimeMin, effectiveTenant),
          ).run();
        } catch (untenantedErr) {
          if (isSlotUniqueViolation(untenantedErr)) return slotAlreadyBooked(c);
          try {
            insertResult = await db.prepare(
              `INSERT INTO reservations (id, table_id, customer_name, phone, pax, reservation_date, reservation_time, notes, status, created_at, updated_at)
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?
               WHERE ${overlapUntenantedLegacy.sql}`
            ).bind(
              id, canonicalTableId, customer_name, customer_phone, guests, date, time, clippedNotes, now, now,
              ...overlapUntenantedLegacy.bindArgs(canonicalTableId, date, time, newTimeMin, effectiveTenant),
            ).run();
          } catch (v1UntenantedErr) {
            if (isSlotUniqueViolation(v1UntenantedErr)) return slotAlreadyBooked(c);
            throw v1UntenantedErr;
          }
        }
      }
    }
  }
  if (insertResult?.meta?.changes === 0) {
    return slotAlreadyBooked(c);
  }

  const currentTableStatus = table.status !== undefined && table.status !== null
    ? String(table.status).trim().toLowerCase()
    : 'available';
  const canMarkReserved =
    currentTableStatus !== 'occupied' &&
    currentTableStatus !== 'overdue' &&
    !INACTIVE_TABLE_STATUSES.has(currentTableStatus);
  if (isWithinReservationWindow(date, time) && canMarkReserved) {
    if (effectiveTenant && effectiveTenant !== '*') {
      await db
        .prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(canonicalTableId, effectiveTenant)
        .run()
        .catch(() =>
          effectiveTenant === 'default'
            ? db.prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available'").bind(canonicalTableId).run()
            : undefined
        );
    } else {
      await db.prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available'").bind(canonicalTableId).run();
    }
  }

  return c.json({
    success: true,
    data: { id, table_id: canonicalTableId, table_number: table.table_number, zone: table.zone, date, time, guest_count: guests }
  }, 201);
});

async function matchesReservationTenant(
  db: D1Database,
  rsv: Record<string, unknown>,
  tenantId: string
): Promise<boolean> {
  if (tenantId === '*') return true;
  const rawRsvTenant = 'tenant_id' in rsv && rsv.tenant_id !== undefined && rsv.tenant_id !== null
    ? String(rsv.tenant_id).trim()
    : '';
  if (rawRsvTenant) {
    if (rawRsvTenant !== 'default') {
      return rawRsvTenant === tenantId;
    }
    if (rsv.table_id) {
      let tblById = await db
        .prepare('SELECT * FROM cafe_tables WHERE id = ?')
        .bind(rsv.table_id)
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (!tblById) {
        const candidate = await db
          .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
          .bind(rsv.table_id, rsv.table_id)
          .first<Record<string, unknown>>()
          .catch(() => null);
        if (candidate && (!('id' in candidate) || String(candidate.id) === String(rsv.table_id))) {
          tblById = candidate;
        }
      }
      if (tblById && (!('id' in tblById) || String(tblById.id) === String(rsv.table_id))) {
        return matchesTenantRow(tblById, tenantId);
      }
    }
    return rawRsvTenant === tenantId;
  }
  if (rsv.table_id) {
    const tblById = await db
      .prepare('SELECT * FROM cafe_tables WHERE id = ?')
      .bind(rsv.table_id)
      .first<Record<string, unknown>>()
      .catch(() => null);
    if (tblById && (!('id' in tblById) || String(tblById.id) === String(rsv.table_id))) {
      return matchesTenantRow(tblById, tenantId);
    }
    let tablesByNum: Record<string, unknown>[] = [];
    try {
      const stmt = db.prepare('SELECT * FROM cafe_tables WHERE table_number = ?').bind(rsv.table_id);
      if (typeof stmt.all === 'function') {
        const res = await stmt.all<Record<string, unknown>>();
        if (Array.isArray(res?.results) && res.results.length > 0) {
          tablesByNum = res.results;
        }
      }
      if (tablesByNum.length === 0 && typeof stmt.first === 'function') {
        const single = await stmt.first<Record<string, unknown>>();
        if (single) tablesByNum = [single];
      }
    } catch {
      tablesByNum = [];
    }
    if (tablesByNum.length === 0) {
      const legacyTbl = tblById ?? (await db
        .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
        .bind(rsv.table_id, rsv.table_id)
        .first<Record<string, unknown>>()
        .catch(() => null));
      if (legacyTbl) {
        tablesByNum = [legacyTbl];
      }
    }
    if (tablesByNum.length > 0) {
      return tenantId === 'default'
        ? tablesByNum.some((t) => matchesTenantRow(t, tenantId))
        : tablesByNum.every((t) => matchesTenantRow(t, tenantId));
    }
  }
  return tenantId === 'default';
}

// GET /api/reservations?date=&limit=&offset=
reservationsRouter.get('/', requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const date = c.req.query('date');
  const status = c.req.query('status');
  const rawSearch = (c.req.query('search') || c.req.query('q') || '').trim().slice(0, 100);
  const searchPattern = rawSearch ? `%${rawSearch.toLowerCase()}%` : '';
  if (status && !new Set([...ACTIVE_RESERVATION_STATUSES, ...TERMINAL_RESERVATION_STATUSES]).has(status)) {
    return c.json({ success: false, error: 'Invalid reservation status' }, 400);
  }
  const rawLimit = parseInt(c.req.query('limit') || '50', 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;
  const rawOffset = parseInt(c.req.query('offset') || '0', 10);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

  let results: unknown[] = [];
  let sqlTenantScoped = false;
  try {
    let query = `
      SELECT r.*, t.table_number, t.zone AS table_zone, t.capacity
      FROM reservations r LEFT JOIN cafe_tables t ON r.table_id = t.id
      WHERE 1=1
    `;
    const params: unknown[] = [];
    if (tenantId !== '*') {
      query += " AND COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?";
      params.push(tenantId);
    }
    if (date) {
      query += ' AND r.date = ?'; params.push(date);
    }
    if (status) { query += ' AND r.status = ?'; params.push(status); }
    if (searchPattern) {
      query += " AND (LOWER(COALESCE(r.customer_name, '')) LIKE ? OR LOWER(COALESCE(r.customer_phone, '')) LIKE ? OR LOWER(COALESCE(r.id, '')) LIKE ?)";
      params.push(searchPattern, searchPattern, searchPattern);
    }
    query += ' ORDER BY r.date DESC, r.time ASC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const res = await db.prepare(query).bind(...params).all();
    results = res.results || [];
    sqlTenantScoped = tenantId !== '*';
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      const fetchLimit = tenantId === '*' ? limit : Math.max(limit + offset, 200);
      const fetchOffset = tenantId === '*' ? offset : 0;
      try {
        let query = `
          SELECT r.*, t.table_number, t.zone AS table_zone, t.capacity
          FROM reservations r LEFT JOIN cafe_tables t ON r.table_id = t.id
          WHERE 1=1
        `;
        const params: unknown[] = [];
        if (date) {
          query += ' AND r.date = ?'; params.push(date);
        }
        if (status) { query += ' AND r.status = ?'; params.push(status); }
        if (searchPattern) {
          query += " AND (LOWER(COALESCE(r.customer_name, '')) LIKE ? OR LOWER(COALESCE(r.customer_phone, '')) LIKE ? OR LOWER(COALESCE(r.id, '')) LIKE ?)";
          params.push(searchPattern, searchPattern, searchPattern);
        }
        query += ' ORDER BY r.date DESC, r.time ASC LIMIT ? OFFSET ?';
        params.push(fetchLimit, fetchOffset);

        const res = await db.prepare(query).bind(...params).all();
        results = res.results || [];
      } catch {
        let fallbackQuery = `
          SELECT r.*, r.reservation_date AS date, r.reservation_time AS time, r.phone AS customer_phone, r.pax AS guest_count,
                 t.table_number, t.zone AS table_zone, t.capacity
          FROM reservations r LEFT JOIN cafe_tables t ON r.table_id = t.id
          WHERE 1=1
        `;
        const params: unknown[] = [];
        if (date) {
          fallbackQuery += ' AND r.reservation_date = ?'; params.push(date);
        }
        if (status) { fallbackQuery += ' AND r.status = ?'; params.push(status); }
        if (searchPattern) {
          fallbackQuery += " AND (LOWER(COALESCE(r.customer_name, '')) LIKE ? OR LOWER(COALESCE(r.phone, '')) LIKE ? OR LOWER(COALESCE(r.id, '')) LIKE ?)";
          params.push(searchPattern, searchPattern, searchPattern);
        }
        fallbackQuery += ' ORDER BY r.reservation_date DESC, r.reservation_time ASC LIMIT ? OFFSET ?';
        params.push(fetchLimit, fetchOffset);

        const res = await db.prepare(fallbackQuery).bind(...params).all();
        results = res.results || [];
      }
    } else {
      try {
        let fallbackQuery = `
          SELECT r.*, r.reservation_date AS date, r.reservation_time AS time,
                 t.table_number, t.zone AS table_zone, t.capacity
          FROM reservations r LEFT JOIN cafe_tables t ON r.table_id = t.id
          WHERE COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default') = ?
        `;
        const params: unknown[] = [tenantId];
        if (date) {
          fallbackQuery += ' AND r.reservation_date = ?'; params.push(date);
        }
        if (status) { fallbackQuery += ' AND r.status = ?'; params.push(status); }
        if (searchPattern) {
          fallbackQuery += " AND (LOWER(COALESCE(r.customer_name, '')) LIKE ? OR LOWER(COALESCE(r.customer_phone, '')) LIKE ? OR LOWER(COALESCE(r.id, '')) LIKE ?)";
          params.push(searchPattern, searchPattern, searchPattern);
        }
        fallbackQuery += ' ORDER BY r.reservation_date DESC, r.reservation_time ASC LIMIT ? OFFSET ?';
        params.push(limit, offset);
        const res = await db.prepare(fallbackQuery).bind(...params).all().catch(() => ({ results: [] }));
        results = res.results || [];
        sqlTenantScoped = true;
      } catch {
        results = [];
      }
    }
  }
  if (tenantId !== '*' && results.length > 0) {
    const filtered: unknown[] = [];
    for (const r of results as Array<Record<string, unknown>>) {
      if (await matchesReservationTenant(db, r, tenantId)) {
        filtered.push(r);
      }
    }
    results = sqlTenantScoped ? filtered : filtered.slice(offset, offset + limit);
  }
  return c.json({ success: true, data: results });
});

async function hasActiveTableSession(
  db: D1Database,
  tableIdStr: string,
  targetTenant: string,
  ignoreOwnedReservationId?: string
): Promise<boolean> {
  const activeStatuses = ['active', 'ordering', 'paying', 'paid', 'occupied', 'seated'];
  if (ignoreOwnedReservationId) {
    const ownedNote = `reservation:${ignoreOwnedReservationId}`;
    try {
      const res = await db
        .prepare(
          `SELECT id, status, notes, tenant_id FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
        )
        .bind(tableIdStr, targetTenant)
        .all<Record<string, unknown>>();
      for (const row of res?.results || []) {
        if ('status' in row && !activeStatuses.includes(String(row.status || '').toLowerCase())) {
          continue;
        }
        if (!matchesTenantRow(row, targetTenant)) continue;
        if (String(row.notes ?? '').trim() !== ownedNote) {
          return true;
        }
      }
      return false;
    } catch {
      // Cannot verify session ownership (e.g. missing notes column); fall through to fail closed.
    }
  }
  try {
    const row = await db
      .prepare(
        `SELECT id, status, tenant_id FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1`
      )
      .bind(tableIdStr, targetTenant)
      .first<Record<string, unknown>>();
    if (row && ('id' in row || 'status' in row)) {
      if ('status' in row && !activeStatuses.includes(String(row.status || '').toLowerCase())) {
        return false;
      }
      if (!matchesTenantRow(row, targetTenant)) return false;
      return true;
    }
    return false;
  } catch {
    if (targetTenant !== 'default') return false;
    const row = await db
      .prepare(
        `SELECT id, status FROM table_sessions WHERE table_id = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} LIMIT 1`
      )
      .bind(tableIdStr)
      .first<Record<string, unknown>>()
      .catch(() => null);
    if (row && ('id' in row || 'status' in row)) {
      if ('status' in row && !activeStatuses.includes(String(row.status || '').toLowerCase())) {
        return false;
      }
      return true;
    }
    return false;
  }
}

async function hasUnpaidActiveOrderOnTable(
  db: D1Database,
  tableIdStr: string,
  targetTenant: string,
): Promise<boolean> {
  try {
    const activeOrder = await db
      .prepare(
        "SELECT id, status, payment_status FROM orders WHERE table_id = ? AND LOWER(COALESCE(status, 'pending')) NOT IN ('completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded') AND LOWER(COALESCE(payment_status, 'unpaid')) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      )
      .bind(tableIdStr, targetTenant)
      .first<Record<string, unknown>>()
      .catch(() =>
        targetTenant === 'default'
          ? db
              .prepare(
                "SELECT id, status, payment_status FROM orders WHERE table_id = ? AND LOWER(COALESCE(status, 'pending')) NOT IN ('completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded') AND LOWER(COALESCE(payment_status, 'unpaid')) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired') LIMIT 1"
              )
              .bind(tableIdStr)
              .first<Record<string, unknown>>()
              .catch(() => null)
          : null
      );
    return Boolean(activeOrder && ('id' in activeOrder || 'status' in activeOrder || 'payment_status' in activeOrder));
  } catch {
    return false;
  }
}

async function closeActiveTableSessionsForRelease(
  db: D1Database,
  tableIdStr: string,
  targetTenant: string,
  reservationId: string,
): Promise<void> {
  const ownedNote = `reservation:${reservationId}`;
  const nowIso = new Date().toISOString();
  try {
    await db
      .prepare(
        `UPDATE table_sessions SET status = 'completed', closed_at = ?, updated_at = ? WHERE table_id = ? AND notes = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      )
      .bind(nowIso, nowIso, tableIdStr, ownedNote, targetTenant)
      .run()
      .catch(() =>
        db
          .prepare(
            `UPDATE table_sessions SET status = 'completed', closed_at = ? WHERE table_id = ? AND notes = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL} AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          )
          .bind(nowIso, tableIdStr, ownedNote, targetTenant)
          .run()
          .catch(() =>
            targetTenant === 'default'
              ? db
                  .prepare(
                    `UPDATE table_sessions SET status = 'completed', closed_at = ? WHERE table_id = ? AND notes = ? AND LOWER(COALESCE(status, '')) IN ${ACTIVE_SESSION_STATUS_SQL}`
                  )
                  .bind(nowIso, tableIdStr, ownedNote)
                  .run()
                  .catch(() => undefined)
              : undefined
          )
      );
  } catch {
    // table_sessions optional in minimal schemas
  }
}

async function canResetTableToAvailableOnCancel(
  db: D1Database,
  rsv: Record<string, unknown>,
  rsvTenant: string | null,
  opts?: { allowOccupiedRelease?: boolean; ignoreOwnedReservationId?: string }
): Promise<boolean> {
  if (!rsv.table_id) return false;
  const targetTenant = rsvTenant || 'default';
  const tableIdStr = String(rsv.table_id);

  if (await hasActiveTableSession(db, tableIdStr, targetTenant, opts?.ignoreOwnedReservationId)) {
    return false;
  }

  if (await hasUnpaidActiveOrderOnTable(db, tableIdStr, targetTenant)) {
    return false;
  }

  let tableRow: Record<string, unknown> | null = null;
  try {
    const tblRes = await db
      .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
      .bind(tableIdStr, tableIdStr)
      .all<Record<string, unknown>>();
    const rows = tblRes?.results || [];
    tableRow = rows.find((t) => matchesTenantRow(t, targetTenant)) ?? null;
  } catch {
    tableRow = null;
  }
  if (!tableRow) {
    const single = await db
      .prepare('SELECT * FROM cafe_tables WHERE id = ?')
      .bind(tableIdStr)
      .first<Record<string, unknown>>()
      .catch(() => null);
    if (single && matchesTenantRow(single, targetTenant)) {
      tableRow = single;
    }
  }
  const rsvDate = String(rsv.date ?? rsv.reservation_date ?? rsv.reserved_date ?? '').trim();
  const todayVN = getTodayVN();
  if (rsvDate && /^\d{4}-\d{2}-\d{2}$/.test(rsvDate) && rsvDate < todayVN) {
    return false;
  }
  if (tableRow) {
    const exactStatus = tableRow.status !== undefined && tableRow.status !== null
      ? String(tableRow.status).trim()
      : '';
    const rawStatus = exactStatus.toLowerCase();
    const rsvStatus = String(rsv.status ?? '').trim().toLowerCase();
    if (INACTIVE_TABLE_STATUSES.has(rawStatus)) {
      return false;
    }
    if (
      tableRow.current_session_id !== undefined &&
      tableRow.current_session_id !== null &&
      String(tableRow.current_session_id).trim() !== '' &&
      (rsvStatus !== 'seated' || !opts?.allowOccupiedRelease)
    ) {
      return false;
    }
    if (rawStatus === 'occupied') {
      if (rsvStatus !== 'seated') {
        return false;
      }
      if (!opts?.allowOccupiedRelease) {
        return false;
      }
      try {
        const unpaidRes = await db
          .prepare(
            "SELECT id, status, payment_status FROM orders WHERE table_id = ? AND LOWER(COALESCE(status, 'pending')) NOT IN ('completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded') AND LOWER(COALESCE(payment_status, 'unpaid')) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
          )
          .bind(tableIdStr, targetTenant)
          .first<Record<string, unknown>>()
          .catch(() =>
            targetTenant === 'default'
              ? db
                  .prepare(
                    "SELECT id, status, payment_status FROM orders WHERE table_id = ? AND LOWER(COALESCE(status, 'pending')) NOT IN ('completed', 'cancelled', 'canceled', 'rejected', 'failed', 'expired', 'refunded') AND LOWER(COALESCE(payment_status, 'unpaid')) NOT IN ('paid', 'completed', 'refunded', 'cancelled', 'canceled', 'failed', 'expired') LIMIT 1"
                  )
                  .bind(tableIdStr)
                  .first<Record<string, unknown>>()
                  .catch(() => null)
              : null
          );
        if (unpaidRes && ('id' in unpaidRes || 'status' in unpaidRes || 'payment_status' in unpaidRes)) {
          return false;
        }
      } catch {
        // orders table optional in minimal schemas
      }
    } else if (rawStatus && rawStatus !== 'reserved' && rawStatus !== 'seated' && rawStatus !== 'overdue') {
      return false;
    }
  }

  const rsvId = String(rsv.id ?? '');
  let otherRows: Record<string, unknown>[] = [];
  const checkDates = Array.from(new Set([rsvDate, todayVN].filter(Boolean)));
  for (const d of checkDates) {
    try {
      const res = await db
        .prepare(
          "SELECT * FROM reservations WHERE table_id = ? AND date = ? AND status IN ('pending', 'confirmed', 'approved', 'seated')"
        )
        .bind(tableIdStr, d)
        .all<Record<string, unknown>>();
      otherRows.push(...(res?.results || []));
    } catch {
      const res = await db
        .prepare(
          "SELECT * FROM reservations WHERE table_id = ? AND reservation_date = ? AND status IN ('pending', 'confirmed', 'approved', 'seated')"
        )
        .bind(tableIdStr, d)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Record<string, unknown>[] }));
      otherRows.push(...(res?.results || []));
    }
  }
  for (const row of otherRows) {
    if (String(row.id ?? '') === rsvId) continue;
    const rowTableId = String(row.table_id ?? '');
    if (rowTableId && rowTableId !== tableIdStr && (!tableRow || rowTableId !== String(tableRow.table_number ?? ''))) {
      continue;
    }
    const rowDate = String(row.date ?? row.reservation_date ?? '').trim();
    if (checkDates.length > 0 && rowDate && !checkDates.includes(rowDate)) continue;
    const rowStatus = String(row.status ?? '').trim().toLowerCase();
    if (!ACTIVE_RESERVATION_STATUSES.has(rowStatus)) continue;
    if (await matchesReservationTenant(db, row, targetTenant)) {
      return false;
    }
  }
  return true;
}

async function releaseTableIfEligible(
  db: D1Database,
  rsv: Record<string, unknown>,
  rsvTenant: string | null,
  opts?: { allowOccupiedRelease?: boolean; preferLowercaseAvailable?: boolean }
): Promise<void> {
  if (!rsv.table_id) return;
  const targetTenant = rsvTenant || 'default';
  const tableIdStr = String(rsv.table_id);
  const rsvId = String(rsv.id ?? '').trim();
  const rsvStatus = String(rsv.status ?? '').trim().toLowerCase();
  const isOwnedOccupiedRelease = Boolean(
    opts?.allowOccupiedRelease &&
    rsvStatus === 'seated'
  );
  if (
    !(await canResetTableToAvailableOnCancel(db, rsv, rsvTenant, {
      ...opts,
      ignoreOwnedReservationId: isOwnedOccupiedRelease && rsvId ? rsvId : undefined,
    }))
  ) {
    return;
  }
  if (isOwnedOccupiedRelease && rsvId) {
    await closeActiveTableSessionsForRelease(db, tableIdStr, targetTenant, rsvId);
  }
  const targetStatus = 'Available';
  if (rsvTenant) {
    await db
      .prepare(`UPDATE cafe_tables SET status = '${targetStatus}', current_session_id = NULL WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) IN ('reserved', 'occupied', 'seated', 'overdue') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
      .bind(rsv.table_id, rsvTenant)
      .run()
      .catch(async () => {
        try {
          await db
            .prepare(`UPDATE cafe_tables SET status = '${targetStatus}' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) IN ('reserved', 'occupied', 'seated', 'overdue') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
            .bind(rsv.table_id, rsvTenant)
            .run();
        } catch (err) {
          // Only fall back to an unscoped update on legacy default schemas lacking cafe_tables.tenant_id
          if (rsvTenant === 'default' && /no such column:\s*tenant_id/i.test(String(err))) {
            await db
              .prepare(`UPDATE cafe_tables SET status = '${targetStatus}' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) IN ('reserved', 'occupied', 'seated', 'overdue')`)
              .bind(rsv.table_id)
              .run();
          }
        }
      });
  } else {
    await db
      .prepare(`UPDATE cafe_tables SET status = '${targetStatus}', current_session_id = NULL WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) IN ('reserved', 'occupied', 'seated', 'overdue')`)
      .bind(rsv.table_id)
      .run()
      .catch(() =>
        db.prepare(`UPDATE cafe_tables SET status = '${targetStatus}' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) IN ('reserved', 'occupied', 'seated', 'overdue')`).bind(rsv.table_id).run()
      );
  }
}

function resolveEffectiveRsvTenant(rsv: Record<string, unknown>, tenantId: string): string | null {
  return tenantId === '*' || tenantId.toLowerCase() === 'hq'
    ? ('tenant_id' in rsv &&
       rsv.tenant_id !== undefined &&
       rsv.tenant_id !== null &&
       String(rsv.tenant_id).trim() &&
       String(rsv.tenant_id).trim() !== '*' &&
       String(rsv.tenant_id).trim().toLowerCase() !== 'hq'
        ? String(rsv.tenant_id).trim()
        : null)
    : tenantId;
}

// PATCH /api/reservations/:id — update reservation status, table, or party size
reservationsRouter.patch('/:id', optionalAuth() as any, requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');

  let rsv: Record<string, unknown> | null = null;
  try {
    rsv = await db
      .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
      .bind(id, tenantId, tenantId)
      .first<Record<string, unknown>>();
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  if (!rsv && (tenantId === 'default' || tenantId === '*')) {
    rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
  }
  if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
    return c.json({ success: false, error: 'Reservation not found' }, 404);
  }

  const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const customerFields = ['customer_name', 'customer_phone', 'notes'] as const;
  for (const field of customerFields) {
    if (body[field] === undefined) continue;
    const value = body[field];
    const max = field === 'notes' ? 500 : field === 'customer_phone' ? 20 : 100;
    const min = field === 'notes' ? 0 : field === 'customer_phone' ? 8 : 1;
    if (typeof value !== 'string' || value.trim().length < min || value.length > max) {
      return c.json({ success: false, error: `Invalid ${field}` }, 400);
    }
  }
  const nextStatus = body.status !== undefined ? String(body.status).trim().toLowerCase() : undefined;
  if (body.status !== undefined && (typeof body.status !== 'string' || !nextStatus || !ALL_RESERVATION_STATUSES.has(nextStatus))) {
    return c.json({ success: false, error: `Invalid reservation status: ${String(body.status)}` }, 400);
  }
  const hasCancelledAtColumn = 'cancelled_at' in rsv;
  const isReopeningCancelled =
    hasCancelledAtColumn &&
    currentStatus === 'cancelled' &&
    rsv.cancelled_at !== undefined &&
    rsv.cancelled_at !== null &&
    nextStatus === 'confirmed';
  if (TERMINAL_RESERVATION_STATUSES.has(currentStatus) && !isReopeningCancelled) {
    const terminalStatusCode = hasCancelledAtColumn && currentStatus === 'completed' ? 400 : 409;
    return c.json({ success: false, error: `Cannot modify a ${currentStatus} reservation` }, terminalStatusCode);
  }

  const nextTableId = body.table_id !== undefined
    ? String(body.table_id).trim()
    : (rsv.table_id !== undefined && rsv.table_id !== null ? String(rsv.table_id).trim() : '');
  const nextPartySize = body.party_size !== undefined
    ? Number(body.party_size)
    : body.guest_count !== undefined
      ? Number(body.guest_count)
      : Number(rsv.party_size ?? rsv.guest_count ?? rsv.pax ?? 1);
  if ((body.party_size !== undefined || body.guest_count !== undefined) && (!Number.isFinite(nextPartySize) || !Number.isInteger(nextPartySize) || nextPartySize < 1)) {
    return c.json({ success: false, error: 'party_size must be a positive integer' }, 400);
  }
  const currentDate = String(rsv.date ?? rsv.reservation_date ?? rsv.reserved_date ?? '').trim();
  const nextDate = body.date !== undefined
    ? String(body.date).trim()
    : body.reservation_date !== undefined
      ? String(body.reservation_date).trim()
      : body.reserved_date !== undefined
        ? String(body.reserved_date).trim()
        : currentDate;
  const nextTime = body.time !== undefined
    ? String(body.time).trim()
    : body.reservation_time !== undefined
      ? String(body.reservation_time).trim()
      : body.reserved_time !== undefined
        ? String(body.reserved_time).trim()
        : String(rsv.time ?? rsv.reservation_time ?? rsv.reserved_time ?? '').trim();

  if (body.date !== undefined || body.reservation_date !== undefined || body.reserved_date !== undefined) {
    if (!isValidCalendarDate(nextDate)) {
      return c.json({ success: false, error: 'Ngày không hợp lệ (YYYY-MM-DD)' }, 400);
    }
    if (nextDate !== currentDate && nextDate < getTodayVN()) {
      return c.json({ success: false, error: 'Cannot reschedule reservation to a past date' }, 400);
    }
  }
  if (body.time !== undefined || body.reservation_time !== undefined || body.reserved_time !== undefined) {
    if (!isValidTimeHHMM(nextTime)) {
      return c.json({ success: false, error: 'Giờ không hợp lệ (HH:MM)' }, 400);
    }
  }
  if (body.customer_name !== undefined && !String(body.customer_name).trim()) {
    return c.json({ success: false, error: 'Tên khách không được để trống' }, 400);
  }
  if (body.customer_phone !== undefined && !isValidReservationPhone(String(body.customer_phone))) {
    return c.json({ success: false, error: 'Số điện thoại không hợp lệ' }, 400);
  }

  const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
  const targetTenant = rsvTenant || 'default';
  const isTransitioningToTerminal = Boolean(nextStatus && TERMINAL_RESERVATION_STATUSES.has(nextStatus));
  const hasSlotOrTableMutation =
    body.table_id !== undefined ||
    body.date !== undefined ||
    body.reservation_date !== undefined ||
    body.reserved_date !== undefined ||
    body.time !== undefined ||
    body.reservation_time !== undefined ||
    body.reserved_time !== undefined;

  let canonicalNextTableId = nextTableId;
  if (!isTransitioningToTerminal && (hasSlotOrTableMutation || body.party_size !== undefined || body.guest_count !== undefined || nextTableId)) {
    if (nextTableId) {
      let tableRow: Record<string, unknown> | null = null;
      try {
        tableRow = await db
          .prepare("SELECT * FROM cafe_tables WHERE (id = ? OR table_number = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
          .bind(nextTableId, nextTableId, targetTenant)
          .first<Record<string, unknown>>();
      } catch {
        if (targetTenant === 'default') {
          tableRow = await db
            .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
            .bind(nextTableId, nextTableId)
            .first<Record<string, unknown>>()
            .catch(() => null);
        }
      }
      if (!tableRow || !matchesTenantRow(tableRow, targetTenant)) {
        if (body.table_id !== undefined) {
          return c.json({ success: false, error: 'Table not found in tenant' }, 404);
        }
      } else {
        if (tableRow.id !== undefined && tableRow.id !== null) {
          canonicalNextTableId = String(tableRow.id).trim();
        }
        if (!isBookableTableRow(tableRow)) {
          return c.json({ success: false, error: 'Table is unavailable for reservation' }, 400);
        }
        const tableCapacity = Number(tableRow.capacity ?? tableRow.seats ?? 0);
        if (Number.isFinite(tableCapacity) && tableCapacity > 0 && nextPartySize > tableCapacity) {
          return c.json({ success: false, error: 'Party size exceeds table capacity' }, 400);
        }
      }
    }
    const pickNonEmpty = (...vals: unknown[]): string => {
      for (const v of vals) {
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
      return '';
    };
    const prevDate = pickNonEmpty(
      body.date !== undefined ? rsv.date : undefined,
      body.reservation_date !== undefined ? rsv.reservation_date : undefined,
      body.reserved_date !== undefined ? rsv.reserved_date : undefined,
      rsv.date,
      rsv.reservation_date,
      rsv.reserved_date
    );
    const prevTime = pickNonEmpty(
      body.time !== undefined ? rsv.time : undefined,
      body.reservation_time !== undefined ? rsv.reservation_time : undefined,
      body.reserved_time !== undefined ? rsv.reserved_time : undefined,
      rsv.time,
      rsv.reservation_time,
      rsv.reserved_time
    );
    const isDateChanged =
      (body.date !== undefined || body.reservation_date !== undefined || body.reserved_date !== undefined) &&
      nextDate !== prevDate;
    const isTimeChanged =
      (body.time !== undefined || body.reservation_time !== undefined || body.reserved_time !== undefined) &&
      !isSameReservationTime(nextTime, prevTime);
    if ((isDateChanged || isTimeChanged || isReopeningCancelled) && nextDate && nextTime) {
      if ((/^\d{4}-\d{2}-\d{2}$/.test(nextDate) && nextDate < getTodayVN()) || isPastTimeToday(nextDate, nextTime)) {
        return c.json({ success: false, error: 'Cannot book a reservation in the past' }, 400);
      }
    }
    if (hasSlotOrTableMutation && canonicalNextTableId && nextDate && nextTime) {
      let conflictCandidates: Record<string, unknown>[] = [];
      try {
        const res = await db
          .prepare(
            "SELECT * FROM reservations WHERE table_id = ? AND date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated') AND id != ?"
          )
          .bind(canonicalNextTableId, nextDate, id)
          .all<Record<string, unknown>>();
        conflictCandidates = res?.results || [];
      } catch {
        try {
          const res = await db
            .prepare(
              "SELECT * FROM reservations WHERE table_id = ? AND reservation_date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated') AND id != ?"
            )
            .bind(canonicalNextTableId, nextDate, id)
            .all<Record<string, unknown>>();
          conflictCandidates = res?.results || [];
        } catch {
          const res = await db
            .prepare(
              "SELECT * FROM reservations WHERE table_id = ? AND reserved_date = ? AND status IN ('confirmed', 'pending', 'approved', 'seated') AND id != ?"
            )
            .bind(canonicalNextTableId, nextDate, id)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Record<string, unknown>[] }));
          conflictCandidates = res?.results || [];
        }
      }
      const nextTimeMin = parseTimeToMinutes(nextTime);
      for (const row of conflictCandidates) {
        if (!row || String(row.id ?? '') === String(id)) continue;
        const rowTable = String(row.table_id ?? '').trim();
        if (rowTable && rowTable !== canonicalNextTableId && rowTable !== nextTableId) continue;
        const rowDateCandidates = [row.date, row.reservation_date, row.reserved_date]
          .map((v) => String(v ?? '').trim())
          .filter(Boolean);
        if (rowDateCandidates.length > 0 && !rowDateCandidates.includes(nextDate) && !rowDateCandidates.some((d) => d.startsWith(nextDate))) continue;
        const rowTimeCandidates = [row.time, row.reserved_time, row.reservation_time]
          .map((v) => String(v ?? '').trim())
          .filter(Boolean);
        if (rowTimeCandidates.length > 0) {
          const overlaps = rowTimeCandidates.some((t) => {
            if (t === nextTime || t.endsWith(nextTime)) return true;
            const existingMin = parseTimeToMinutes(t);
            return nextTimeMin !== null && existingMin !== null && Math.abs(existingMin - nextTimeMin) < RESERVATION_DURATION_MINUTES;
          });
          if (!overlaps) continue;
        }
        const rowStatus = String(row.status ?? '').trim().toLowerCase();
        if (rowStatus && !ACTIVE_RESERVATION_STATUSES.has(rowStatus)) continue;
        if (await matchesReservationTenant(db, row, targetTenant)) {
          return c.json({ success: false, error: 'Table already reserved for this time slot' }, 409);
        }
      }
    }
  }

  let priorTableStatusForSeat: string | null = null;
  let claimedTableForSeat = false;
  if (nextStatus === 'seated' && canonicalNextTableId && currentStatus !== 'seated') {
    const tblRow = await db
      .prepare("SELECT status FROM cafe_tables WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(canonicalNextTableId, targetTenant)
      .first<{ status?: string }>()
      .catch(() => null);
    const tblStatus = String(tblRow?.status ?? '').trim().toLowerCase();
    if (tblStatus === 'occupied' || tblStatus === 'overdue') {
      return c.json({ success: false, error: 'Table is currently occupied by another guest' }, 409);
    }
    if (tblRow) {
      priorTableStatusForSeat = tblRow.status ? String(tblRow.status) : 'Available';
      const claimRes = await db
        .prepare(
          "UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('occupied', 'overdue') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        )
        .bind(canonicalNextTableId, targetTenant)
        .run()
        .catch(() =>
          targetTenant === 'default'
            ? db
                .prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('occupied', 'overdue')")
                .bind(canonicalNextTableId)
                .run()
            : null
        );
      if (claimRes && claimRes.meta?.changes === 0) {
        return c.json({ success: false, error: 'Table is currently occupied by another guest' }, 409);
      }
      claimedTableForSeat = true;
    }
  }

  const rollbackSeatClaim = async () => {
    if (!claimedTableForSeat || !canonicalNextTableId || !priorTableStatusForSeat) return;
    await db
      .prepare("UPDATE cafe_tables SET status = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(priorTableStatusForSeat, canonicalNextTableId, targetTenant)
      .run()
      .catch(() => undefined);
  };

  const now = new Date().toISOString();
  const effectiveStatus = nextStatus || currentStatus || 'confirmed';
  const prevTableId = rsv.table_id !== undefined && rsv.table_id !== null ? String(rsv.table_id).trim() : '';
  const hasPartySizeUpdate = body.party_size !== undefined || body.guest_count !== undefined;
  const hasDateUpdate = body.date !== undefined || body.reservation_date !== undefined || body.reserved_date !== undefined;
  const hasTimeUpdate = body.time !== undefined || body.reservation_time !== undefined || body.reserved_time !== undefined;
  const customerEdits = customerFields.filter(field => body[field] !== undefined);
  const hasTenantColumn = 'tenant_id' in rsv;
  if (customerEdits.length && !(rsvTenant && hasTenantColumn) && !(!hasTenantColumn && (!rsvTenant || rsvTenant === 'default'))) {
    await rollbackSeatClaim();
    throw new Error('Reservation tenant scope required for customer update');
  }
  const needsAtomicOverlapGuard =
    Boolean(canonicalNextTableId && nextDate && nextTime && ACTIVE_RESERVATION_STATUSES.has(effectiveStatus)) &&
    (hasDateUpdate || hasTimeUpdate || body.table_id !== undefined || isReopeningCancelled);
  const nextTimeMinForGuard = nextTime ? parseTimeToMinutes(nextTime) : null;
  const resolveOverlapCols = (): {
    dateCol: 'date' | 'reservation_date' | 'reserved_date';
    timeCol: 'time' | 'reservation_time' | 'reserved_time';
  } => {
    if ('date' in rsv && 'time' in rsv) return { dateCol: 'date', timeCol: 'time' };
    if ('reservation_date' in rsv && 'reservation_time' in rsv) {
      return { dateCol: 'reservation_date', timeCol: 'reservation_time' };
    }
    if ('reserved_date' in rsv && 'reserved_time' in rsv) {
      return { dateCol: 'reserved_date', timeCol: 'reserved_time' };
    }
    return { dateCol: 'date', timeCol: 'time' };
  };
  const overlapCols = resolveOverlapCols();
  const patchOverlapGuard = needsAtomicOverlapGuard
    ? buildReservationOverlapNotExists(overlapCols.dateCol, overlapCols.timeCol, hasTenantColumn, id)
    : null;
  const patchOverlapSql = patchOverlapGuard ? ` AND ${patchOverlapGuard.sql}` : '';
  const patchOverlapBinds = patchOverlapGuard
    ? patchOverlapGuard.bindArgs(canonicalNextTableId, nextDate, nextTime, nextTimeMinForGuard, targetTenant)
    : [];

  let reservationUpdateResult: { meta?: { changes?: number } } | undefined;
  if (hasPartySizeUpdate || hasDateUpdate || hasTimeUpdate) {
    const knownPartyCols = (['guest_count', 'party_size', 'pax'] as const).filter((col) => col in rsv);
    const knownDateCols = (['date', 'reservation_date', 'reserved_date'] as const).filter((col) => col in rsv);
    const knownTimeCols = (['time', 'reservation_time', 'reserved_time'] as const).filter((col) => col in rsv);
    const hasExactRsvCols =
      (!hasPartySizeUpdate || knownPartyCols.length > 0) &&
      (!hasDateUpdate || knownDateCols.length > 0) &&
      (!hasTimeUpdate || knownTimeCols.length > 0);
    const slotVariants: Array<{
      partyCols: readonly string[];
      dateCols: readonly string[];
      timeCols: readonly string[];
    }> = hasExactRsvCols
      ? [{ partyCols: knownPartyCols, dateCols: knownDateCols, timeCols: knownTimeCols }]
      : [
          { partyCols: ['guest_count'], dateCols: ['date'], timeCols: ['time'] },
          { partyCols: ['party_size'], dateCols: ['reservation_date'], timeCols: ['reservation_time'] },
          { partyCols: ['party_size'], dateCols: ['reserved_date'], timeCols: ['reserved_time'] },
        ];

    let updated = false;
    let lastErr: unknown;
    for (const variant of slotVariants) {
      const setClauses = ['status = ?', 'table_id = COALESCE(?, table_id)'];
      const binds: unknown[] = [effectiveStatus, body.table_id !== undefined ? canonicalNextTableId : null];
      if (hasPartySizeUpdate) {
        for (const col of variant.partyCols) {
          setClauses.push(`${col} = COALESCE(?, ${col})`);
          binds.push(nextPartySize);
        }
      }
      if (hasDateUpdate) {
        for (const col of variant.dateCols) {
          setClauses.push(`${col} = COALESCE(?, ${col})`);
          binds.push(nextDate);
        }
      }
      if (hasTimeUpdate) {
        for (const col of variant.timeCols) {
          setClauses.push(`${col} = COALESCE(?, ${col})`);
          binds.push(nextTime);
        }
      }
      setClauses.push('updated_at = ?');
      binds.push(now);
      const setSql = setClauses.join(', ');
      const variantDateCol = (variant.dateCols[0] ?? overlapCols.dateCol) as 'date' | 'reservation_date' | 'reserved_date';
      const variantTimeCol = (variant.timeCols[0] ?? overlapCols.timeCol) as 'time' | 'reservation_time' | 'reserved_time';
      const variantGuardTenanted = needsAtomicOverlapGuard
        ? buildReservationOverlapNotExists(variantDateCol, variantTimeCol, true, id)
        : null;
      const variantGuardUntenanted = needsAtomicOverlapGuard
        ? buildReservationOverlapNotExists(variantDateCol, variantTimeCol, false, id)
        : null;
      try {
        if (rsvTenant) {
          try {
            const guardSql = variantGuardTenanted ? ` AND ${variantGuardTenanted.sql}` : '';
            const guardBinds = variantGuardTenanted
              ? variantGuardTenanted.bindArgs(canonicalNextTableId, nextDate, nextTime, nextTimeMinForGuard, targetTenant)
              : [];
            reservationUpdateResult = await db
              .prepare(`UPDATE reservations SET ${setSql} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?${guardSql}`)
              .bind(...binds, id, rsvTenant, ...guardBinds)
              .run();
          } catch (innerErr) {
            if (isSlotUniqueViolation(innerErr)) {
              await rollbackSeatClaim();
              return slotAlreadyBooked(c);
            }
            if (rsvTenant !== 'default' || !isNoSuchColumnError(innerErr) || hasTenantColumn) {
              throw innerErr;
            }
            const guardSql = variantGuardUntenanted ? ` AND ${variantGuardUntenanted.sql}` : '';
            const guardBinds = variantGuardUntenanted
              ? variantGuardUntenanted.bindArgs(canonicalNextTableId, nextDate, nextTime, nextTimeMinForGuard, targetTenant)
              : [];
            reservationUpdateResult = await db
              .prepare(`UPDATE reservations SET ${setSql} WHERE id = ?${guardSql}`)
              .bind(...binds, id, ...guardBinds)
              .run();
          }
        } else {
          const guardSql = variantGuardUntenanted ? ` AND ${variantGuardUntenanted.sql}` : '';
          const guardBinds = variantGuardUntenanted
            ? variantGuardUntenanted.bindArgs(canonicalNextTableId, nextDate, nextTime, nextTimeMinForGuard, targetTenant)
            : [];
          reservationUpdateResult = await db
            .prepare(`UPDATE reservations SET ${setSql} WHERE id = ?${guardSql}`)
            .bind(...binds, id, ...guardBinds)
            .run();
        }
        updated = true;
        break;
      } catch (err) {
        if (isSlotUniqueViolation(err)) {
          await rollbackSeatClaim();
          return slotAlreadyBooked(c);
        }
        lastErr = err;
        if (!isNoSuchColumnError(err)) {
          await rollbackSeatClaim();
          throw err;
        }
      }
    }
    if (!updated && lastErr) {
      await rollbackSeatClaim();
      throw lastErr;
    }
  } else if (rsvTenant) {
    try {
      reservationUpdateResult = await db
        .prepare(`UPDATE reservations SET status = ?, table_id = COALESCE(?, table_id), updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?${patchOverlapSql}`)
        .bind(effectiveStatus, body.table_id !== undefined ? canonicalNextTableId : null, now, id, rsvTenant, ...patchOverlapBinds)
        .run();
    } catch (err) {
      if (isSlotUniqueViolation(err)) {
        await rollbackSeatClaim();
        return slotAlreadyBooked(c);
      }
      if (rsvTenant !== 'default') {
        await rollbackSeatClaim();
        throw err;
      }
      try {
        const untenantedGuard = needsAtomicOverlapGuard
          ? buildReservationOverlapNotExists(overlapCols.dateCol, overlapCols.timeCol, false, id)
          : null;
        const untenantedGuardSql = untenantedGuard ? ` AND ${untenantedGuard.sql}` : '';
        const untenantedGuardBinds = untenantedGuard
          ? untenantedGuard.bindArgs(canonicalNextTableId, nextDate, nextTime, nextTimeMinForGuard, targetTenant)
          : [];
        if (body.table_id !== undefined && 'table_id' in rsv) {
          reservationUpdateResult = await db
            .prepare(`UPDATE reservations SET status = ?, table_id = COALESCE(?, table_id), updated_at = ? WHERE id = ?${untenantedGuardSql}`)
            .bind(effectiveStatus, canonicalNextTableId, now, id, ...untenantedGuardBinds)
            .run();
        } else {
          reservationUpdateResult = await db
            .prepare(`UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?${untenantedGuardSql}`)
            .bind(effectiveStatus, now, id, ...untenantedGuardBinds)
            .run();
        }
      } catch (fallbackErr) {
        if (isSlotUniqueViolation(fallbackErr)) {
          await rollbackSeatClaim();
          return slotAlreadyBooked(c);
        }
        await rollbackSeatClaim();
        throw fallbackErr;
      }
    }
  } else {
    try {
      if (body.table_id !== undefined && 'table_id' in rsv) {
        reservationUpdateResult = await db
          .prepare(`UPDATE reservations SET status = ?, table_id = COALESCE(?, table_id), updated_at = ? WHERE id = ?${patchOverlapSql}`)
          .bind(effectiveStatus, canonicalNextTableId, now, id, ...patchOverlapBinds)
          .run();
      } else {
        reservationUpdateResult = await db
          .prepare(`UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?${patchOverlapSql}`)
          .bind(effectiveStatus, now, id, ...patchOverlapBinds)
          .run();
      }
    } catch (err) {
      if (isSlotUniqueViolation(err)) {
        await rollbackSeatClaim();
        return slotAlreadyBooked(c);
      }
      await rollbackSeatClaim();
      throw err;
    }
  }
  if (needsAtomicOverlapGuard && reservationUpdateResult?.meta?.changes === 0) {
    await rollbackSeatClaim();
    return slotAlreadyBooked(c);
  }
  // Keep tenant-scoped customer edits separate from legacy slot-column fallbacks.
  if (customerEdits.length) {
    const assignments = customerEdits.map(field => `${field} = ?`).join(', ');
    const values = customerEdits.map(field => String(body[field]).trim());
    if (rsvTenant && hasTenantColumn) {
      await db
        .prepare(`UPDATE reservations SET ${assignments} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
        .bind(...values, id, rsvTenant)
        .run();
    } else if (!hasTenantColumn && (!rsvTenant || rsvTenant === 'default')) {
      await db
        .prepare(`UPDATE reservations SET ${assignments} WHERE id = ?`)
        .bind(...values, id)
        .run();
    } else {
      throw new Error('Reservation tenant scope required for customer update');
    }
  }
  if (isReopeningCancelled) {
    await db
      .prepare('UPDATE reservations SET cancelled_at = NULL WHERE id = ?')
      .bind(id)
      .run()
      .catch(() => {});
  }

  if (body.table_id !== undefined && prevTableId && canonicalNextTableId && prevTableId !== canonicalNextTableId) {
    await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: false });
    if (nextDate && nextTime && isWithinReservationWindow(nextDate, nextTime) && ACTIVE_RESERVATION_STATUSES.has(effectiveStatus) && effectiveStatus !== 'seated') {
      await db
        .prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(canonicalNextTableId, targetTenant)
        .run()
        .catch(() =>
          targetTenant === 'default'
            ? db.prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available'").bind(canonicalNextTableId).run()
            : undefined
        );
    }
  }

  if (nextStatus === 'cancelled' || nextStatus === 'completed' || nextStatus === 'no_show' || nextStatus === 'rejected') {
    await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: true });
  } else if (nextStatus === 'seated' && canonicalNextTableId) {
    if (!claimedTableForSeat) {
      await db
        .prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(canonicalNextTableId, targetTenant)
        .run()
        .catch(() =>
          targetTenant === 'default'
            ? db.prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ?").bind(canonicalNextTableId).run()
            : undefined
        );
    }
    await ensureActiveTableSession(db, canonicalNextTableId, targetTenant, nextPartySize || 2, id);
  }

  return c.json({
    success: true,
    data: {
      id,
      status: effectiveStatus,
      table_id: canonicalNextTableId || null,
      party_size: nextPartySize,
      guest_count: nextPartySize,
      date: nextDate || null,
      time: nextTime || null,
      reservation_date: nextDate || null,
      reservation_time: nextTime || null,
    },
  });
});

// PATCH /api/reservations/:id/status — update reservation status with terminal state guard
reservationsRouter.patch('/:id/status', optionalAuth() as any, requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');

  let rsv: Record<string, unknown> | null = null;
  try {
    rsv = await db
      .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
      .bind(id, tenantId, tenantId)
      .first<Record<string, unknown>>();
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  if (!rsv && (tenantId === 'default' || tenantId === '*')) {
    rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
  }
  if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
    return c.json({ success: false, error: 'Reservation not found' }, 404);
  }

  const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
  if (TERMINAL_RESERVATION_STATUSES.has(currentStatus)) {
    return c.json({ success: false, error: `Cannot modify a ${currentStatus} reservation` }, 409);
  }

  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const nextStatus = body.status !== undefined ? String(body.status).trim().toLowerCase() : '';
  if (!nextStatus) {
    return c.json({ success: false, error: 'status is required' }, 400);
  }
  if (!ALL_RESERVATION_STATUSES.has(nextStatus)) {
    return c.json({ success: false, error: `Invalid reservation status: ${nextStatus}` }, 400);
  }

  const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
  const targetTenant = rsvTenant || 'default';

  let priorTableStatusForSeat: string | null = null;
  let claimedTableForSeat = false;
  if (nextStatus === 'seated' && rsv.table_id && currentStatus !== 'seated') {
    const tblRow = await db
      .prepare("SELECT status FROM cafe_tables WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(rsv.table_id, targetTenant)
      .first<{ status?: string }>()
      .catch(() => null);
    const tblStatus = String(tblRow?.status ?? '').trim().toLowerCase();
    if (tblStatus === 'occupied' || tblStatus === 'overdue') {
      return c.json({ success: false, error: 'Table is currently occupied by another guest' }, 409);
    }
    if (tblRow) {
      priorTableStatusForSeat = tblRow.status ? String(tblRow.status) : 'Available';
      const claimRes = await db
        .prepare(
          "UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('occupied', 'overdue') AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
        )
        .bind(rsv.table_id, targetTenant)
        .run()
        .catch(() =>
          targetTenant === 'default'
            ? db
                .prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('occupied', 'overdue')")
                .bind(rsv.table_id)
                .run()
            : null
        );
      if (claimRes && claimRes.meta?.changes === 0) {
        return c.json({ success: false, error: 'Table is currently occupied by another guest' }, 409);
      }
      claimedTableForSeat = true;
    }
  }

  const now = new Date().toISOString();

  try {
    if (rsvTenant) {
      await db
        .prepare("UPDATE reservations SET status = ?, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(nextStatus, now, id, rsvTenant)
        .run()
        .catch((err) => {
          if (rsvTenant !== 'default') throw err;
          return db.prepare('UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?').bind(nextStatus, now, id).run();
        });
    } else {
      await db.prepare('UPDATE reservations SET status = ?, updated_at = ? WHERE id = ?').bind(nextStatus, now, id).run();
    }
  } catch (err) {
    if (claimedTableForSeat && rsv.table_id && priorTableStatusForSeat) {
      await db
        .prepare("UPDATE cafe_tables SET status = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(priorTableStatusForSeat, rsv.table_id, targetTenant)
        .run()
        .catch(() => undefined);
    }
    throw err;
  }

  if (TERMINAL_RESERVATION_STATUSES.has(nextStatus)) {
    await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: true });
  } else if (nextStatus === 'seated' && rsv.table_id) {
    if (!claimedTableForSeat) {
      await db
        .prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(rsv.table_id, targetTenant)
        .run()
        .catch(() =>
          targetTenant === 'default'
            ? db.prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ?").bind(rsv.table_id).run()
            : undefined
        );
    }
    await ensureActiveTableSession(db, String(rsv.table_id), targetTenant, Number(rsv.guest_count ?? rsv.party_size ?? 2), id);
  }

  return c.json({ success: true, data: { id, status: nextStatus } });
});

// POST /api/reservations/:id/cancel — cancel a reservation and release table if no active session
reservationsRouter.post('/:id/cancel', optionalAuth() as any, requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');

  let rsv: Record<string, unknown> | null = null;
  try {
    rsv = await db
      .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
      .bind(id, tenantId, tenantId)
      .first<Record<string, unknown>>();
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  if (!rsv && (tenantId === 'default' || tenantId === '*')) {
    rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
  }
  if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
    return c.json({ success: false, error: 'Reservation not found' }, 404);
  }

  const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
  if (TERMINAL_RESERVATION_STATUSES.has(currentStatus)) {
    return c.json({ success: false, error: `Cannot cancel a ${currentStatus} reservation` }, 409);
  }

  const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
  const now = new Date().toISOString();
  if (rsvTenant) {
    await db
      .prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(now, id, rsvTenant)
      .run()
      .catch((err) => {
        if (rsvTenant !== 'default') throw err;
        return db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now, id).run();
      });
  } else {
    await db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now, id).run();
  }

  await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: true, preferLowercaseAvailable: true });
  return c.json({ success: true, data: { id, status: 'cancelled' }, message: 'Reservation cancelled' });
});

// POST /api/reservations/waitlist/:id/seat — seat a waitlist entry onto an available table
reservationsRouter.post('/waitlist/:id/seat', requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;

  let entry: Record<string, unknown> | null = null;
  let sourceTable: 'waitlist' | 'reservation_waitlist' | 'reservations' = 'waitlist';
  for (const tblName of ['waitlist', 'reservation_waitlist', 'reservations'] as const) {
    if (tenantId !== '*') {
      try {
        const found = await db
          .prepare(`SELECT * FROM ${tblName} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
          .bind(id, tenantId)
          .first<Record<string, unknown>>();
        if (found) {
          entry = found;
          sourceTable = tblName;
          break;
        }
      } catch {
        if (tenantId === 'default') {
          const found = await db
            .prepare(`SELECT * FROM ${tblName} WHERE id = ?`)
            .bind(id)
            .first<Record<string, unknown>>()
            .catch(() => null);
          if (found && matchesTenantRow(found, tenantId)) {
            entry = found;
            sourceTable = tblName;
            break;
          }
        }
      }
    } else {
      const found = await db
        .prepare(`SELECT * FROM ${tblName} WHERE id = ?`)
        .bind(id)
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (found) {
        entry = found;
        sourceTable = tblName;
        break;
      }
    }
  }

  if (!entry || !matchesTenantRow(entry, tenantId)) {
    return c.json({ success: false, error: 'Waitlist entry not found' }, 404);
  }
  const effectiveTenant =
    tenantId === '*' || tenantId.toLowerCase() === 'hq'
      ? (entry.tenant_id &&
         String(entry.tenant_id).trim() &&
         String(entry.tenant_id).trim() !== '*' &&
         String(entry.tenant_id).trim().toLowerCase() !== 'hq'
          ? String(entry.tenant_id).trim()
          : 'default')
      : tenantId;
  const entryStatus = String(entry.status ?? '').trim().toLowerCase();
  if (TERMINAL_RESERVATION_STATUSES.has(entryStatus) || entryStatus === 'seated') {
    return c.json({ success: false, error: `Waitlist entry is already ${entryStatus}` }, 409);
  }

  const tableId = String(body.table_id ?? entry?.table_id ?? '').trim();
  if (!tableId) {
    return c.json({ success: false, error: 'table_id is required' }, 400);
  }

  let tableRow: Record<string, unknown> | null = null;
  try {
    tableRow = await db
      .prepare("SELECT * FROM cafe_tables WHERE (id = ? OR table_number = ?) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(tableId, tableId, effectiveTenant)
      .first<Record<string, unknown>>();
  } catch {
    try {
      tableRow = await db
        .prepare("SELECT * FROM cafe_tables WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(tableId, effectiveTenant)
        .first<Record<string, unknown>>();
    } catch {
      if (effectiveTenant === 'default') {
        tableRow = await db
          .prepare('SELECT * FROM cafe_tables WHERE id = ? OR table_number = ?')
          .bind(tableId, tableId)
          .first<Record<string, unknown>>()
          .catch(() =>
            db
              .prepare('SELECT * FROM cafe_tables WHERE id = ?')
              .bind(tableId)
              .first<Record<string, unknown>>()
              .catch(() => null)
          );
      }
    }
  }
  if (!tableRow || !matchesTenantRow(tableRow, effectiveTenant)) {
    return c.json({ success: false, error: 'Table not found in tenant' }, 404);
  }

  if (!isBookableTableRow(tableRow)) {
    return c.json({ success: false, error: 'Table is in maintenance or out of order' }, 400);
  }
  const tableStatus = String(tableRow.status ?? 'available').trim().toLowerCase();
  if (tableStatus !== 'available' && tableStatus !== 'free') {
    return c.json({ success: false, error: 'Table is not available for seating' }, 409);
  }

  const partySize = Number(body.party_size ?? body.guest_count ?? entry?.party_size ?? entry?.guest_count ?? entry?.pax ?? 1);
  const tableCapacity = Number(tableRow.capacity ?? tableRow.seats ?? 0);
  if (Number.isFinite(tableCapacity) && tableCapacity > 0 && partySize > tableCapacity) {
    return c.json({ success: false, error: 'Party size exceeds table capacity' }, 400);
  }

  const canonicalTableId = String(tableRow.id ?? tableId);
  if (entry) {
    try {
      await db
        .prepare(`UPDATE ${sourceTable} SET status = 'seated', table_id = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
        .bind(canonicalTableId, id, effectiveTenant)
        .run();
    } catch {
      try {
        await db
          .prepare(`UPDATE ${sourceTable} SET status = 'seated' WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
          .bind(id, effectiveTenant)
          .run();
      } catch {
        if (effectiveTenant === 'default') {
          await db
            .prepare(`UPDATE ${sourceTable} SET status = 'seated' WHERE id = ?`)
            .bind(id)
            .run()
            .catch(() => undefined);
        }
      }
    }
  }

  await db
    .prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
    .bind(canonicalTableId, effectiveTenant)
    .run()
    .catch((err) => {
      if (effectiveTenant !== 'default') throw err;
      return db.prepare("UPDATE cafe_tables SET status = 'Occupied' WHERE id = ?").bind(canonicalTableId).run();
    });
  await ensureActiveTableSession(
    db,
    canonicalTableId,
    effectiveTenant,
    partySize || 2,
    sourceTable === 'reservations' ? id : undefined
  );

  return c.json({
    success: true,
    data: { id, table_id: canonicalTableId, status: 'seated', party_size: partySize },
  });
});

// PATCH /api/reservations/:id/approve
reservationsRouter.patch('/:id/approve', requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');

  let rsv: Record<string, unknown> | null = null;
  try {
    rsv = await db
      .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
      .bind(id, tenantId, tenantId)
      .first<Record<string, unknown>>();
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  if (!rsv && (tenantId === 'default' || tenantId === '*')) {
    rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
  }
  if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
    return c.json({ success: false, error: 'Reservation not found' }, 404);
  }

  const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
  if (TERMINAL_RESERVATION_STATUSES.has(currentStatus)) {
    return c.json({ success: false, error: `Cannot approve a ${currentStatus} reservation` }, 409);
  }

  const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
  const now = new Date().toISOString();
  if (rsvTenant) {
    await db
      .prepare("UPDATE reservations SET status = 'confirmed', updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(now, id, rsvTenant)
      .run()
      .catch(() =>
        rsvTenant === 'default'
          ? db.prepare("UPDATE reservations SET status = 'confirmed', updated_at = ? WHERE id = ?").bind(now, id).run()
          : undefined
      );
  } else {
    await db.prepare("UPDATE reservations SET status = 'confirmed', updated_at = ? WHERE id = ?").bind(now, id).run();
  }
  const rsvDate = String(rsv.date ?? rsv.reservation_date ?? '').trim();
  const rsvTime = String(rsv.time ?? rsv.reservation_time ?? '').trim();
  if (rsv.table_id && rsvDate && rsvTime && isWithinReservationWindow(rsvDate, rsvTime)) {
    const targetTenant = rsvTenant || 'default';
    await db
      .prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available' AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(rsv.table_id, targetTenant)
      .run()
      .catch(() =>
        targetTenant === 'default'
          ? db.prepare("UPDATE cafe_tables SET status = 'Reserved' WHERE id = ? AND LOWER(TRIM(COALESCE(status, ''))) = 'available'").bind(rsv.table_id).run()
          : undefined
      );
  }
  return c.json({ success: true, message: 'Reservation confirmed' });
});

// PATCH /api/reservations/:id/reject
reservationsRouter.patch('/:id/reject', requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');

  let rsv: Record<string, unknown> | null = null;
  try {
    rsv = await db
      .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
      .bind(id, tenantId, tenantId)
      .first<Record<string, unknown>>();
  } catch {
    if (tenantId === 'default' || tenantId === '*') {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  if (!rsv && (tenantId === 'default' || tenantId === '*')) {
    rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
  }
  if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
    return c.json({ success: false, error: 'Reservation not found' }, 404);
  }

  const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
  if (TERMINAL_RESERVATION_STATUSES.has(currentStatus)) {
    return c.json({ success: false, error: `Cannot reject a ${currentStatus} reservation` }, 409);
  }

  const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
  const now = new Date().toISOString();
  if (rsvTenant) {
    await db
      .prepare("UPDATE reservations SET status = 'rejected', updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(now, id, rsvTenant)
      .run()
      .catch(() =>
        rsvTenant === 'default'
          ? db.prepare("UPDATE reservations SET status = 'rejected', updated_at = ? WHERE id = ?").bind(now, id).run()
          : undefined
      );
  } else {
    await db.prepare("UPDATE reservations SET status = 'rejected', updated_at = ? WHERE id = ?").bind(now, id).run();
  }

  await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: true });
  return c.json({ success: true, message: 'Reservation rejected' });
});

// DELETE /api/reservations/:id
reservationsRouter.delete(
  '/:id',
  optionalAuth() as any,
  (async (c: any, next: () => Promise<void>) => {
    const existingUser = c.get?.('user') as { id?: string; sub?: string; role?: string } | undefined;
    if (existingUser && String(existingUser.role || '').trim().toLowerCase() === 'customer') {
      const tenantErr = verifyReservationStaffTenant(c);
      if (tenantErr) return tenantErr;
      return next();
    }
    return (requireReservationStaff() as any)(c, next);
  }) as any,
  async (c) => {
    const db = c.env.AURA_DB;
    const tenantId = resolveRequestTenantId(c);
    const id = c.req.param('id');
    const user = c.get('user' as never) as { id?: string; sub?: string; role?: string } | undefined;
    const isCustomer = String(user?.role || '').trim().toLowerCase() === 'customer';

    let rsv: Record<string, unknown> | null = null;
    try {
      rsv = await db
        .prepare("SELECT * FROM reservations WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)")
        .bind(id, tenantId, tenantId)
        .first<Record<string, unknown>>();
    } catch {
      if (tenantId === 'default' || tenantId === '*') {
        rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>();
      }
    }
    if (!rsv && (tenantId === 'default' || tenantId === '*')) {
      rsv = await db.prepare('SELECT * FROM reservations WHERE id = ?').bind(id).first<Record<string, unknown>>().catch(() => null);
    }
    if (!rsv || !(await matchesReservationTenant(db, rsv, tenantId))) {
      return c.json({ success: false, error: 'Reservation not found' }, 404);
    }

    if (isCustomer) {
      const callerId = String(user?.id ?? user?.sub ?? '').trim();
      const ownerId = String(rsv.customer_id ?? '').trim();
      let isOwner = Boolean(callerId && ownerId && ownerId === callerId);
      if (!isOwner && callerId && !ownerId) {
        // Fallback for legacy reservations without customer_id: match normalized phone within the same tenant
        const rsvPhone = normalizePhoneForMatch(String(rsv.customer_phone ?? rsv.guest_phone ?? rsv.phone ?? ''));
        let callerPhone = normalizePhoneForMatch(String((user as { phone?: string } | undefined)?.phone ?? ''));
        if (!callerPhone) {
          const lookupTenant =
            resolveEffectiveRsvTenant(rsv, tenantId) ||
            (tenantId && tenantId !== '*' && tenantId.toLowerCase() !== 'hq' ? tenantId : 'default');
          let custRow: { phone?: string | null; tenant_id?: string | null } | null = null;
          try {
            custRow = await db
              .prepare("SELECT phone, tenant_id FROM customers WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1")
              .bind(callerId, lookupTenant)
              .first<{ phone?: string | null; tenant_id?: string | null }>();
          } catch (err) {
            if (lookupTenant === 'default' && isNoSuchColumnError(err)) {
              custRow = await db
                .prepare('SELECT phone FROM customers WHERE id = ? LIMIT 1')
                .bind(callerId)
                .first<{ phone?: string | null }>()
                .catch(() => null);
            }
          }
          if (custRow && (!('tenant_id' in custRow) || matchesTenantRow(custRow as Record<string, unknown>, lookupTenant))) {
            callerPhone = normalizePhoneForMatch(String(custRow.phone ?? ''));
          }
        }
        if (rsvPhone && !/^0+$/.test(rsvPhone) && callerPhone && rsvPhone === callerPhone) {
          isOwner = true;
        }
      }
      if (!isOwner) {
        return c.json({ success: false, error: 'Forbidden' }, 403);
      }
    }

    const currentStatus = String(rsv.status ?? '').trim().toLowerCase();
    if (isCustomer && currentStatus === 'seated') {
      return c.json({ success: false, error: 'Cannot cancel a seated reservation' }, 400);
    }
    if (TERMINAL_RESERVATION_STATUSES.has(currentStatus)) {
      return c.json({ success: false, error: `Cannot cancel a ${currentStatus} reservation` }, isCustomer ? 400 : 409);
    }

    const rsvTenant = resolveEffectiveRsvTenant(rsv, tenantId);
    const now = new Date().toISOString();
    if (rsvTenant) {
      await db
        .prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(now, id, rsvTenant)
        .run()
        .catch(() =>
          rsvTenant === 'default'
            ? db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now, id).run()
            : undefined
        );
    } else {
      await db.prepare("UPDATE reservations SET status = 'cancelled', updated_at = ? WHERE id = ?").bind(now, id).run();
    }

    await releaseTableIfEligible(db, rsv, rsvTenant, { allowOccupiedRelease: true });
    return c.json({ success: true, message: 'Reservation cancelled' });
  }
);

export const waitlistRouter = new Hono<{ Bindings: Env }>();

const waitlistCreateSchema = z.object({
  customer_name: z.string().trim().min(1, 'Tên khách không được để trống').max(100),
  customer_phone: z.string().trim().min(8).max(20).refine(isValidReservationPhone, 'Số điện thoại không hợp lệ'),
  party_size: z.number().int().min(1).max(200).optional(),
  guest_count: z.number().int().min(1).max(200).optional(),
  zone: z.string().trim().max(50).optional(),
  notes: z.string().max(500).optional(),
});

const waitlistUpdateSchema = z.object({
  status: z.enum(['waiting', 'notified', 'seated', 'cancelled', 'no_show']).optional(),
  party_size: z.number().int().min(1).max(200).optional(),
  zone: z.string().trim().max(50).optional(),
  notes: z.string().max(500).optional(),
});

waitlistRouter.get('/', optionalAuth() as any, requireReservationStaff() as any, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const statusFilter = c.req.query('status')?.trim();
  let rows: Record<string, unknown>[] = [];
  try {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (tenantId !== '*') {
      clauses.push("COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?");
      params.push(tenantId);
    }
    if (statusFilter) {
      clauses.push('status = ?');
      params.push(statusFilter);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await db
      .prepare(`SELECT * FROM waitlist ${where} ORDER BY created_at ASC`)
      .bind(...params)
      .all<Record<string, unknown>>();
    rows = (res.results || []).filter((r) => matchesTenantRow(r, tenantId));
  } catch {
    rows = [];
  }
  return c.json({ success: true, data: rows });
});

waitlistRouter.post('/', optionalAuth() as never, requireReservationStaff() as never, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const effectiveTenant = tenantId === '*' ? 'default' : tenantId;
  const rawBody = await c.req.json().catch(() => null);
  const parsed = waitlistCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid waitlist payload' }, 400);
  }
  const { customer_name, customer_phone, party_size, guest_count, zone, notes } = parsed.data;
  const id = `wl_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const size = party_size ?? guest_count ?? 2;
  await db
    .prepare(
      `INSERT INTO waitlist (id, tenant_id, customer_name, customer_phone, party_size, zone, notes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`
    )
    .bind(id, effectiveTenant, customer_name, customer_phone, size, zone || 'indoor', notes || null, now, now)
    .run();
  return c.json(
    {
      success: true,
      data: {
        id,
        tenant_id: effectiveTenant,
        customer_name,
        customer_phone,
        party_size: size,
        zone: zone || 'indoor',
        notes: notes || null,
        status: 'waiting',
        created_at: now,
        updated_at: now,
      },
    },
    201
  );
});

waitlistRouter.patch('/:id', optionalAuth() as never, requireReservationStaff() as never, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');
  const rawBody = await c.req.json().catch(() => null);
  const parsed = waitlistUpdateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid waitlist update payload' }, 400);
  }
  let existing: Record<string, unknown> | null = null;
  if (tenantId !== '*') {
    try {
      existing = await db
        .prepare("SELECT * FROM waitlist WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(id, tenantId)
        .first<Record<string, unknown>>();
    } catch (err) {
      if (tenantId === 'default' && isNoSuchColumnError(err)) {
        existing = await db
          .prepare('SELECT * FROM waitlist WHERE id = ?')
          .bind(id)
          .first<Record<string, unknown>>()
          .catch(() => null);
      }
    }
  } else {
    existing = await db
      .prepare('SELECT * FROM waitlist WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>()
      .catch(() => null);
  }
  if (!existing || !matchesTenantRow(existing, tenantId)) {
    return c.json({ success: false, error: 'Waitlist entry not found' }, 404);
  }
  const existingStatus = String(existing.status ?? '').trim().toLowerCase();
  if (existingStatus === 'seated' || existingStatus === 'cancelled') {
    return c.json({ success: false, error: `Cannot modify a ${existingStatus} waitlist entry` }, 409);
  }
  const effectiveTenant =
    tenantId === '*'
      ? (String(existing.tenant_id ?? '').trim() || 'default')
      : tenantId;
  const now = new Date().toISOString();
  const sets: string[] = ['updated_at = ?'];
  const params: unknown[] = [now];
  if (parsed.data.status !== undefined) {
    sets.push('status = ?');
    params.push(parsed.data.status);
    if (parsed.data.status === 'notified') {
      sets.push('notified_at = ?');
      params.push(now);
    } else if (parsed.data.status === 'seated') {
      sets.push('seated_at = ?');
      params.push(now);
    }
  }
  if (parsed.data.party_size !== undefined) {
    sets.push('party_size = ?');
    params.push(parsed.data.party_size);
  }
  if (parsed.data.zone !== undefined) {
    sets.push('zone = ?');
    params.push(parsed.data.zone);
  }
  if (parsed.data.notes !== undefined) {
    sets.push('notes = ?');
    params.push(parsed.data.notes);
  }
  try {
    await db
      .prepare(`UPDATE waitlist SET ${sets.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`)
      .bind(...params, id, effectiveTenant)
      .run();
  } catch (err) {
    if (effectiveTenant !== 'default' || !isNoSuchColumnError(err)) throw err;
    await db.prepare(`UPDATE waitlist SET ${sets.join(', ')} WHERE id = ?`).bind(...params, id).run();
  }
  let updated: Record<string, unknown> | null = null;
  try {
    updated = await db
      .prepare("SELECT * FROM waitlist WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(id, effectiveTenant)
      .first<Record<string, unknown>>();
  } catch (err) {
    if (effectiveTenant === 'default' && isNoSuchColumnError(err)) {
      updated = await db.prepare('SELECT * FROM waitlist WHERE id = ?').bind(id).first<Record<string, unknown>>();
    }
  }
  return c.json({ success: true, data: updated });
});

waitlistRouter.delete('/:id', optionalAuth() as never, requireReservationStaff() as never, async (c) => {
  const db = c.env.AURA_DB;
  const tenantId = resolveRequestTenantId(c);
  const id = c.req.param('id');
  let existing: Record<string, unknown> | null = null;
  if (tenantId !== '*') {
    try {
      existing = await db
        .prepare("SELECT * FROM waitlist WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
        .bind(id, tenantId)
        .first<Record<string, unknown>>();
    } catch (err) {
      if (tenantId === 'default' && isNoSuchColumnError(err)) {
        existing = await db
          .prepare('SELECT * FROM waitlist WHERE id = ?')
          .bind(id)
          .first<Record<string, unknown>>()
          .catch(() => null);
      }
    }
  } else {
    existing = await db
      .prepare('SELECT * FROM waitlist WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>()
      .catch(() => null);
  }
  if (!existing || !matchesTenantRow(existing, tenantId)) {
    return c.json({ success: false, error: 'Waitlist entry not found' }, 404);
  }
  const existingStatus = String(existing.status ?? '').trim().toLowerCase();
  if (existingStatus === 'seated' || existingStatus === 'cancelled') {
    return c.json({ success: false, error: `Cannot delete a ${existingStatus} waitlist entry` }, 409);
  }
  const effectiveTenant =
    tenantId === '*'
      ? (String(existing.tenant_id ?? '').trim() || 'default')
      : tenantId;
  try {
    await db
      .prepare("DELETE FROM waitlist WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?")
      .bind(id, effectiveTenant)
      .run();
  } catch (err) {
    if (effectiveTenant !== 'default' || !isNoSuchColumnError(err)) throw err;
    await db.prepare('DELETE FROM waitlist WHERE id = ?').bind(id).run();
  }
  return c.json({ success: true, message: 'Waitlist entry deleted' });
});
