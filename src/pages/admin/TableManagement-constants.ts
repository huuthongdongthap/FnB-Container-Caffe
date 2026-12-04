import type { CafeTableRow } from './TableManagement-types';

export const STATUS_KEYS_MAP: Record<string, string> = {
	Available: 'statusAvailable',
	available: 'statusAvailable',
	Occupied: 'statusOccupied',
	occupied: 'statusOccupied',
	Reserved: 'statusReserved',
	reserved: 'statusReserved',
	Overdue: 'statusOverdue',
	overdue: 'statusOverdue',
};

export function normalizeTableStatusUI(status: string | undefined | null): CafeTableRow['status'] {
	const s = String(status || '').trim().toLowerCase();
	if (s === 'occupied') return 'Occupied';
	if (s === 'reserved') return 'Reserved';
	if (s === 'overdue') return 'Overdue';
	return 'Available';
}

export const STATUS_OPTIONS: Array<{ value: CafeTableRow['status']; dot: string }> = [
	{ value: 'Available', dot: 'bg-[var(--aura-secondary,#c6c6c7)]' },
	{ value: 'Occupied', dot: 'bg-[var(--aura-tertiary,#efbd8a)]' },
	{ value: 'Reserved', dot: 'bg-[var(--aura-primary,#b8c7e2)]' },
	{ value: 'Overdue', dot: 'bg-[var(--aura-error,#ffb4ab)]' },
];

export const ACTIVE_ORDER_STATUSES = new Set(['pending', 'confirmed', 'preparing', 'ready']);
