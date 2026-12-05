import { useState, useCallback, useMemo } from 'react';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { useKDS } from '@/hooks/use-kds';
import {
  StitchKDSNew,
  type Ticket,
  type TicketStatus,
} from '@/components/stitch/StitchKDSNew';
import { OVERDUE_THRESHOLD_MIN, calcElapsedSeconds } from './kds-types';
import { useKdsAudio } from '@/hooks/use-kds-audio';
import { useShiftAttendance } from '@/hooks/use-shift-attendance';

/* ─── Re-export types for backward compatibility ─────────────── */
export type { Ticket, TicketStatus } from './kds-types';

function splitKdsItemModifierAndNotes(item: { modifiers?: string[]; notes?: string }): {
  modifier?: string;
  notes?: string;
} {
  let extractedOptions = '';
  let cleanNotes = (item.notes ?? '').trim();

  const optionMatch = cleanNotes.match(/(?:^|\s*\|\s*)Tùy chọn:\s*(.+)$/i);
  if (optionMatch) {
    extractedOptions = (optionMatch[1] ?? '').trim();
    cleanNotes = cleanNotes.slice(0, optionMatch.index).trim();
  }

  const modList = item.modifiers?.length
    ? item.modifiers
    : extractedOptions
      ? extractedOptions.split(/\s*,\s*/).filter(Boolean)
      : [];

  return {
    ...(modList.length > 0 ? { modifier: modList.join(' · ') } : {}),
    ...(cleanNotes ? { notes: cleanNotes } : {}),
  };
}

/* ─── Main Page Component ──────────────────────────────────────── */

export default function KDSPage() {
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewFilter, setViewFilter] = useState<
    'all' | 'priority' | 'preparing' | 'ready'
  >('all');

  const { orders, isLoading, isError, error, updateStatus, pendingOrders = {}, mutationErrors = {} } = useKDS('all');

  // Attendance gate: staff can only complete/start-pickup order mutations while clocked in.
  // Scheduled / null-clock-in / unknown attendance blocks invalid mutations.
  const {
    attendance: shiftAttendance,
    isClockedIn,
    canClockOut,
    isError: attendanceError,
    error: attendanceErrorObj,
    isLoading: attendanceLoading,
  } = useShiftAttendance();

  // When attendance state is unknown (loading), or attendance error, or user not clocked in, treat all mutations as blocked.
  const attendanceBlocked = attendanceLoading || Boolean(attendanceError || attendanceErrorObj) || !isClockedIn;

  // A new order beeps through WebAudio: no static asset to 404, and no
  // <audio> element whose failed load looks like a silent feature.
  useKdsAudio(orders.length, soundEnabled);

  const orderIdMap = useMemo(() => {
    const map = new Map<string, string>();
    const seenShort = new Set<string>();
    for (const o of orders) {
      const shortId = `#${o.id.slice(-4)}`;
      const displayId = seenShort.has(shortId) ? `#${o.id}` : shortId;
      seenShort.add(shortId);
      map.set(displayId, o.id);
      if (!map.has(shortId)) {
        map.set(shortId, o.id);
      }
      map.set(o.id, o.id);
    }
    return map;
  }, [orders]);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().then(
        () => setIsFullscreen(true),
        () => {},
      );
    } else {
      document.exitFullscreen().then(
        () => setIsFullscreen(false),
        () => {},
      );
    }
  }, []);

  const handleRetry = useCallback(() => {
    window.location.reload();
  }, []);

  const avgTime = useMemo(() => {
    if (orders.length === 0) return 0;
    return Math.round(
      orders.reduce((sum, o) => sum + calcElapsedSeconds(o.createdAt), 0) /
        orders.length /
        60,
    );
  }, [orders]);

  const stationLoadPct = useMemo(() => {
    const active = orders.filter((o) => o.status !== 'served' && o.status !== 'cancelled').length;
    return Math.min(Math.round((active / 20) * 100), 100);
  }, [orders]);

  const cancelledOrders = useMemo(
    () => orders.filter((o) => o.status === 'cancelled'),
    [orders],
  );

  const tickets = useMemo((): Ticket[] => {
    const seenShort = new Set<string>();
    return orders
      .filter((o) => o.status !== 'served' && o.status !== 'cancelled')
      .map((o): Ticket => {
        const shortId = `#${o.id.slice(-4)}`;
        const ticketId = seenShort.has(shortId) ? `#${o.id}` : shortId;
        seenShort.add(shortId);
        const normalizedRawStatus =
          (o.status as string) === 'confirmed' ? 'pending' : o.status;
        const elapsedSeconds = calcElapsedSeconds(o.createdAt);
        const isOverdue =
          (normalizedRawStatus === 'pending' || normalizedRawStatus === 'preparing') &&
          elapsedSeconds >= OVERDUE_THRESHOLD_MIN * 60;
        const status: TicketStatus = isOverdue
          ? 'overdue'
          : (normalizedRawStatus as TicketStatus);
        return {
          id: ticketId,
          table: o.table ? `TABLE ${o.table}` : 'TAKEAWAY',
          type: o.table ? ('DINE IN' as const) : ('TOGO' as const),
          status,
          rawStatus: normalizedRawStatus,
          isOverdue,
          items: o.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            ...splitKdsItemModifierAndNotes(item),
          })),
          ...(o.notes ? { notes: o.notes } : {}),
          elapsedSeconds,
          ...(o.status === 'ready'
            ? { totalTimeSeconds: elapsedSeconds }
            : {}),
        };
      });
  }, [orders]);

  const handleStartPrep = useCallback(
    (ticketId: string) => {
      if (attendanceBlocked) return;
      const fullId = orderIdMap.get(ticketId);
      if (fullId) updateStatus(fullId, 'preparing');
    },
    [orderIdMap, updateStatus, attendanceBlocked],
  );

  const handleCompleteTicket = useCallback(
    (ticketId: string) => {
      if (attendanceBlocked) return;
      const fullId = orderIdMap.get(ticketId);
      if (fullId) updateStatus(fullId, 'ready');
    },
    [orderIdMap, updateStatus, attendanceBlocked],
  );

  const handlePickupOrder = useCallback(
    (ticketId: string) => {
      if (attendanceBlocked) return;
      const fullId = orderIdMap.get(ticketId);
      if (fullId) updateStatus(fullId, 'served');
    },
    [orderIdMap, updateStatus, attendanceBlocked],
  );

  const errorMessage = error?.message ?? 'Failed to load orders';
  const attendanceStatusText = shiftAttendance?.status === 'active'
    ? `🕒 ${shiftAttendance.checkIn ? new Date(shiftAttendance.checkIn).toLocaleTimeString() : 'IN'}`
    : shiftAttendance?.status === 'scheduled'
      ? '🕕 Scheduled'
      : attendanceLoading
        ? '⏳...'
        : '⛔ Not clocked in';

  return (
    <>
      <HelmetHead
        title="Kitchen Display System — AURA CAFE"
        description="Kitchen order display for AURA CAFE staff. He thong hien thi don hang cho nhan vien."
      />
      <div className="relative">
        {cancelledOrders.length > 0 && (
          <div
            role="alert"
            aria-live="assertive"
            className="mx-4 my-2 rounded-[var(--md-sys-shape-corner-medium)] border-2 border-[var(--md-sys-color-error)] bg-[var(--md-sys-color-error-container)] px-4 py-3 text-[var(--md-sys-color-on-error-container)]"
          >
            <p className="text-sm font-bold uppercase tracking-wide">
              ĐÃ HỦY — DỪNG PHA CHẾ ({cancelledOrders.length})
            </p>
            <div className="mt-1 flex flex-wrap gap-3 text-xs font-mono">
              {cancelledOrders.map((c) => (
                <span key={c.id} className="line-through">
                  #{c.id.slice(-4)} {c.table ? `(Bàn ${c.table})` : '(Mang đi)'}: {c.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                </span>
              ))}
            </div>
          </div>
        )}
        {/* Attendance status indicator */}
        <div
          role="status"
          aria-label={`Attendance: ${attendanceStatusText}`}
          className="mx-4 my-2 flex items-center gap-2 rounded-[var(--md-sys-shape-corner-medium)] border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface)]/5 px-3 py-2 text-[11px] font-medium uppercase tracking-wider"
        >
          <span className="inline-flex items-center gap-1">
            {shiftAttendance?.status === 'active' ? '🕒 ACTIVE' : shiftAttendance?.status === 'scheduled' ? '🕕 SCHEDULED' : attendanceLoading ? '⏳ LOADING' : attendanceError ? '❌ ERROR' : '⛔ NOT CLOCKED IN'}
          </span>
          {canClockOut && shiftAttendance?.status === 'active' && (
            <span className="text-[10px] text-emerald-400/90">Can clock out</span>
          )}
        </div>
        {attendanceError && (
          <div
            role="alert"
            aria-live="polite"
            className="mx-4 mt-1 text-center text-[11px] font-medium text-[var(--md-sys-color-error)]"
          >
            Không thể xác định trạng thái điểm danh / Failed to load attendance status
          </div>
        )}
        <StitchKDSNew
          tickets={tickets}
          pendingOrders={Object.fromEntries([...orderIdMap].map(([displayId, id]) => [displayId, pendingOrders[id] ?? false]))}
          mutationErrors={Object.fromEntries([...orderIdMap].filter(([, id]) => mutationErrors[id]).map(([displayId, id]) => [displayId, mutationErrors[id]!]))}
          stationName="KITCHEN STATION"
          stationLabel="STATION 01"
          stationLocation="MAIN KITCHEN"
          stationLoad={stationLoadPct}
          avgPrepTime={`${avgTime}M`}
          isLoading={isLoading || attendanceLoading}
          error={isError ? errorMessage : null}
          onCompleteTicket={handleCompleteTicket}
          onStartPrep={handleStartPrep}
          onPickupOrder={handlePickupOrder}
          onRefresh={handleRetry}
          activeFilter={viewFilter}
          onFilterChange={(filter) => {
            if (filter) setViewFilter(filter);
          }}
          soundEnabled={soundEnabled}
          isFullscreen={isFullscreen}
          onToggleSound={() => setSoundEnabled(!soundEnabled)}
          onToggleFullscreen={toggleFullscreen}
        />
      </div>
    </>
  );
}
