'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api-client';
import { useClientSessionScope } from '@/lib/client-session';
import { Card } from '@/components/ui/card';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { StatsCard } from '@/components/admin/StatsCard';
import { AlertTriangle, DollarSign, LayoutGrid, TrendingUp } from 'lucide-react';

interface FranchiseLocationItem {
  id: string;
  code: string;
  name: string;
  tenant_id: string;
  city?: string | null;
  royalty_percentage: number;
  status: string;
}

interface FranchiseLocationMetrics {
  location_id: string;
  code: string;
  name: string;
  tenant_id: string;
  order_count: number;
  gross_sales: number;
  royalty_percentage: number;
  royalty_amount: number;
  net_franchisee_payout: number;
}

function defaultStoreDate(daysOffset = 0): string {
  const ictMs = Date.now() + 7 * 3600_000 + daysOffset * 86400_000;
  return new Date(ictMs).toISOString().slice(0, 10);
}

function formatVnd(amount: number): string {
  return `${Math.round(amount).toLocaleString('vi-VN')} ₫`;
}

export default function FranchiseReportsPage() {
  const session = useClientSessionScope();
  const [startDate, setStartDate] = useState(() => defaultStoreDate(-29));
  const [endDate, setEndDate] = useState(() => defaultStoreDate(0));

  const locationsQuery = useQuery<{ success: boolean; data: FranchiseLocationItem[] }>({
    queryKey: ['admin-franchise-locations', session.tenantId, session.userScope],
    queryFn: () => apiFetch('/api/franchise/locations'),
  });

  const locations = locationsQuery.data?.data ?? [];
  const locationsError = locationsQuery.error instanceof Error
    ? locationsQuery.error.message
    : locationsQuery.isError
      ? 'Không thể tải danh sách cửa hàng / Failed to load locations'
      : null;

  // Track partial metric failures
  const metricsQuery = useQuery<{
    data: FranchiseLocationMetrics[];
    failedCount: number;
  }>({
    queryKey: ['admin-franchise-metrics', locations.map((l) => l.id).join(','), startDate, endDate],
    enabled: locations.length > 0,
    queryFn: async () => {
      let failedCount = 0;
      const settled = await Promise.allSettled(
        locations.map(async (loc) => {
          try {
            const res = await apiFetch<{ success: boolean; data: FranchiseLocationMetrics }>(
              `/api/franchise/locations/${encodeURIComponent(loc.id)}/metrics?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`
            );
            return { success: true, data: res.data, failed: false };
          } catch {
            failedCount++;
            return { success: false, data: null as any, failed: true };
          }
        })
      );
      const results = settled
        .filter((r): r is PromiseFulfilledResult<{ success: true; data: FranchiseLocationMetrics; failed: boolean }> =>
          r.status === 'fulfilled' && r.value.success && r.value.data
        )
        .map((r) => r.value.data);
      return { data: results, failedCount };
    },
    select: (result) => ({
      data: result.data,
      failedCount: result.failedCount,
    }),
  });

  const rows = metricsQuery.data?.data ?? [];
  const partialFailure = (metricsQuery.data?.failedCount ?? 0) > 0;
  const totalGross = rows.reduce((sum, r) => sum + r.gross_sales, 0);
  const totalRoyalty = rows.reduce((sum, r) => sum + r.royalty_amount, 0);
  const totalNetPayout = rows.reduce((sum, r) => sum + r.net_franchisee_payout, 0);

  return (
    <div className="space-y-6 p-4 md:p-6">
      <HelmetHead
        title="Báo cáo Nhượng quyền & Royalty | Aura Cafe Admin"
        description="Đối soát doanh thu đa chi nhánh và phí bản quyền nhượng quyền AURA SPACE"
      />

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-[var(--aura-text-primary)]">
            Đối soát Nhượng quyền & Phí Bản quyền (Royalty)
          </h1>
          <p className="text-sm text-[var(--aura-text-secondary)]">
            Doanh thu và phí royaly theo từng điểm bán nhượng quyền
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="text-xs font-medium text-[var(--aura-chrome-soft)] ml-auto mr-2">
            Từ ngày
          </label>
          <input
            type="date"
            aria-label="Từ ngày"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white"
          />
          <span className="text-sm text-white/60">→</span>
          <input
            type="date"
            aria-label="Đến ngày"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white"
          />
        </div>
      </div>

      {partialFailure && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <p className="font-semibold">
              Không thể tải dữ liệu cho {(metricsQuery.data?.failedCount ?? 0)} chi nhánh:
            </p>
            <p className="text-xs text-amber-200/80">Vui lòng thử lại sau / Failed locations unavailable</p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatsCard
          title="Tổng doanh thu chuỗi (Gross Sales)"
          value={totalGross}
          type="revenue"
          icon={<DollarSign className="h-6 w-6 text-[var(--aura-primary)]" />}
        />
        <StatsCard
          title="Tổng phí Royalty phải thu"
          value={totalRoyalty}
          type="revenue"
          icon={<TrendingUp className="h-6 w-6 text-emerald-400" />}
        />
        <StatsCard
          title="Thực nhận đối tác (Net Payout)"
          value={totalNetPayout}
          type="revenue"
          icon={<LayoutGrid className="h-6 w-6 text-sky-400" />}
        />
      </div>

      <Card className="overflow-x-auto p-4">
        {locationsError ? (
          <div className="py-8 text-center">
            <p className="text-sm text-red-400 mb-2">Lỗi tải dữ liệu: {locationsError}</p>
            <button
              type="button"
              onClick={() => locationsQuery.refetch()}
              className="rounded-lg bg-white/10 px-4 py-2 text-sm text-white hover:bg-white/20"
            >
              Thử lại / Retry
            </button>
          </div>
        ) : locationsQuery.isLoading ? (
          <p className="py-8 text-center text-sm text-white/60">Đang tải số liệu nhượng quyền...</p>
        ) : metricsQuery.isLoading ? (
          <p className="py-8 text-center text-sm text-white/60">Đang tải chỉ số doanh thu...</p>
        ) : locations.length === 0 ? (
          <p className="py-8 text-center text-sm text-white/60">
            Chưa có cửa hàng nhượng quyền nào được đăng ký trong phạm vi chi nhánh này.
          </p>
        ) : (
          <>
            {partialFailure && (
              <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                Một số chỉ số doanh thu không khả dụng / Some revenue data unavailable
              </div>
            )}
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="border-b border-white/10 text-xs uppercase text-white/60">
                <tr>
                  <th className="py-3 pr-4">Mã điểm bán</th>
                  <th className="py-3 pr-4">Tên cửa hàng</th>
                  <th className="py-3 pr-4 text-right">Số đơn</th>
                  <th className="py-3 pr-4 text-right">Doanh thu gộp</th>
                  <th className="py-3 pr-4 text-right">Royalty (%)</th>
                  <th className="py-3 pr-4 text-right">Phí Royalty</th>
                  <th className="py-3 text-right">Đối tác thực nhận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {rows.map((row) => (
                  <tr key={row.location_id}>
                    <td className="py-3 pr-4 font-mono text-xs">{row.code}</td>
                    <td className="py-3 pr-4 font-medium">{row.name}</td>
                    <td className="py-3 pr-4 text-right">{row.order_count}</td>
                    <td className="py-3 pr-4 text-right">{formatVnd(row.gross_sales)}</td>
                    <td className="py-3 pr-4 text-right">{row.royalty_percentage}%</td>
                    <td className="py-3 pr-4 text-right font-semibold text-emerald-400">{formatVnd(row.royalty_amount)}</td>
                    <td className="py-3 text-right">{formatVnd(row.net_franchisee_payout)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
    </div>
  );
}
