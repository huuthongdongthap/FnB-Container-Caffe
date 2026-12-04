'use client';

import { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { apiFetch } from '@/lib/api-client';
import { useAuthStore } from '@/hooks/stores/use-auth-store';
import { Package, History, Building2, Cpu } from 'lucide-react';
import type {
  IngredientItem,
  StockMovementItem,
  SupplierItem,
  PurchaseOrderItem,
  InventoryStats,
  ForecastItem,
  InventoryTab,
} from './inventory-types';
import { InventoryStatsCards } from './Inventory-stats-cards';
import { InventoryIngredientsTab } from './Inventory-ingredients-tab';
import { InventoryMovementsTab } from './Inventory-movements-tab';
import { InventorySuppliersTab } from './Inventory-suppliers-tab';
import { InventoryForecastTab } from './Inventory-forecast-tab';
import { InventoryMovementModal } from './Inventory-movement-modal';

const TABS: Array<{ id: InventoryTab; label: string; icon: typeof Package }> = [
  { id: 'overview', label: 'Tồn kho nguyên liệu', icon: Package },
  { id: 'movements', label: 'Lịch sử biến động', icon: History },
  { id: 'suppliers', label: 'Nhà cung cấp & Đơn mua', icon: Building2 },
  { id: 'forecasting', label: 'Dự báo tiêu hao AI', icon: Cpu },
];

export default function InventoryPage() {
  const queryClient = useQueryClient();
  const tenantScope = useAuthStore((s) => s.user?.tenantId) || 'default';
  const sessionVersion = useAuthStore((s) => s.sessionVersion);
  const [activeTab, setActiveTab] = useState<InventoryTab>('overview');
  const [selectedIngredientId, setSelectedIngredientId] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const ingredientsQ = useQuery<{ success: boolean; data: IngredientItem[]; summary?: InventoryStats }>({
    queryKey: ['admin-inventory-ingredients', tenantScope, sessionVersion],
    queryFn: () => apiFetch('/api/inventory/ingredients?limit=100'),
  });
  const movementsQ = useQuery<{ success: boolean; data: StockMovementItem[] }>({
    queryKey: ['admin-inventory-movements', tenantScope, sessionVersion],
    queryFn: () => apiFetch('/api/inventory/movements?limit=50'),
  });
  const suppliersQ = useQuery<{ success: boolean; data: SupplierItem[] }>({
    queryKey: ['admin-inventory-suppliers', tenantScope, sessionVersion],
    queryFn: () => apiFetch('/api/inventory/suppliers?limit=50'),
    enabled: activeTab === 'suppliers',
  });
  const purchaseOrdersQ = useQuery<{ success: boolean; data: PurchaseOrderItem[] }>({
    queryKey: ['admin-inventory-pos', tenantScope, sessionVersion],
    queryFn: () => apiFetch('/api/inventory/purchase-orders?limit=50'),
    enabled: activeTab === 'suppliers',
  });
  const forecastQ = useQuery<{ success: boolean; data: ForecastItem[] }>({
    queryKey: ['admin-inventory-forecast', tenantScope, sessionVersion],
    queryFn: () => apiFetch('/api/inventory/forecasting/run-rate'),
    enabled: activeTab === 'forecasting',
  });

  const ingredients = useMemo(() => ingredientsQ.data?.data || [], [ingredientsQ.data]);
  const selectedIngredient = useMemo(
    () => ingredients.find((i) => i.id === selectedIngredientId) ?? null,
    [ingredients, selectedIngredientId],
  );
  const movements = useMemo(() => movementsQ.data?.data || [], [movementsQ.data]);
  const suppliers = useMemo(() => suppliersQ.data?.data || [], [suppliersQ.data]);
  const purchaseOrders = useMemo(() => purchaseOrdersQ.data?.data || [], [purchaseOrdersQ.data]);
  const forecastItems = useMemo(() => forecastQ.data?.data || [], [forecastQ.data]);

  const stats: InventoryStats = useMemo(() => {
    if (ingredientsQ.data?.summary) {
      return ingredientsQ.data.summary;
    }
    let low = 0;
    let out = 0;
    let val = 0;
    for (const it of ingredients) {
      if (it.current_stock <= 0) out++;
      else if (it.current_stock <= it.min_stock) low++;
      val += (it.current_stock || 0) * (it.cost_per_unit || 0);
    }
    return { totalItems: ingredients.length, lowStockCount: low, outOfStockCount: out, totalValue: val };
  }, [ingredients, ingredientsQ.data?.summary]);

  const handleSubmitMovement = async (payload: {
    ingredientId: string;
    type: 'in' | 'out' | 'adjustment' | 'adjust' | 'waste';
    quantity: number;
    expectedStock?: number;
    expectedUpdatedAt?: string;
    notes?: string;
  }) => {
    const normalizedType = payload.type === 'adjust' ? 'adjustment' : payload.type;
    try {
      const res = await apiFetch<{ success?: boolean; ok?: boolean; error?: string }>('/api/inventory/movements', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          type: normalizedType,
          movementType: normalizedType,
        }),
      });
      if (res && (res.success === false || res.ok === false)) {
        throw new Error(res.error || 'Failed to record stock movement');
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-inventory-ingredients', tenantScope] }),
        queryClient.invalidateQueries({ queryKey: ['admin-inventory-movements', tenantScope] }),
        queryClient.invalidateQueries({ queryKey: ['admin-inventory-forecast', tenantScope] }),
      ]);
    } catch (err) {
      void queryClient.invalidateQueries({ queryKey: ['admin-inventory-ingredients', tenantScope] });
      throw err;
    }
  };

  return (
    <>
      <HelmetHead title="Quản lý kho — AURA CAFE" description="Quản lý tồn kho nguyên liệu AURA CAFE." />
      <div className="min-h-screen bg-[var(--aura-bg-base)] p-6">
        <div className="mx-auto max-w-[1400px] space-y-6">
          <div>
            <h1 className="font-display text-2xl font-bold text-[var(--aura-text-primary)]">
              Quản lý kho hàng & Nguyên vật liệu
            </h1>
            <p className="text-xs text-[var(--aura-text-muted)] mt-1">
              Theo dõi định mức tồn kho, lịch sử biến động và dự báo tiêu hao tự động
            </p>
          </div>

          {ingredientsQ.isError && (
            <div role="alert" className="rounded-xl border border-[var(--aura-error,#ffb4ab)]/30 bg-[var(--aura-error,#ffb4ab)]/10 px-4 py-3 text-xs text-[var(--aura-error,#ffb4ab)] flex items-center justify-between gap-3">
              <span>
                {ingredientsQ.error instanceof Error && ingredientsQ.error.message
                  ? `Không thể tải danh sách nguyên liệu: ${ingredientsQ.error.message}`
                  : 'Không thể tải dữ liệu kho hàng. Vui lòng thử lại.'}
              </span>
              <button
                type="button"
                onClick={() => void ingredientsQ.refetch()}
                className="shrink-0 rounded-lg border border-[var(--aura-error,#ffb4ab)]/40 px-3 py-1 font-semibold text-[var(--aura-error,#ffb4ab)] hover:bg-[var(--aura-error,#ffb4ab)]/20"
              >
                Thử lại
              </button>
            </div>
          )}
          {activeTab === 'movements' && movementsQ.isError && (
            <div role="alert" className="rounded-xl border border-[var(--aura-error,#ffb4ab)]/30 bg-[var(--aura-error,#ffb4ab)]/10 px-4 py-3 text-xs text-[var(--aura-error,#ffb4ab)] flex items-center justify-between gap-3">
              <span>
                {movementsQ.error instanceof Error && movementsQ.error.message
                  ? `Không thể tải lịch sử biến động kho: ${movementsQ.error.message}`
                  : 'Không thể tải lịch sử biến động kho. Vui lòng thử lại.'}
              </span>
              <button
                type="button"
                onClick={() => void movementsQ.refetch()}
                className="shrink-0 rounded-lg border border-[var(--aura-error,#ffb4ab)]/40 px-3 py-1 font-semibold text-[var(--aura-error,#ffb4ab)] hover:bg-[var(--aura-error,#ffb4ab)]/20"
              >
                Thử lại
              </button>
            </div>
          )}
          {activeTab === 'suppliers' && (suppliersQ.isError || purchaseOrdersQ.isError) && (
            <div role="alert" className="rounded-xl border border-[var(--aura-error,#ffb4ab)]/30 bg-[var(--aura-error,#ffb4ab)]/10 px-4 py-3 text-xs text-[var(--aura-error,#ffb4ab)] flex items-center justify-between gap-3">
              <span>
                {suppliersQ.error instanceof Error && suppliersQ.error.message
                  ? `Không thể tải nhà cung cấp: ${suppliersQ.error.message}`
                  : purchaseOrdersQ.error instanceof Error && purchaseOrdersQ.error.message
                    ? `Không thể tải đơn đặt mua hàng: ${purchaseOrdersQ.error.message}`
                    : 'Không thể tải dữ liệu nhà cung cấp hoặc đơn mua hàng. Vui lòng thử lại.'}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (suppliersQ.isError) void suppliersQ.refetch();
                  if (purchaseOrdersQ.isError) void purchaseOrdersQ.refetch();
                }}
                className="shrink-0 rounded-lg border border-[var(--aura-error,#ffb4ab)]/40 px-3 py-1 font-semibold text-[var(--aura-error,#ffb4ab)] hover:bg-[var(--aura-error,#ffb4ab)]/20"
              >
                Thử lại
              </button>
            </div>
          )}

          <InventoryStatsCards stats={stats} loading={ingredientsQ.isLoading} />

          <div className="flex items-center gap-2 border-b border-[var(--glass-border)] pb-2 overflow-x-auto">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all shrink-0 ${
                    isActive
                      ? 'bg-[var(--aura-primary,#b8c7e2)] text-[var(--aura-on-primary,#223146)] shadow-sm'
                      : 'bg-white/5 text-[var(--aura-text-muted)] hover:bg-white/10 hover:text-[var(--aura-text-primary)]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === 'overview' && (
            <InventoryIngredientsTab
              ingredients={ingredients}
              loading={ingredientsQ.isLoading}
              onOpenMovement={(item) => { setSelectedIngredientId(item.id); setIsModalOpen(true); }}
            />
          )}
          {activeTab === 'movements' && (
            <InventoryMovementsTab movements={movements} loading={movementsQ.isLoading} />
          )}
          {activeTab === 'suppliers' && (
            <InventorySuppliersTab
              suppliers={suppliers}
              purchaseOrders={purchaseOrders}
              loading={suppliersQ.isLoading || purchaseOrdersQ.isLoading}
            />
          )}
          {activeTab === 'forecasting' && (
            <InventoryForecastTab
              forecastItems={forecastItems}
              loading={forecastQ.isLoading}
              isError={forecastQ.isError}
              errorMessage={
                forecastQ.error instanceof Error && forecastQ.error.message
                  ? `Không thể tải dự báo tiêu hao: ${forecastQ.error.message}`
                  : undefined
              }
              onRetry={() => void forecastQ.refetch()}
            />
          )}
        </div>
      </div>

      <InventoryMovementModal
        ingredient={selectedIngredient}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSubmit={handleSubmitMovement}
      />
    </>
  );
}
