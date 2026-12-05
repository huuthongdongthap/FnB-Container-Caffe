import { Cpu, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ForecastItem } from './inventory-types';

type RawForecastRecord = ForecastItem & {
  item_id?: string;
  item_sku?: string;
  item_name?: string;
  suggested_reorder_qty?: number;
};

interface InventoryForecastTabProps {
  forecastItems: ForecastItem[];
  loading?: boolean;
  isError?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
}

export function InventoryForecastTab({
  forecastItems,
  loading,
  isError,
  errorMessage,
  onRetry,
}: Readonly<InventoryForecastTabProps>) {
  return (
    <div className="space-y-4">
      {isError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--aura-error,#ffb4ab)]/30 bg-[var(--aura-error,#ffb4ab)]/10 px-4 py-3 text-xs text-[var(--aura-error,#ffb4ab)] flex items-center justify-between gap-3"
        >
          <span>
            {errorMessage || 'Không thể tải dữ liệu dự báo tiêu hao. Vui lòng kiểm tra quyền truy cập hoặc thử lại.'}
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 rounded-lg border border-[var(--aura-error,#ffb4ab)]/40 px-3 py-1 font-semibold text-[var(--aura-error,#ffb4ab)] hover:bg-[var(--aura-error,#ffb4ab)]/20"
            >
              Thử lại
            </button>
          )}
        </div>
      )}
      {/* AI banner */}
      <div className="p-4 rounded-xl border border-[var(--glass-border)] bg-[rgba(201,214,223,0.04)] flex items-start gap-3">
        <Cpu className="w-5 h-5 text-[var(--aura-chrome-light)] mt-0.5 shrink-0" />
        <div className="text-xs text-[var(--aura-text-muted)] space-y-1">
          <p className="font-semibold text-[var(--aura-text-primary)]">
            Dự báo tiêu hao tự động bằng Trí tuệ nhân tạo (Edge AI)
          </p>
          <p>
            Mô hình phân tích lịch sử biến động kho trong 7 ngày gần nhất, kết hợp tốc độ bán hàng tại quầy để tính toán số ngày tồn khả dụng (Days-of-Supply) và đề xuất số lượng đặt hàng an toàn (Safety Stock Reorder).
          </p>
        </div>
      </div>

      {/* Forecast Table */}
      <div className="rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-[var(--aura-text-primary)]">
            <thead className="bg-white/5 border-b border-[var(--glass-border)] text-[var(--aura-text-muted)] font-semibold uppercase tracking-wider">
              <tr>
                <th className="py-3 px-4">Mã SKU</th>
                <th className="py-3 px-4">Tên mặt hàng</th>
                <th className="py-3 px-4 text-right">Tồn hiện tại</th>
                <th className="py-3 px-4 text-right">Tốc độ tiêu hao / ngày</th>
                <th className="py-3 px-4 text-right">Số ngày tồn còn lại (DOS)</th>
                <th className="py-3 px-4 text-center">Cảnh báo rủi ro</th>
                <th className="py-3 px-4 text-right">Đề xuất đặt lại (AI)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-border)]">
              {loading && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[var(--aura-text-muted)]">
                    Đang tính toán dự báo tiêu hao AI...
                  </td>
                </tr>
              )}
              {!loading && isError && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[var(--aura-error,#ffb4ab)]">
                    Không thể tải dự báo tiêu hao kho hàng.
                  </td>
                </tr>
              )}
              {!loading && !isError && forecastItems.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[var(--aura-text-muted)]">
                    Chưa có đủ dữ liệu lịch sử để dự báo
                  </td>
                </tr>
              )}
              {!loading && !isError &&
                forecastItems.map((rawItem, idx) => {
                  const item = rawItem as RawForecastRecord;
                  const id = item.id || item.item_id || `forecast-${idx}`;
                  const sku = item.sku || item.item_sku || '—';
                  const name = item.name || item.item_name || '—';
                  const reorderQty = item.recommended_reorder_qty ?? item.suggested_reorder_qty;
                  const currentStock = Number(item.current_stock ?? 0);
                  const risk = item.risk_level || 'HEALTHY';
                  const isCritical = risk === 'CRITICAL';
                  const isWarning = risk === 'WARNING';

                  return (
                    <tr key={id} className="hover:bg-white/5 transition-colors">
                      <td className="py-3 px-4 font-mono text-[var(--aura-chrome-light)]">
                        {sku}
                      </td>
                      <td className="py-3 px-4 font-medium">{name}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold">
                        {currentStock.toLocaleString()} {item.unit || 'đv'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-[var(--aura-text-muted)]">
                        {item.daily_run_rate ?? '0.00'} / ngày
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold">
                        <span className={
                          isCritical ? 'text-[var(--aura-error,#ffb4ab)]' : isWarning ? 'text-[var(--aura-tertiary,#efbd8a)]' : 'text-[var(--aura-secondary,#c6c6c7)]'
                        }>
                          {item.days_of_supply !== undefined && item.days_of_supply < 900
                            ? `${item.days_of_supply} ngày`
                            : '> 30 ngày'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        {isCritical ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--aura-error,#ffb4ab)]/20 text-[var(--aura-error,#ffb4ab)]">
                            <AlertTriangle className="w-3 h-3" />
                            Nguy cấp (&le; 2 ngày)
                          </span>
                        ) : isWarning ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--aura-tertiary,#efbd8a)]/20 text-[var(--aura-tertiary,#efbd8a)]">
                            <AlertTriangle className="w-3 h-3" />
                            Cảnh báo (&le; 5 ngày)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--aura-secondary,#c6c6c7)]/20 text-[var(--aura-secondary,#c6c6c7)]">
                            <CheckCircle2 className="w-3 h-3" />
                            An toàn
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-[var(--aura-primary,#b8c7e2)]">
                        {reorderQty
                          ? `+${reorderQty} ${item.unit || ''}`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
