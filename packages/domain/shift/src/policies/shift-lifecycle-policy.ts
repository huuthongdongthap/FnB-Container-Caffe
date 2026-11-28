/**
 * Canonical Shift, Staff & POS Lifecycle Policy
 * Flow: STAFF → SHIFT OPEN → POS SALES → ORDER → PAYMENT → SHIFT CLOSE → RECONCILIATION
 * Invariants: Single active shift per operator; opening cash server-recorded;
 * closed shifts immutable; explicit variance calculation; server-authoritative payments.
 */
import type { D1Database } from '@cloudflare/workers-types';
import type { StaffRole } from '@aura/domain-staff';
import type {
  OpenShiftInput,
  PosSaleInput,
  CloseShiftInput,
  ShiftRecord,
} from '../model/shift-pos-types';

const recordedShiftOrderKeys = new WeakMap<object, Set<string>>();

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(msg);
}

function isSchemaFallbackError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table|no such column|has no column named|datatype mismatch|NOT NULL constraint failed:\s*staff_shifts\.(date|staff_email)/i.test(
    msg
  );
}

function getRecordedShiftOrderSet(db: D1Database): Set<string> {
  const key = db as unknown as object;
  let set = recordedShiftOrderKeys.get(key);
  if (!set) {
    set = new Set<string>();
    recordedShiftOrderKeys.set(key, set);
  }
  return set;
}

export function canStaffOperateShift(role: StaffRole): boolean {
  const roleStr = String(role);
  return (
    roleStr === 'owner' ||
    roleStr === 'admin' ||
    roleStr === 'manager' ||
    roleStr === 'supervisor' ||
    roleStr === 'staff' ||
    roleStr === 'cashier' ||
    roleStr === 'barista' ||
    roleStr === 'chef' ||
    roleStr === 'kitchen'
  );
}

export async function openCanonicalShift(
  db: D1Database,
  input: OpenShiftInput
): Promise<{ ok: boolean; shift?: ShiftRecord; error?: string }> {
  if (!canStaffOperateShift(input.role)) {
    return { ok: false, error: 'unauthorized_role' };
  }
  if (!input.staffId || typeof input.staffId !== 'string' || !input.staffId.trim()) {
    return { ok: false, error: 'invalid_staff_id' };
  }
  if (typeof input.openingCash !== 'number' || !Number.isFinite(input.openingCash) || input.openingCash < 0) {
    return { ok: false, error: 'invalid_opening_cash' };
  }

  const operatingUnit = (input.operatingUnitId || '').trim() || 'main_store';
  const rawInputTenant = (input.tenantId || '').trim();
  const rawTenant = rawInputTenant === 'hq' ? '*' : rawInputTenant;
  const effectiveTenant = !rawTenant || rawTenant === '*' ? 'default' : rawTenant;
  const existingCandidates: Array<() => ReturnType<D1Database['prepare']>> = [
    () =>
      db.prepare(
        `SELECT id FROM staff_shifts
         WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '')
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
         LIMIT 1`
      ).bind(input.staffId, effectiveTenant),
    () =>
      db.prepare(
        `SELECT id FROM shifts
         WHERE staff_id = ? AND (clock_out IS NULL AND actual_end IS NULL)
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
         LIMIT 1`
      ).bind(input.staffId, effectiveTenant),
  ];
  if (effectiveTenant === 'default') {
    existingCandidates.push(
      () =>
        db.prepare(
          `SELECT id FROM staff_shifts
           WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '') LIMIT 1`
        ).bind(input.staffId),
      () =>
        db.prepare(
          `SELECT id FROM shifts
           WHERE staff_id = ? AND (clock_out IS NULL AND actual_end IS NULL) LIMIT 1`
        ).bind(input.staffId)
    );
  }
  let existing: { id: string } | null = null;
  for (const buildLookup of existingCandidates) {
    try {
      existing = await buildLookup().first<{ id: string }>();
      break;
    } catch (err) {
      if (!isSchemaFallbackError(err)) {
        return { ok: false, error: 'shift_lookup_failed' };
      }
    }
  }

  if (existing) {
    return { ok: false, error: 'duplicate_active_shift' };
  }

  const now = new Date().toISOString();
  const shiftId = `shift_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const shift: ShiftRecord = {
    id: shiftId,
    staff_id: input.staffId,
    staff_name: input.staffName,
    role: input.role,
    operating_unit_id: operatingUnit,
    tenant_id: effectiveTenant,
    clock_in: now,
    clock_out: null,
    status: 'open',
    opening_cash: input.openingCash,
    expected_cash: null,
    actual_cash: null,
    cash_variance: null,
    total_sales: 0,
    cash_sales: 0,
    online_sales: 0,
    order_count: 0,
    notes: input.notes || null,
    created_at: now,
    updated_at: now,
  };

  const today = now.slice(0, 10);
  const runInsertCheckDuplicate = (
    info: { meta?: { changes?: number; last_row_id?: number }; changes?: number } | null | undefined,
    useAutoId: boolean
  ): 'inserted' | 'duplicate' => {
    const changes = info?.meta?.changes ?? info?.changes;
    if (changes !== undefined && Number(changes) === 0) {
      return 'duplicate';
    }
    // Only adopt SQLite's last_row_id when the INSERT omitted `id` (auto-increment legacy schema).
    // On TEXT PRIMARY KEY tables, SQLite still populates internal rowid in last_row_id.
    if (useAutoId && info?.meta?.last_row_id) {
      shift.id = String(info.meta.last_row_id);
    }
    return 'inserted';
  };

  const tryOpenInsert = async (
    stmt: ReturnType<D1Database['prepare']>,
    useAutoId: boolean
  ): Promise<'inserted' | 'duplicate' | 'schema_mismatch'> => {
    try {
      const info = (await stmt.run()) as { meta?: { changes?: number; last_row_id?: number }; changes?: number } | null;
      return runInsertCheckDuplicate(info, useAutoId);
    } catch (err) {
      if (isUniqueConstraintError(err)) return 'duplicate';
      if (isSchemaFallbackError(err)) return 'schema_mismatch';
      throw err;
    }
  };

  const insertCandidates: Array<{ build: () => ReturnType<D1Database['prepare']>; autoId?: boolean }> = [
    {
      build: () =>
        db.prepare(
          `INSERT INTO staff_shifts (
            id, staff_id, staff_name, role, operating_unit_id, clock_in,
            clock_out, status, opening_cash, total_sales, cash_sales,
            online_sales, order_count, notes, created_at, updated_at, tenant_id
          )
          SELECT ?, ?, ?, ?, ?, ?, NULL, 'open', ?, 0, 0, 0, 0, ?, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM staff_shifts
            WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '')
              AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
          )`
        ).bind(
          shift.id, shift.staff_id, shift.staff_name, shift.role,
          shift.operating_unit_id, shift.clock_in, shift.opening_cash,
          shift.notes, now, now, effectiveTenant, shift.staff_id, effectiveTenant
        ),
    },
  ];

  if (effectiveTenant === 'default') {
    insertCandidates.push({
      build: () =>
        db.prepare(
          `INSERT INTO staff_shifts (
            id, staff_id, staff_name, role, operating_unit_id, clock_in,
            clock_out, status, opening_cash, total_sales, cash_sales,
            online_sales, order_count, notes, created_at, updated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, NULL, 'open', ?, 0, 0, 0, 0, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM staff_shifts
            WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '')
          )`
        ).bind(
          shift.id, shift.staff_id, shift.staff_name, shift.role,
          shift.operating_unit_id, shift.clock_in, shift.opening_cash,
          shift.notes, now, now, shift.staff_id
        ),
    });
  }

  insertCandidates.push({
    autoId: true,
    build: () =>
      db.prepare(
        `INSERT INTO staff_shifts (
          staff_id, staff_name, role, date, operating_unit_id, tenant_id, clock_in,
          clock_out, status, opening_cash, total_sales, cash_sales,
          online_sales, order_count, notes, created_at, updated_at
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, NULL, 'open', ?, 0, 0, 0, 0, ?, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM staff_shifts
          WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '')
            AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
        )`
      ).bind(
        shift.staff_id, shift.staff_name, shift.role, today,
        shift.operating_unit_id, effectiveTenant, shift.clock_in, shift.opening_cash,
        shift.notes, now, now, shift.staff_id, effectiveTenant
      ),
  });

  if (effectiveTenant === 'default') {
    insertCandidates.push({
      autoId: true,
      build: () =>
        db.prepare(
          `INSERT INTO staff_shifts (
            staff_id, staff_name, role, date, operating_unit_id, clock_in,
            clock_out, status, opening_cash, total_sales, cash_sales,
            online_sales, order_count, notes, created_at, updated_at
          )
          SELECT ?, ?, ?, ?, ?, ?, NULL, 'open', ?, 0, 0, 0, 0, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM staff_shifts
            WHERE staff_id = ? AND status = 'open' AND (clock_out IS NULL OR clock_out = '')
          )`
        ).bind(
          shift.staff_id, shift.staff_name, shift.role, today,
          shift.operating_unit_id, shift.clock_in, shift.opening_cash,
          shift.notes, now, now, shift.staff_id
        ),
    });
  }

  insertCandidates.push(
    {
      build: () =>
        db.prepare(
          `INSERT INTO shifts (id, staff_id, staff_name, tenant_id, clock_in, date, notes)
           SELECT ?, ?, ?, ?, ?, ?, ?
           WHERE NOT EXISTS (
             SELECT 1 FROM shifts
             WHERE staff_id = ? AND clock_out IS NULL
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           )`
        ).bind(shift.id, shift.staff_id, shift.staff_name, effectiveTenant, shift.clock_in, today, shift.notes || '', shift.staff_id, effectiveTenant),
    },
    {
      build: () =>
        db.prepare(
          `INSERT INTO shifts (id, staff_id, staff_name, tenant_id, date, start_time, end_time, actual_start, status, notes)
           SELECT ?, ?, ?, ?, ?, ?, '23:59', ?, 'active', ?
           WHERE NOT EXISTS (
             SELECT 1 FROM shifts
             WHERE staff_id = ? AND actual_end IS NULL AND LOWER(COALESCE(status, '')) NOT IN ('completed', 'closed')
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
           )`
        ).bind(shift.id, shift.staff_id, shift.staff_name, effectiveTenant, today, now.slice(11, 16), now, shift.notes || '', shift.staff_id, effectiveTenant),
    }
  );

  if (effectiveTenant === 'default') {
    insertCandidates.push(
      {
        build: () =>
          db.prepare(
            `INSERT INTO shifts (id, staff_id, staff_name, clock_in, date, notes)
             SELECT ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM shifts WHERE staff_id = ? AND clock_out IS NULL)`
          ).bind(shift.id, shift.staff_id, shift.staff_name, shift.clock_in, today, shift.notes || '', shift.staff_id),
      },
      {
        build: () =>
          db.prepare(
            `INSERT INTO shifts (id, staff_id, staff_name, date, start_time, end_time, actual_start, status, notes)
             SELECT ?, ?, ?, ?, ?, '23:59', ?, 'active', ?
             WHERE NOT EXISTS (
               SELECT 1 FROM shifts
               WHERE staff_id = ? AND actual_end IS NULL AND LOWER(COALESCE(status, '')) NOT IN ('completed', 'closed')
             )`
          ).bind(shift.id, shift.staff_id, shift.staff_name, today, now.slice(11, 16), now, shift.notes || '', shift.staff_id),
      }
    );
  }

  let inserted = false;
  for (const candidate of insertCandidates) {
    const outcome = await tryOpenInsert(candidate.build(), Boolean(candidate.autoId));
    if (outcome === 'duplicate') {
      return { ok: false, error: 'duplicate_active_shift' };
    }
    if (outcome === 'inserted') {
      inserted = true;
      break;
    }
  }

  if (!inserted) {
    return { ok: false, error: 'shift_schema_upgrade_required' };
  }

  return { ok: true, shift };
}

export async function recordShiftSale(
  db: D1Database,
  input: PosSaleInput
): Promise<{ ok: boolean; alreadyRecorded?: boolean; error?: string }> {
  if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0) {
    return { ok: false, error: 'invalid_sale_amount' };
  }
  const rawInputTenant = (input.tenantId || '').trim();
  const rawTenant = rawInputTenant === 'hq' ? '*' : rawInputTenant;
  const effectiveTenant = !rawTenant || rawTenant === '*' ? 'default' : rawTenant;
  let shift: ShiftRecord | null = null;
  try {
    shift = await db.prepare(
      'SELECT id, staff_id, tenant_id, status, clock_out, operating_unit_id, cash_sales, online_sales, total_sales, order_count FROM staff_shifts WHERE id = ?'
    ).bind(input.shiftId).first<ShiftRecord>();
  } catch (err) {
    if (!isSchemaFallbackError(err)) {
      return { ok: false, error: 'shift_lookup_failed' };
    }
    try {
      shift = await db.prepare(
        'SELECT id, staff_id, status, clock_out, operating_unit_id, cash_sales, online_sales, total_sales, order_count FROM staff_shifts WHERE id = ?'
      ).bind(input.shiftId).first<ShiftRecord>();
    } catch (err2) {
      if (!isSchemaFallbackError(err2)) {
        return { ok: false, error: 'shift_lookup_failed' };
      }
      try {
        shift = await db.prepare(
          'SELECT * FROM shifts WHERE id = ?'
        ).bind(input.shiftId).first<ShiftRecord>();
      } catch (err3) {
        if (!isSchemaFallbackError(err3)) {
          return { ok: false, error: 'shift_lookup_failed' };
        }
      }
    }
  }

  if (!shift) return { ok: false, error: 'shift_not_found' };
  if (
    rawTenant &&
    rawTenant !== '*' &&
    (
      (('tenant_id' in shift) &&
        shift.tenant_id !== undefined &&
        (String(shift.tenant_id || '').trim() || 'default') !== rawTenant) ||
      (rawTenant !== 'default' && (!('tenant_id' in shift) || shift.tenant_id === undefined))
    )
  ) {
    return { ok: false, error: 'shift_not_found' };
  }
  const saleShiftStatus = String(shift.status || '').trim().toLowerCase();
  if (
    saleShiftStatus === 'closed' ||
    saleShiftStatus === 'completed' ||
    saleShiftStatus === 'audited' ||
    Boolean(shift.clock_out)
  ) {
    return { ok: false, error: 'closed_shift_immutable' };
  }
  if (input.staffId && shift.staff_id && input.staffId !== shift.staff_id) {
    return { ok: false, error: 'shift_staff_mismatch' };
  }
  const inputUnit = input.operatingUnitId ? input.operatingUnitId.trim() : '';
  const shiftUnit = shift.operating_unit_id ? String(shift.operating_unit_id).trim() : '';
  if (inputUnit && inputUnit !== '*' && shiftUnit && inputUnit !== shiftUnit) {
    return { ok: false, error: 'cross_operating_unit_mismatch' };
  }

  const shiftTenant =
    'tenant_id' in shift && shift.tenant_id !== undefined && String(shift.tenant_id || '').trim()
      ? String(shift.tenant_id).trim()
      : '';
  const effectiveShiftTenant =
    rawTenant && rawTenant !== '*'
      ? rawTenant
      : shiftTenant && shiftTenant !== '*'
        ? shiftTenant
        : effectiveTenant;

  const normalizedMethod = String(input.paymentMethod || '').trim().toLowerCase();
  const isCash = normalizedMethod === 'cash' || normalizedMethod === 'cod';
  const cashDelta = isCash ? input.amount : 0;
  const onlineDelta = isCash ? 0 : input.amount;
  const now = new Date().toISOString();
  const normalizedOrderId = typeof input.orderId === 'string' ? input.orderId.trim() : '';
  const dedupEntityId = normalizedOrderId ? `${input.shiftId}:${normalizedOrderId}` : '';
  const dedupMemoryKey = normalizedOrderId ? `${effectiveShiftTenant}:${dedupEntityId}` : '';

  if (normalizedOrderId) {
    const seen = getRecordedShiftOrderSet(db);
    if (seen.has(dedupMemoryKey)) {
      return { ok: true, alreadyRecorded: true };
    }
    const existingAudit = await db
      .prepare(
        "SELECT id FROM audit_logs WHERE entity_type = 'shift_sale' AND entity_id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1"
      )
      .bind(dedupEntityId, effectiveShiftTenant)
      .first<{ id?: number | string }>()
      .catch(() => null);
    if (existingAudit) {
      seen.add(dedupMemoryKey);
      return { ok: true, alreadyRecorded: true };
    }
  }

  let saleRunResult: { meta?: { changes?: number }; changes?: number } | null = null;
  let inlineCountersUnavailable = false;
  try {
    saleRunResult = (await db.prepare(
      `UPDATE staff_shifts
       SET cash_sales = cash_sales + ?,
           online_sales = online_sales + ?,
           total_sales = total_sales + ?,
           order_count = order_count + 1,
           updated_at = ?
       WHERE id = ?
         AND status = 'open'
         AND (clock_out IS NULL OR clock_out = '')
         AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
    ).bind(cashDelta, onlineDelta, input.amount, now, input.shiftId, effectiveShiftTenant).run()) as {
      meta?: { changes?: number };
      changes?: number;
    };
  } catch (firstErr) {
    if (!isSchemaFallbackError(firstErr)) {
      return { ok: false, error: 'shift_sale_update_failed' };
    }
    const missingTenantCol = /no such column:.*tenant_id/i.test(
      firstErr instanceof Error ? firstErr.message : String(firstErr)
    );
    if (missingTenantCol && effectiveShiftTenant === 'default') {
      try {
        saleRunResult = (await db.prepare(
          `UPDATE staff_shifts
           SET cash_sales = cash_sales + ?,
               online_sales = online_sales + ?,
               total_sales = total_sales + ?,
               order_count = order_count + 1,
               updated_at = ?
           WHERE id = ?
             AND status = 'open'
             AND (clock_out IS NULL OR clock_out = '')`
        ).bind(cashDelta, onlineDelta, input.amount, now, input.shiftId).run()) as {
          meta?: { changes?: number };
          changes?: number;
        };
      } catch (legacyErr) {
        if (!isSchemaFallbackError(legacyErr)) {
          return { ok: false, error: 'shift_sale_update_failed' };
        }
        inlineCountersUnavailable = true;
      }
    } else if (missingTenantCol && effectiveShiftTenant !== 'default') {
      return { ok: false, error: 'shift_schema_upgrade_required' };
    } else {
      inlineCountersUnavailable = true;
    }
  }
  if (!inlineCountersUnavailable) {
    const saleChanges = saleRunResult?.meta?.changes ?? saleRunResult?.changes;
    if (saleChanges !== undefined && Number(saleChanges) < 1) {
      return { ok: false, error: 'closed_shift_immutable' };
    }
  }

  if (normalizedOrderId) {
    getRecordedShiftOrderSet(db).add(dedupMemoryKey);
    await db
      .prepare(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, tenant_id, created_at)
         SELECT ?, 'shift_sale_recorded', 'shift_sale', ?, ?, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE entity_type = 'shift_sale'
             AND entity_id = ?
             AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
         )`
      )
      .bind(input.staffId || shift.staff_id || 'pos', dedupEntityId, effectiveShiftTenant, now, dedupEntityId, effectiveShiftTenant)
      .run()
      .catch(() => {});
  }

  return { ok: true, alreadyRecorded: false };
}

export async function closeCanonicalShift(
  db: D1Database,
  input: CloseShiftInput
): Promise<{ ok: boolean; shift?: ShiftRecord; variance?: number; error?: string }> {
  if (typeof input.actualCash !== 'number' || !Number.isFinite(input.actualCash) || input.actualCash < 0) {
    return { ok: false, error: 'invalid_actual_cash' };
  }
  const rawInputTenant = (input.tenantId || '').trim();
  const rawTenant = rawInputTenant === 'hq' ? '*' : rawInputTenant;
  const effectiveTenant = !rawTenant || rawTenant === '*' ? 'default' : rawTenant;
  let shift: ShiftRecord | null = null;
  try {
    shift = await db.prepare(
      'SELECT * FROM staff_shifts WHERE id = ?'
    ).bind(input.shiftId).first<ShiftRecord>();
  } catch (err) {
    if (!isSchemaFallbackError(err)) {
      return { ok: false, error: 'shift_lookup_failed' };
    }
    shift = await db.prepare(
      'SELECT * FROM shifts WHERE id = ?'
    ).bind(input.shiftId).first<ShiftRecord>();
  }

  if (!shift) return { ok: false, error: 'shift_not_found' };
  if (
    rawTenant &&
    rawTenant !== '*' &&
    (
      (('tenant_id' in shift) &&
        shift.tenant_id !== undefined &&
        (String(shift.tenant_id || '').trim() || 'default') !== rawTenant) ||
      (rawTenant !== 'default' && (!('tenant_id' in shift) || shift.tenant_id === undefined))
    )
  ) {
    return { ok: false, error: 'shift_not_found' };
  }
  const normalizedStatus = String(shift.status || '').trim().toLowerCase();
  if (
    normalizedStatus === 'closed' ||
    normalizedStatus === 'completed' ||
    normalizedStatus === 'audited' ||
    Boolean(shift.clock_out)
  ) {
    return { ok: false, error: 'shift_already_closed' };
  }
  if (!canStaffOperateShift(input.closedByRole)) {
    return { ok: false, error: 'unauthorized_role' };
  }
  const inputUnit = input.operatingUnitId ? input.operatingUnitId.trim() : '';
  const shiftUnit = shift.operating_unit_id ? String(shift.operating_unit_id).trim() : '';
  if (inputUnit && inputUnit !== '*' && shiftUnit && inputUnit !== shiftUnit) {
    return { ok: false, error: 'cross_operating_unit_mismatch' };
  }
  const closerRole = String(input.closedByRole);
  if (
    (closerRole === 'staff' ||
      closerRole === 'cashier' ||
      closerRole === 'barista' ||
      closerRole === 'chef' ||
      closerRole === 'kitchen') &&
    shift.staff_id !== input.closedByStaffId
  ) {
    return { ok: false, error: 'unauthorized_shift_closer' };
  }

  const shiftTenant =
    'tenant_id' in shift && shift.tenant_id !== undefined && String(shift.tenant_id || '').trim()
      ? String(shift.tenant_id).trim()
      : '';
  const effectiveShiftTenant =
    rawTenant && rawTenant !== '*'
      ? rawTenant
      : shiftTenant && shiftTenant !== '*'
        ? shiftTenant
        : effectiveTenant;

  let cashPayouts = 0;
  try {
    const payoutRow = await db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total
         FROM cash_payouts
         WHERE shift_id = ?
           AND LOWER(TRIM(COALESCE(status, ''))) = 'completed'
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      )
      .bind(input.shiftId, effectiveShiftTenant)
      .first<{ total?: number | null }>();
    cashPayouts = Number(payoutRow?.total ?? 0);
  } catch (payoutErr) {
    const payoutMsg = payoutErr instanceof Error ? payoutErr.message : String(payoutErr);
    if (/no such column:.*tenant_id/i.test(payoutMsg)) {
      const legacyPayoutRow = await db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS total
           FROM cash_payouts
           WHERE shift_id = ?
             AND LOWER(TRIM(COALESCE(status, ''))) = 'completed'`
        )
        .bind(input.shiftId)
        .first<{ total?: number | null }>();
      cashPayouts = Number(legacyPayoutRow?.total ?? 0);
    } else if (!/no such table:\s*cash_payouts|no such column/i.test(payoutMsg)) {
      return { ok: false, error: 'cash_payout_lookup_failed' };
    }
  }

  const expectedCash = Number(shift.opening_cash || 0) + Number(shift.cash_sales || 0) - cashPayouts;
  const variance = input.actualCash - expectedCash;
  const now = new Date().toISOString();

  type RunMeta = { meta?: { changes?: number }; changes?: number } | null;
  let closeRunResult: RunMeta = null;

  const closeCandidates: Array<() => ReturnType<D1Database['prepare']>> = [
    () =>
      db.prepare(
        `UPDATE staff_shifts
         SET status = 'closed',
             clock_out = ?,
             expected_cash = ?,
             actual_cash = ?,
             cash_variance = ?,
             notes = COALESCE(?, notes),
             updated_at = ?
         WHERE id = ?
           AND status = 'open'
           AND (clock_out IS NULL OR clock_out = '')
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(now, expectedCash, input.actualCash, variance, input.notes || null, now, input.shiftId, effectiveShiftTenant),
  ];
  if (effectiveShiftTenant === 'default') {
    closeCandidates.push(() =>
      db.prepare(
        `UPDATE staff_shifts
         SET status = 'closed',
             clock_out = ?,
             expected_cash = ?,
             actual_cash = ?,
             cash_variance = ?,
             notes = COALESCE(?, notes),
             updated_at = ?
         WHERE id = ?
           AND status = 'open'
           AND (clock_out IS NULL OR clock_out = '')`
      ).bind(now, expectedCash, input.actualCash, variance, input.notes || null, now, input.shiftId)
    );
  }
  closeCandidates.push(
    () =>
      db.prepare(
        `UPDATE shifts SET clock_out = ?, notes = COALESCE(?, notes)
         WHERE id = ? AND clock_out IS NULL
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(now, input.notes || null, input.shiftId, effectiveShiftTenant),
    () =>
      db.prepare(
        `UPDATE shifts SET actual_end = ?, status = 'completed', notes = COALESCE(?, notes)
         WHERE id = ? AND actual_end IS NULL
           AND LOWER(COALESCE(status, '')) NOT IN ('completed', 'closed')
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(now, input.notes || null, input.shiftId, effectiveShiftTenant)
  );
  if (effectiveShiftTenant === 'default') {
    closeCandidates.push(
      () =>
        db.prepare(
          `UPDATE shifts SET clock_out = ?, notes = COALESCE(?, notes)
           WHERE id = ? AND clock_out IS NULL`
        ).bind(now, input.notes || null, input.shiftId),
      () =>
        db.prepare(
          `UPDATE shifts SET actual_end = ?, status = 'completed', notes = COALESCE(?, notes)
           WHERE id = ? AND actual_end IS NULL
             AND LOWER(COALESCE(status, '')) NOT IN ('completed', 'closed')`
        ).bind(now, input.notes || null, input.shiftId)
    );
  }

  let closedExecuted = false;
  for (const buildClose of closeCandidates) {
    try {
      closeRunResult = (await buildClose().run()) as RunMeta;
      closedExecuted = true;
      break;
    } catch (err) {
      if (!isSchemaFallbackError(err)) {
        return { ok: false, error: 'shift_close_failed' };
      }
    }
  }
  if (!closedExecuted) {
    return { ok: false, error: 'shift_schema_upgrade_required' };
  }
  const closeChanges = closeRunResult?.meta?.changes ?? closeRunResult?.changes;
  if (closeChanges !== undefined && Number(closeChanges) < 1) {
    return { ok: false, error: 'shift_already_closed' };
  }

  const updatedShift: ShiftRecord = {
    ...shift,
    status: 'closed',
    clock_out: now,
    expected_cash: expectedCash,
    actual_cash: input.actualCash,
    cash_variance: variance,
    notes: input.notes || shift.notes,
    updated_at: now,
  };

  return { ok: true, shift: updatedShift, variance };
}
