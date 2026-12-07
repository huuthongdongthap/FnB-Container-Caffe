import { cn } from '@/lib/cn';
import { getStatusTransitionsForOrder } from './OrderTable-constants';
import type { StatusActionsProps } from './OrderTable-types';

export function StatusActions({ currentStatus, orderType, isUpdating, onUpdate, t }: StatusActionsProps) {
  const nextStatuses = getStatusTransitionsForOrder(currentStatus, orderType);

  if (!nextStatuses || nextStatuses.length === 0) {
    return <span className="text-xs text-muted">-</span>;
  }

  return (
    <div className="flex gap-1 justify-center">
      {nextStatuses.map((status) => (
        <button
          key={status}
          onClick={() => onUpdate(status)}
          disabled={isUpdating}
          className={cn(
            'px-2 py-0.5 rounded text-[10px] font-medium transition-colors',
            status === 'cancelled'
              ? 'bg-[var(--aura-error,#ffb4ab)]/15 text-[var(--aura-error,#ffb4ab)] hover:bg-[var(--aura-error,#ffb4ab)]/25'
              : 'bg-[var(--aura-primary,#b8c7e2)]/15 text-[var(--aura-primary,#b8c7e2)] hover:bg-[var(--aura-primary,#b8c7e2)]/25',
            isUpdating && 'opacity-50 cursor-not-allowed'
          )}
        >
          {isUpdating ? '...' : t(`adminOrders.status${status.charAt(0).toUpperCase() + status.slice(1)}`)}
        </button>
      ))}
    </div>
  );
}
