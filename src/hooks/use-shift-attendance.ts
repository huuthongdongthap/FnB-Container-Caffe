/**
 * use-shift-attendance — Fetches the current staff member's active shift / attendance state.
 *
 * Attendance states (from server shift DTO):
 *   - 'active' / 'in_progress' — clocked in (clock_in set, clock_out null) → can clock out / complete actions
 *   - 'scheduled' — shift scheduled but not yet clocked in → cannot clock out
 *   - 'completed' — already clocked out
 *   - 'cancelled' — shift cancelled
 *   - null        — no shift data at all
 *
 * The hook returns a single canonical attendance record for the current user:
 * the most recent row that is 'active' or 'scheduled', falling back to the
 * latest row overall when none match.
 */

import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';
import { useAuthStore } from './stores/use-auth-store';

export interface ShiftAttendance {
  shiftId: string;
  checkIn: string | null;
  checkOut: string | null;
  status: 'active' | 'in_progress' | 'scheduled' | 'completed' | 'cancelled' | null;
  isClockedIn: boolean;
}

interface AttendanceResponse {
  success: boolean;
  data: {
    attendance: ShiftAttendance[];
  };
}

function pickCanonical(attendance: ShiftAttendance[]): ShiftAttendance | undefined {
  if (attendance.length === 0) return undefined;
  // Prefer an in-progress / scheduled row over completed/cancelled ones.
  const activeOrScheduled = attendance.find((a) => a.status === 'in_progress' || a.status === 'scheduled');
  if (activeOrScheduled) return activeOrScheduled;
  return attendance[0];
}

export function useShiftAttendance() {
  const user = useAuthStore((state) => state.user);

  const query = useQuery<AttendanceResponse>({
    queryKey: ['staff-attendance', user?.id ?? ''],
    queryFn: () => apiFetch<AttendanceResponse>('/api/staff/attendance'),
    enabled: Boolean(user),
    staleTime: 30_000,
  });

  const canonical = pickCanonical(query.data?.data?.attendance ?? []);

  return {
    ...query,
    attendance: canonical,
    isClockedIn: Boolean(
      canonical
        ? canonical.status === 'active' ||
            canonical.status === 'in_progress' ||
            (canonical.checkIn !== null && canonical.checkOut === null)
        : false,
    ),
    canClockOut: Boolean(
      canonical
        ? canonical.status === 'active' ||
            canonical.status === 'in_progress' ||
            (canonical.checkIn !== null && canonical.checkOut === null)
        : false,
    ),
  };
}
