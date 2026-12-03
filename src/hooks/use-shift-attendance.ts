import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { readSessionSnapshot, useClientSessionScope } from '@/lib/client-session';

export interface ShiftAttendance {
  id: string;
  staff_id: string;
  tenant_id: string;
  clock_in: string | null;
  clock_out: string | null;
  attendance_state: string | null;
}

function activeShift(records: ShiftAttendance[], staffId?: string, tenantId?: string) {
  return records.find(row => staffId && tenantId && row.staff_id === staffId && row.tenant_id === tenantId &&
    row.attendance_state !== 'cancelled' && Boolean(row.clock_in) && row.clock_out === null);
}
export const hasActiveStaffAttendance = (records: ShiftAttendance[], staffId?: string, tenantId?: string) =>
  Boolean(activeShift(records, staffId, tenantId));

type Load = { key: string; id: string | null; error: Error | null };

/** Only a successful read for this open panel and session enables clock actions. */
export function useShiftAttendance(open = false) {
  const scope = useClientSessionScope();
  const seq = useRef(0);
  const [result, setResult] = useState<Load | null>(null);
  const { userId, tenantId, token } = scope;
  const key = JSON.stringify([userId, tenantId, token]);
  const fetchAttendance = useCallback(async () => {
    const request = ++seq.current;
    setResult(null);
    try {
      if (!userId || !token) throw new Error('Chưa xác định nhân viên');
      const res = await apiFetch<{ success: boolean; data: ShiftAttendance[] }>('/api/shifts/today');
      if (!res?.success || !Array.isArray(res.data)) throw new Error('Không tải được dữ liệu chấm công');
      const fresh = readSessionSnapshot();
      if (request !== seq.current || fresh.userId !== userId || fresh.tenantId !== tenantId || fresh.token !== token) return;
      setResult({ key, id: activeShift(res.data, userId, tenantId)?.id ?? null, error: null });
    } catch (cause) {
      if (request === seq.current) setResult({ key, id: null, error: cause instanceof Error ? cause : new Error('Không tải được dữ liệu chấm công') });
    }
  }, [userId, tenantId, token, key]);
  useEffect(() => {
    if (open) void fetchAttendance(); else setResult(null);
    return () => { seq.current++; };
  }, [open, fetchAttendance]);
  const current = open && result?.key === key ? result : null;
  return { isLoading: open && !current, error: current?.error ?? null, isError: Boolean(current?.error),
    activeShiftId: current?.id ?? null, isClockedIn: Boolean(current?.id), fetchAttendance };
}
