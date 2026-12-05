import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@/test-utils';
import KitchenDisplay from '../kitchen-display';
import { apiFetch } from '@/lib/api-client';
import { render } from '@/test-utils';
import { useAuthStore } from '@/hooks/stores/use-auth-store';

vi.mock('@/lib/api-client', () => ({
  apiFetch: vi.fn(),
  ApiClientError: class ApiClientError extends Error {
    status: number;
    code?: string;
    constructor(props: { status: number; message: string; code?: string }) {
      super(props.message);
      this.status = props.status;
      this.code = props.code;
      this.name = 'ApiClientError';
    }
  },
}));

const mockApiFetch = vi.mocked(apiFetch);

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

const staff: { id: string; name: string; email: string; role: string; tenantId: string } = {
  id: 'staff-a',
  name: 'Staff A',
  email: 'a@test.aura',
  role: 'staff',
  tenantId: 'cafe-a',
};

describe('Mobile KitchenDisplay mutation error and retry behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: staff as any, loading: false, error: null });
  });

  it('surfaces PATCH error per order without faking status update and allows retry', async () => {
    // Setup attendance, orders, and mock auth/me to prevent AuthProvider from failing
    mockApiFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === '/api/auth/me') {
        return { success: true, user: staff };
      }
      if (url === '/api/staff/attendance') {
        return {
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
      }
      if (url === '/mobile/kds/orders') {
        return { success: true, orders: sampleOrders };
      }
      if (url === '/mobile/kds/orders/ord-1/status' && options?.method === 'PATCH') {
        throw new Error('500 Server Error');
      }
      return { success: true };
    });

    render(<KitchenDisplay />);

    const startBtn = await screen.findByRole('button', { name: /Bắt đầu \/ Start/i });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('500 Server Error');
    });

    // Status remains pending (not faked as preparing)
    expect(screen.getByRole('button', { name: /Bắt đầu \/ Start/i })).toBeInTheDocument();

    // Retry succeeds and clears error
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));

    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('blocks duplicate PATCH submissions while an order update is in flight', async () => {
    let resolvePatch!: () => void;
    mockApiFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url === '/api/staff/attendance') {
        return {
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
      }
      if (url === '/mobile/kds/orders') {
        return { success: true, orders: sampleOrders };
      }
      if (url === '/mobile/kds/orders/ord-1/status' && options?.method === 'PATCH') {
        await new Promise<void>((resolve) => {
          resolvePatch = resolve;
        });
        return { success: true };
      }
      throw new Error(`Unexpected url: ${url}`);
    });

    render(<KitchenDisplay />);

    const startBtn = await screen.findByRole('button', { name: /Bắt đầu \/ Start/i });
    fireEvent.click(startBtn);
    fireEvent.click(startBtn);

    expect(startBtn).toBeDisabled();

    resolvePatch();
    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/mobile/kds/orders/ord-1/status',
        expect.objectContaining({ method: 'PATCH' }),
      );
    });
  });
});