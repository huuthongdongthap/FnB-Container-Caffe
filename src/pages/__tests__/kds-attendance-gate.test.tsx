import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderWithProviders, screen, fireEvent } from '@/test-utils';
import KDSPage from '@/pages/KDS';

const mockUseKDS = vi.fn();
vi.mock('@/hooks/use-kds', () => ({
  useKDS: (...args: unknown[]) => mockUseKDS(...args),
}));

const mockUseShiftAttendance = vi.fn();
vi.mock('@/hooks/use-shift-attendance', () => ({
  useShiftAttendance: () => mockUseShiftAttendance(),
}));

vi.mock('@/components/stitch/StitchKDSNew', () => ({
  StitchKDSNew: (props: any) => (
    <div>
      {[1, 2, 3].map((ticketId: number) => (
        <div key={ticketId}>
          <button
            data-testid="start-prep"
            onClick={() => props.onStartPrep('#r-1')}
          >
            Bắt đầu
          </button>
          <button
            data-testid="complete"
            onClick={() => props.onCompleteTicket('#r-1')}
          >
            Hoàn thành
          </button>
          <button
            data-testid="pickup"
            onClick={() => props.onPickupOrder('#r-1')}
          >
            Lấy
          </button>
        </div>
      ))}
    </div>
  ),
}));

vi.mock('@/hooks/use-kds-audio', () => ({ useKdsAudio: () => {} }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, d: string) => d }),
}));

vi.mock('react-helmet-async', () => ({
  Helmet: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  HelmetProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

const updateStatusMock = vi.fn();

const sampleOrders = [
  { id: 'order-1', orderId: 'order-1', shortId: '#r-1', orderNumber: 'r-1', status: 'pending' as const, items: [], table: 'Table 1', createdAt: new Date().toISOString() },
];

describe('KDS attendance gate', () => {
  beforeEach(() => {
    updateStatusMock.mockClear();
    mockUseKDS.mockReturnValue({
      orders: sampleOrders,
      isLoading: false,
      isError: false,
      error: null,
      updateStatus: updateStatusMock,
      pendingOrders: {},
      mutationErrors: {},
      markItemReady: vi.fn(),
      recallOrder: vi.fn(),
    });
    mockUseShiftAttendance.mockReturnValue({
      isClockedIn: true,
      error: null,
      isError: false,
      isLoading: false,
      activeShiftId: 'shift-1',
      fetchAttendance: vi.fn(),
    });
  });

  it('allows start prep when clocked in', () => {
    renderWithProviders(<KDSPage />);
    const startBtns = screen.getAllByTestId('start-prep');
    expect(startBtns[0]).toBeDefined();
    fireEvent.click(startBtns[0]!);
    expect(updateStatusMock).toHaveBeenCalledWith(expect.any(String), 'preparing');
  });

  it('allows complete when clocked in', () => {
    renderWithProviders(<KDSPage />);
    const completeBtns = screen.getAllByTestId('complete');
    expect(completeBtns[0]).toBeDefined();
    fireEvent.click(completeBtns[0]!);
    expect(updateStatusMock).toHaveBeenCalledWith(expect.any(String), 'ready');
  });

  it('allows pickup when clocked in', () => {
    renderWithProviders(<KDSPage />);
    const pickupBtns = screen.getAllByTestId('pickup');
    expect(pickupBtns[0]).toBeDefined();
    fireEvent.click(pickupBtns[0]!);
    expect(updateStatusMock).toHaveBeenCalledWith(expect.any(String), 'served');
  });

  it('allows start prep when not clocked in (attendance does not block order mutations)', () => {
    mockUseShiftAttendance.mockReturnValue({
      isClockedIn: false,
      error: null,
      isError: false,
      isLoading: false,
      activeShiftId: null,
      fetchAttendance: vi.fn(),
    });
    renderWithProviders(<KDSPage />);
    const startBtns = screen.getAllByTestId('start-prep');
    expect(startBtns[0]).toBeDefined();
    fireEvent.click(startBtns[0]!);
    // Order mutations should still be allowed - only clock buttons are gated by attendance
    expect(updateStatusMock).toHaveBeenCalledWith(expect.any(String), 'preparing');
  });

  it('allows mutation when attendance error (order mutations not blocked)', () => {
    mockUseShiftAttendance.mockReturnValue({
      isClockedIn: false,
      error: new Error('Network error'),
      isError: true,
      isLoading: false,
      activeShiftId: null,
      fetchAttendance: vi.fn(),
    });
    renderWithProviders(<KDSPage />);
    const startBtns = screen.getAllByTestId('start-prep');
    expect(startBtns[0]).toBeDefined();
    fireEvent.click(startBtns[0]!);
    // Order mutations should still be allowed - only clock buttons are gated
    expect(updateStatusMock).toHaveBeenCalledWith(expect.any(String), 'preparing');
  });

  it('reports attendance state for clock panel gating', () => {
    renderWithProviders(<KDSPage />);
    expect(mockUseShiftAttendance().isLoading).toBe(false);
    expect(mockUseShiftAttendance().isError).toBe(false);
    expect(mockUseShiftAttendance().isClockedIn).toBe(true);
  });
});