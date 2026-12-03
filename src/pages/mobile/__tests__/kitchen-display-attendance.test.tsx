import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import KitchenDisplay from '../kitchen-display';
import { apiFetch } from '@/lib/api-client';
import { saveClientSession } from '@/lib/client-session';

vi.mock('@/lib/api-client', () => ({
  apiFetch: vi.fn(),
}));

const mockApiFetch = vi.mocked(apiFetch);

vi.mock('@/hooks/use-shift-attendance', () => ({
  useShiftAttendance: vi.fn(),
}));

import { useShiftAttendance } from '@/hooks/use-shift-attendance';

const mockUseShiftAttendance = vi.mocked(useShiftAttendance);

const sampleOrders = [
  {
    id: 'ord-1',
    order_number: 'ORD-001',
    table_name: '01',
    status: 'pending' as const,
    created_at: new Date().toISOString(),
    items: [{ name: 'Cà phê sữa', quantity: 1 }],
  },
];

describe('Mobile KitchenDisplay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saveClientSession('test-token', { id: 'staff-1', name: 'Test Staff', email: 'test@test.com', role: 'kitchen' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('allows status mutation even when not clocked in', async () => {
    mockApiFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === '/mobile/kds/orders') {
        return { success: true, orders: sampleOrders };
      }
      if (url === '/mobile/kds/orders/ord-1/status' && options?.method === 'PATCH') {
        return { success: true };
      }
      return { success: true };
    });
    mockUseShiftAttendance.mockReturnValue({
      isClockedIn: false,
      isError: false,
      error: null,
      isLoading: false,
      activeShiftId: null,
      fetchAttendance: vi.fn(),
    });

    render(<KitchenDisplay />);

    const startBtn = await screen.findByRole('button', { name: /Bắt đầu|Start/i });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/mobile/kds/orders/ord-1/status',
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });

  it('allows status mutation when clocked in', async () => {
    mockApiFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === '/mobile/kds/orders') {
        return { success: true, orders: sampleOrders };
      }
      if (url === '/mobile/kds/orders/ord-1/status' && options?.method === 'PATCH') {
        return { success: true };
      }
      return { success: true };
    });
    mockUseShiftAttendance.mockReturnValue({
      isClockedIn: true,
      isError: false,
      error: null,
      isLoading: false,
      activeShiftId: 'shift-1',
      fetchAttendance: vi.fn(),
    });

    render(<KitchenDisplay />);

    const startBtn = await screen.findByRole('button', { name: /Bắt đầu|Start/i });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/mobile/kds/orders/ord-1/status',
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });
});