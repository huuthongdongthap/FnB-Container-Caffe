import { createElement, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useShiftAttendance } from '../use-shift-attendance';
import { useAuthStore, type AuthUser } from '../stores/use-auth-store';
import { apiFetch } from '@/lib/api-client';

vi.mock('@/lib/api-client', () => ({ apiFetch: vi.fn() }));

const staff: AuthUser = { id: 'staff-a', name: 'Staff A', email: 'a@test.aura', role: 'staff', tenantId: 'cafe-a' };

interface AttendanceResponse {
  success: boolean;
  data: {
    attendance: Array<{
      shiftId: string;
      checkIn: string | null;
      checkOut: string | null;
      status: 'active' | 'in_progress' | 'scheduled' | 'completed' | 'cancelled' | null;
    }>;
  };
}

let client: QueryClient;

function setup() {
  return renderHook(() => useShiftAttendance(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      createElement(QueryClientProvider, { client }, children)
    ),
  });
}

describe('useShiftAttendance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
    useAuthStore.setState({ user: staff, sessionVersion: 0 });
  });

  afterEach(() => {
    cleanup();
    client.clear();
    useAuthStore.setState({ user: null });
  });

  it('fetches attendance data for the current authenticated user', async () => {
    const mockAttendance: AttendanceResponse = {
      success: true,
      data: {
        attendance: [
          {
            shiftId: '1',
            checkIn: '2026-11-15T08:00:00Z',
            checkOut: null,
            status: 'active',
          },
        ],
      },
    };
    vi.mocked(apiFetch).mockResolvedValue(mockAttendance);

    const { result } = setup();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(apiFetch).toHaveBeenCalledWith('/api/staff/attendance');
    expect(result.current.attendance).toBeDefined();
    expect(result.current.attendance?.shiftId).toBe('1');
  });

  it('returns isClockedIn true when clock_in is set and clock_out is null (active status)', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      success: true,
      data: {
        attendance: [
          {
            shiftId: '1',
            checkIn: '2026-11-15T08:00:00Z',
            checkOut: null,
            status: 'active',
          },
        ],
      },
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.isClockedIn).toBe(true);
    expect(result.current.canClockOut).toBe(true);
  });

  it('returns isClockedIn false when clock_out is set (completed status)', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      success: true,
      data: {
        attendance: [
          {
            shiftId: '1',
            checkIn: '2026-11-15T08:00:00Z',
            checkOut: '2026-11-15T16:00:00Z',
            status: 'completed',
          },
        ],
      },
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.isClockedIn).toBe(false);
    expect(result.current.canClockOut).toBe(false);
  });

  it('prefers scheduled/active attendance over completed records', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      success: true,
      data: {
        attendance: [
          {
            shiftId: '1',
            checkIn: '2026-11-14T08:00:00Z',
            checkOut: '2026-11-14T16:00:00Z',
            status: 'completed',
          },
          {
            shiftId: '2',
            checkIn: null,
            checkOut: null,
            status: 'scheduled',
          },
        ],
      },
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.attendance?.status).toBe('scheduled');
    expect(result.current.attendance?.shiftId).toBe('2');
  });

  it('handles empty attendance array', async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      success: true,
      data: {
        attendance: [],
      },
    });

    const { result } = setup();

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.attendance).toBeUndefined();
    expect(result.current.isClockedIn).toBe(false);
    expect(result.current.canClockOut).toBe(false);
  });

  it('handles API error state', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error('Network error'));

    const { result } = setup();

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.isClockedIn).toBe(false);
    expect(result.current.canClockOut).toBe(false);
  });

  it('does not fetch when user is not authenticated', () => {
    useAuthStore.setState({ user: null });
    const { result } = setup();

    expect(apiFetch).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
  });
});