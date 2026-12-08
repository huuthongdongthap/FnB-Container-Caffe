import { describe, expect, it } from 'vitest';
import { hasActiveStaffAttendance, type ShiftAttendance } from '../use-shift-attendance';

const attendance = (overrides: Partial<ShiftAttendance> = {}): ShiftAttendance => ({
  id: 'shift-1',
  staff_id: 'staff-1',
  tenant_id: 'tenant-1',
  clock_in: '2026-12-03T08:00:00Z',
  clock_out: null,
  attendance_state: 'active',
  ...overrides,
});

describe('hasActiveStaffAttendance', () => {
  it('allows only a clocked-in shift for the authenticated staff and tenant', () => {
    expect(hasActiveStaffAttendance([attendance()], 'staff-1', 'tenant-1')).toBe(true);
    expect(hasActiveStaffAttendance([attendance()], 'staff-2', 'tenant-1')).toBe(false);
    expect(hasActiveStaffAttendance([attendance()], 'staff-1', 'tenant-2')).toBe(false);
  });

  it('rejects scheduled, completed, cancelled, and incomplete attendance', () => {
    expect(hasActiveStaffAttendance([attendance({ clock_in: null, attendance_state: 'scheduled' })], 'staff-1', 'tenant-1')).toBe(false);
    expect(hasActiveStaffAttendance([attendance({ clock_out: '2026-12-03T16:00:00Z', attendance_state: 'completed' })], 'staff-1', 'tenant-1')).toBe(false);
    expect(hasActiveStaffAttendance([attendance({ attendance_state: 'cancelled' })], 'staff-1', 'tenant-1')).toBe(false);
    expect(hasActiveStaffAttendance([attendance({ attendance_state: 'active', clock_in: null })], 'staff-1', 'tenant-1')).toBe(false);
  });

  it('does not consider an active row when an earlier row belongs to another staff member', () => {
    expect(hasActiveStaffAttendance([
      attendance({ id: 'other-shift', staff_id: 'staff-2' }),
      attendance(),
    ], 'staff-1', 'tenant-1')).toBe(true);
  });

  it('returns false when staffId is undefined', () => {
    expect(hasActiveStaffAttendance([attendance()], undefined, 'tenant-1')).toBe(false);
  });

  it('finds clock-in record from shifts/today list', () => {
    // The hook uses /api/shifts/today which returns full shift rows
    const shifts = [
      attendance(),
      attendance({ id: 'shift-2', staff_id: 'other', attendance_state: 'completed', clock_out: '2026-12-03T10:00:00Z' }),
    ];
    expect(hasActiveStaffAttendance(shifts, 'staff-1', 'tenant-1')).toBe(true);
  });
});