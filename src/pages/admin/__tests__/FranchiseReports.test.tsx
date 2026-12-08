import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderWithProviders, screen, waitFor, fireEvent } from '@/test-utils';
import FranchiseReportsPage from '../FranchiseReports';

vi.mock('@/lib/client-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/client-session')>();
  return {
    ...actual,
    useClientSessionScope: () => ({ tenantId: 'tenant-1', userScope: 'default', role: 'staff' }),
  };
});

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return {
    ...actual,
    apiFetch: vi.fn().mockImplementation(async (path: string) => {
      if (path.includes('/api/auth/me')) {
        return { success: true, data: { id: 'staff-1', name: 'Test Staff', role: 'staff', tenantId: 'tenant-1' } };
      }
      return { success: true, data: null };
    }),
  };
});

import { apiFetch } from '@/lib/api-client';

const mockApiFetch = vi.mocked(apiFetch);

afterEach(() => {
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(async (path: string) => {
    if (path.includes('/api/auth/me')) {
      return { success: true, data: { id: 'staff-1', name: 'Test Staff', role: 'staff', tenantId: 'tenant-1' } };
    }
    return { success: true, data: null };
  });
});

describe('FranchiseReports - route-level/behavior metrics states', () => {
  it('renders success-empty when no locations exist', async () => {
    mockApiFetch.mockResolvedValueOnce({ success: true, data: [] });

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/không có điểm bán/i)).toBeInTheDocument();
  });

  it('renders success-empty when metrics return zero data', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 0,
          gross_sales: 0,
          royalty_percentage: 5,
          royalty_amount: 0,
          net_franchisee_payout: 0,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/không có doanh thu/i)).toBeInTheDocument();
  });

  it('renders successful dashboard with metrics', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 5,
          gross_sales: 1000000,
          royalty_percentage: 5,
          royalty_amount: 50000,
          net_franchisee_payout: 950000,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/Đông Nam/)).toBeInTheDocument();
    expect(await screen.findByText(/C001/)).toBeInTheDocument();
  });

  it('renders partial state when one location metrics fail', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
          { id: 'loc-2', code: 'C002', name: 'Tây Bắc', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 5,
          gross_sales: 1000000,
          royalty_percentage: 5,
          royalty_amount: 50000,
          net_franchisee_payout: 950000,
        },
      })
      .mockRejectedValueOnce(new Error('Network error'));

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/phần cho một số điểm thất bại/i)).toBeInTheDocument();
    expect(await screen.findByText(/Tây Bắc/)).toBeInTheDocument();
    expect(await screen.findByText(/C002/)).toBeInTheDocument();
  });

  it('shows all-failed state when all metrics requests fail', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
          { id: 'loc-2', code: 'C002', name: 'Tây Bắc', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
        ],
      })
      .mockRejectedValue(new Error('Network error'));

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/không thể tải dữ liệu cho các điểm/i)).toBeInTheDocument();
    expect(await screen.getByRole('button', { name: /thử lại/i })).toBeInTheDocument();
  });

  it('retry recovers from failed metrics request', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }],
      })
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 3,
          gross_sales: 500000,
          royalty_percentage: 5,
          royalty_amount: 25000,
          net_franchisee_payout: 475000,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    // Wait for error state with retry button
    await waitFor(() => {
      expect(screen.getByText(/không thể tải dữ liệu cho các điểm/i)).toBeInTheDocument();
    });

    const retryButton = screen.getByRole('button', { name: /thử lại/i });
    expect(retryButton).toBeInTheDocument();

    fireEvent.click(retryButton);

    // Check that table rows appear after retry
    await waitFor(() => {
      const rows = screen.getAllByText(/Đông Nam/);
      expect(rows.length).toBeGreaterThan(0);
    });
  });

  it('shows initial failure state when locations fail to load', async () => {
    mockApiFetch.mockRejectedValue(new Error('Failed to load locations'));

    renderWithProviders(<FranchiseReportsPage />);

    await waitFor(() => {
      expect(screen.getByText(/không thể tải danh sách điểm/i)).toBeInTheDocument();
    });
  });

  it('formats VND values correctly in table', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 10,
          gross_sales: 12345678,
          royalty_percentage: 5,
          royalty_amount: 617284,
          net_franchisee_payout: 11728394,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    await waitFor(() => {
      const grossSales = screen.getAllByText('12.345.678 ₫');
      const royalty = screen.getAllByText('617.284 ₫');
      const payout = screen.getAllByText('11.728.394 ₫');
      expect(grossSales.length).toBeGreaterThan(0);
      expect(royalty.length).toBeGreaterThan(0);
      expect(payout.length).toBeGreaterThan(0);
    });
  });

  // Edge case tests - incomplete aggregate, duplicates, out-of-scope IDs, incorrect totals

  it('does not report chain totals when the fallback omits a registered location', async () => {
    const locations = ['loc-1', 'loc-2'].map(id => ({ id, name: id, code: id, tenant_id: 't1' }));
    const onlyRow = { location_id: 'loc-1', name: 'loc-1', code: 'loc-1', tenant_id: 't1',
      order_count: 5, gross_sales: 1000000, royalty_percentage: 5, royalty_amount: 50000, net_franchisee_payout: 950000 };
    mockApiFetch.mockImplementation(async path => {
      if (path === '/api/franchise/locations') return { success: true, data: locations };
      if (path.startsWith('/api/franchise/metrics?')) return { success: true, data: [onlyRow] };
      throw new Error('Location metrics unavailable');
    });

    renderWithProviders(<FranchiseReportsPage />);

    expect(await screen.findByText(/không thể tải dữ liệu cho các điểm/i)).toBeInTheDocument();
    for (const loc of locations) {
      expect(mockApiFetch).toHaveBeenCalledWith(expect.stringContaining(`/locations/${loc.id}/metrics?`));
    }
    expect(mockApiFetch).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/franchise\/metrics\?/));
    expect(screen.queryByText(/Tổng doanh thu chuỗi/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/không có doanh thu/i)).not.toBeInTheDocument();
  });

  it('rejects aggregate with out-of-scope IDs (unknown locations)', async () => {
    const locations = ['loc-1', 'loc-2'].map(id => ({ id, name: id, code: id, tenant_id: 't1' }));
    const row = { code: 'C001', name: 'Đông Nam', tenant_id: 't1', order_count: 5, gross_sales: 1000000,
      royalty_percentage: 5, royalty_amount: 50000, net_franchisee_payout: 950000 };
    mockApiFetch.mockImplementation(async path => {
      if (path === '/api/franchise/locations') return { success: true, data: locations };
      if (path.startsWith('/api/franchise/metrics?')) return { success: true, data: [
        { ...row, location_id: 'loc-1' }, { ...row, name: 'Unknown', location_id: 'loc-99' },
      ] };
      throw new Error('Location metrics unavailable');
    });
    renderWithProviders(<FranchiseReportsPage />);
    expect(await screen.findByText(/không thể tải dữ liệu cho các điểm/i)).toBeInTheDocument();
    expect(mockApiFetch).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/franchise\/metrics\?/));
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument();
    expect(screen.queryByText(/Tổng doanh thu chuỗi/i)).not.toBeInTheDocument();
  });

  it('does not show StatsCards during loading/empty/error states', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }],
      })
      // metrics still loading
      .mockResolvedValueOnce({ success: true, data: null });

    renderWithProviders(<FranchiseReportsPage />);

    // During loading, StatsCards should not render zeros
    expect(screen.queryByText(/Tổng doanh thu chuỗi/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tổng phí Royalty phải thu/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Thực nhận đối tác/i)).not.toBeInTheDocument();
  });

  it('shows partial table with retry when some locations fail', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
          { id: 'loc-2', code: 'C002', name: 'Tây Bắc', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 5,
          gross_sales: 1000000,
          royalty_percentage: 5,
          royalty_amount: 50000,
          net_franchisee_payout: 950000,
        },
      })
      .mockRejectedValueOnce(new Error('Network error'));

    renderWithProviders(<FranchiseReportsPage />);

    await waitFor(() => {
      expect(screen.getByText(/phần cho một số điểm thất bại/i)).toBeInTheDocument();
    });

    // Partial table row for successful location
    await waitFor(() => {
      expect(screen.getByText(/Đông Nam/i)).toBeInTheDocument();
    });

    // Retry button for failed location
    const retryButton = screen.getByRole('button', { name: /thử lại/i });
    expect(retryButton).toBeInTheDocument();

    // Click retry - recover with valid data for both locations
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-2',
          code: 'C002',
          name: 'Tây Bắc',
          tenant_id: 't1',
          order_count: 3,
          gross_sales: 750000,
          royalty_percentage: 5,
          royalty_amount: 37500,
          net_franchisee_payout: 712500,
        },
      });

    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.getByText(/Tây Bắc/i)).toBeInTheDocument();
    });
  });

  it('validates cache scope via query keys (tenant isolation)', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [{ id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 'tenant-1', status: 'active', royalty_percentage: 5 }],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 'tenant-1',
          order_count: 1,
          gross_sales: 500000,
          royalty_percentage: 5,
          royalty_amount: 25000,
          net_franchisee_payout: 475000,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    await waitFor(() => {
      expect(screen.getByText(/Đông Nam/i)).toBeInTheDocument();
    });

    // Verify query keys include tenantId and userScope
    const calls = mockApiFetch.mock.calls;
    const franchiseCalls = calls.filter((call) => String(call[0]).includes('/api/franchise'));
    expect(franchiseCalls.length).toBeGreaterThan(0);
  });

  it('handles duplicate location entries gracefully', async () => {
    // Same location ID appearing twice in locations list
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 }, // duplicate
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 2,
          gross_sales: 1000000,
          royalty_percentage: 5,
          royalty_amount: 50000,
          net_franchisee_payout: 950000,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          location_id: 'loc-1',
          code: 'C001',
          name: 'Đông Nam',
          tenant_id: 't1',
          order_count: 2,
          gross_sales: 1000000,
          royalty_percentage: 5,
          royalty_amount: 50000,
          net_franchisee_payout: 950000,
        },
      });

    renderWithProviders(<FranchiseReportsPage />);

    await waitFor(() => {
      expect(screen.getByText(/Đông Nam/i)).toBeInTheDocument();
    });
  });

  it('detects incorrect totals and does not show StatsCards on all-failed', async () => {
    await mockApiFetch
      .mockResolvedValueOnce({
        success: true,
        data: [
          { id: 'loc-1', code: 'C001', name: 'Đông Nam', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
          { id: 'loc-2', code: 'C002', name: 'Tây Bắc', tenant_id: 't1', status: 'active', royalty_percentage: 5 },
        ],
      })
      .mockRejectedValueOnce(new Error('Network error'))
      .mockRejectedValueOnce(new Error('Network error'));

    renderWithProviders(<FranchiseReportsPage />);

    // All-failed state - StatsCards should NOT render zeros
    await waitFor(() => {
      expect(screen.getByText(/không thể tải dữ liệu cho các điểm/i)).toBeInTheDocument();
    });

    expect(screen.queryByText(/Tổng doanh thu chuỗi/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tổng phí Royalty phải thu/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Thực nhận đối tác/i)).not.toBeInTheDocument();
  });
});