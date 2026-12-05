import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import type { AdminCustomer } from '@/hooks/use-admin';
import { Edit2, Eye, Trash2 } from 'lucide-react';

interface CustomerTableProps {
  customers: AdminCustomer[];
  pending?: Record<string, boolean>;
  tierFilter?: string;
  searchQuery?: string;
  className?: string;
  onViewDetail?: (customer: AdminCustomer) => void;
  onEdit?: (customer: AdminCustomer) => void;
  onDelete?: (customer: AdminCustomer) => void;
}

export function CustomerTable({
  customers,
  pending = {},
  tierFilter,
  searchQuery = '',
  className,
  onViewDetail,
  onEdit,
  onDelete,
}: CustomerTableProps) {
  const filtered = useMemo(() => {
    let result = [...customers];

    if (tierFilter) {
      const target = tierFilter.toLowerCase();
      result = result.filter((c) => (c.tier || '').toLowerCase() === target);
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone.includes(q) ||
          (c.email || '').toLowerCase().includes(q),
      );
    }

    return result;
  }, [customers, tierFilter, searchQuery]);

  if (customers.length === 0) {
    return (
      <div className="text-center py-8 text-muted">
        <span className="text-3xl block mb-2">&#128101;</span>
        <p className="text-sm">Không có khách hàng</p>
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/5">
              <th className="text-left py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Tên</th>
              <th className="text-left py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">SĐT</th>
              <th className="text-center py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Đơn hàng</th>
              <th className="text-right py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Tổng chi</th>
              <th className="text-center py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Hạng</th>
              <th className="text-center py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Gần nhất</th>
              {(onViewDetail || onEdit || onDelete) && (
                <th className="text-center py-2.5 px-3 font-medium text-muted uppercase text-xs tracking-wider">Thao tác</th>
              )}
            </tr>
          </thead>
          <tbody>
            {filtered.map((customer) => (
              <tr key={customer.id} className="border-b border-border/60 hover:bg-muted/10 transition-colors">
                <td className="py-2.5 px-3 font-medium text-foreground">{customer.name}</td>
                <td className="py-2.5 px-3 font-mono text-xs">{customer.phone}</td>
                <td className="py-2.5 px-3 text-center">{customer.totalOrders}</td>
                <td className="py-2.5 px-3 text-right font-mono font-medium">
                  {customer.totalSpent.toLocaleString('vi-VN')}₫
                </td>
                <td className="py-2.5 px-3 text-center">
                  <Badge
                    variant={
                      customer.tier?.toUpperCase() === 'VIP' || customer.tier?.toLowerCase() === 'gold'
                        ? 'info'
                        : customer.tier?.toUpperCase() === 'PLATINUM'
                          ? 'warning'
                          : 'default'
                    }
                  >
                    {customer.tier}
                  </Badge>
                </td>
                <td className="py-2.5 px-3 text-center text-xs text-muted">
                  {customer.lastVisit
                    ? new Date(customer.lastVisit).toLocaleDateString('vi-VN')
                    : '-'}
                </td>
                {(onViewDetail || onEdit || onDelete) && (
                  <td className="py-2.5 px-3 text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      {onViewDetail && (
                        <button
                          type="button"
                          onClick={() => onViewDetail(customer)}
                          aria-label={`Xem hồ sơ khách ${customer.name}`}
                          className="p-1.5 rounded-md hover:bg-muted/30 text-muted hover:text-foreground transition-colors cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {onEdit && (
                        <button
                          type="button"
                          onClick={() => onEdit(customer)}
                          disabled={pending[customer.id]}
                          aria-label={`Sửa thông tin khách ${customer.name}`}
                          className="p-1.5 rounded-md hover:bg-muted/30 text-muted hover:text-foreground transition-colors cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {onDelete && (
                        <button
                          type="button"
                          onClick={() => onDelete(customer)}
                          disabled={pending[customer.id]}
                          aria-label={`Xóa khách ${customer.name}`}
                          className="p-1.5 rounded-md hover:bg-[var(--aura-error,#ffb4ab)]/15 text-muted hover:text-[var(--aura-error,#ffb4ab)] transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filtered.length === 0 && (
        <div className="text-center py-6 text-muted">
          <p className="text-sm">Không tìm thấy khách hàng phù hợp</p>
        </div>
      )}
    </div>
  );
}
