import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useAdmin } from '@/hooks/use-admin';
import { SyncStatus } from '@/components/admin/SyncStatus';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { HelmetHead } from '@/components/seo/HelmetHead';
import { apiFetch } from '@/lib/api-client';
import { SYNC_ENTITIES } from './erpnext-sync-types';
import type { SyncLogEntry } from './erpnext-sync-types';
import { SyncEntityCard } from './sync-entity-card';
import { SyncLogList } from './sync-log-list';

function normalizeSyncLogEntry(raw: Record<string, unknown>, idx: number): SyncLogEntry {
  const rawError = raw.error ? String(raw.error) : '';
  const status: 'success' | 'error' =
    raw.status === 'success' || raw.status === 'error'
      ? raw.status
      : rawError
        ? 'error'
        : 'success';
  const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint : '';
  return {
    id: String(raw.id ?? `log-${idx}`),
    entity: String(raw.entity ?? (endpoint || 'ERPNext')),
    action: String(raw.action ?? raw.method ?? 'sync'),
    status,
    message: String(raw.message ?? (rawError || endpoint || 'OK')),
    timestamp: String(raw.timestamp ?? raw.created_at ?? new Date().toISOString()),
  };
}

export default function AdminERPNExtSyncPage() {
  const { t } = useTranslation('erpnextSync');
  const queryClient = useQueryClient();
  const { syncStatus, isLoadingSyncStatus } = useAdmin({
    enableStats: false,
    enableOrders: false,
    enableCustomers: false,
  });
  const [syncLogs, setSyncLogs] = useState<SyncLogEntry[]>([]);
  const [statusError, _setStatusError] = useState<string | null>(null);
  const [syncingEntity, setSyncingEntity] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);

  const manualSyncDisabled = syncStatus?.manualSyncSupported === false;
  const isNotConfigured = syncStatus?.configured === false;
  const triggersDisabled = manualSyncDisabled || isNotConfigured;

  useEffect(() => {
    const rawStatus = syncStatus as
      | (typeof syncStatus & {
          logs?: Array<Record<string, unknown>>;
          data?: { logs?: Array<Record<string, unknown>> };
        })
      | undefined;
    const remoteLogs = rawStatus?.logs ?? rawStatus?.data?.logs;
    if (Array.isArray(remoteLogs)) {
      setSyncLogs(remoteLogs.map((entry, idx) => normalizeSyncLogEntry(entry, idx)));
    } else if (!isLoadingSyncStatus) {
      setSyncLogs([]);
    }
  }, [syncStatus, isLoadingSyncStatus]);

  const appendLog = (entry: Omit<SyncLogEntry, 'id' | 'timestamp'>) => {
    setSyncLogs((prev) => [
      { ...entry, id: `L${Date.now()}`, timestamp: new Date().toISOString() },
      ...prev,
    ]);
  };

  const triggerSync = async (entity: string) => {
    if (triggersDisabled) return;
    setSyncingEntity(entity);
    try {
      const res = await apiFetch<{ success?: boolean; count?: number; synced?: number; message?: string; error?: string }>(`/api/admin/erpnext-sync/${entity.toLowerCase()}`, { method: 'POST' });
      void queryClient.invalidateQueries({ queryKey: ['admin-sync-status'] });
      if (res?.success === false) {
        appendLog({ entity, action: 'sync', status: 'error', message: res.error || t('syncConnectionError', { entity }) });
        return;
      }
      const count = res?.count ?? res?.synced;
      appendLog({
        entity,
        action: 'sync',
        status: 'success',
        message: res?.message || t('syncSuccess', { entity, ...(count !== undefined ? { count } : {}) }),
      });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : t('manualSyncUnsupported');
      appendLog({ entity, action: 'sync', status: 'error', message: msg });
    } finally {
      setSyncingEntity(null);
    }
  };

  const handleSyncAll = async () => {
    if (triggersDisabled) return;
    setSyncingAll(true);
    try {
      const res = await apiFetch<{ success?: boolean; count?: number; synced?: number; message?: string; error?: string }>('/api/admin/erpnext-sync/sync-all', { method: 'POST' });
      void queryClient.invalidateQueries({ queryKey: ['admin-sync-status'] });
      if (res?.success === false) {
        appendLog({ entity: 'All', action: 'sync-all', status: 'error', message: res.error || t('syncAllConnectionError') });
        return;
      }
      const count = res?.count ?? res?.synced;
      appendLog({
        entity: 'All',
        action: 'sync-all',
        status: 'success',
        message: res?.message || t('syncAllSuccess', count !== undefined ? { count } : undefined),
      });
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : t('manualSyncUnsupported');
      appendLog({ entity: 'All', action: 'sync-all', status: 'error', message: msg });
    } finally {
      setSyncingAll(false);
    }
  };

  return (
    <>
      <HelmetHead
        title="Dong bo ERPNext — ERPNext Sync — AURA CAFE"
        description="Dong bo du lieu don hang, san pham, khach hang voi ERPNext tai AURA CAFE. Sync orders, products & customers with ERPNext."
      />
      <div className="min-h-screen bg-background p-6">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center justify-between mb-6">
            <h1 className="text-2xl font-display font-bold">{t('syncTitle')}</h1>
            <Button onClick={handleSyncAll} loading={syncingAll} disabled={syncingAll || triggersDisabled}>
              &#8635; {t('syncAll')}
            </Button>
          </div>

          {triggersDisabled && (
            <div
              role="status"
              className="mb-6 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200"
            >
              <p className="font-semibold">
                {isNotConfigured ? t('notConfiguredTitle') : t('manualSyncDisabledTitle')}
              </p>
              <p className="mt-1 text-xs opacity-90">
                {isNotConfigured ? t('notConfiguredDescription') : t('manualSyncDisabledDescription')}
              </p>
            </div>
          )}

          <Card className="mb-6">
            <CardHeader>
              <h2 className="font-display font-semibold">{t('syncStatusTitle')}</h2>
            </CardHeader>
            <CardBody>
              <SyncStatus status={syncStatus} isLoading={isLoadingSyncStatus} />
              {statusError && (
                <p role="alert" className="mt-2 text-xs text-red-400">
                  {statusError}
                </p>
              )}
            </CardBody>
          </Card>

          <Card className="mb-6">
            <CardHeader>
              <h2 className="font-display font-semibold">{t('syncByEntity')}</h2>
            </CardHeader>
            <CardBody>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {SYNC_ENTITIES.map((entity) => (
                  <SyncEntityCard
                    key={entity}
                    entity={entity}
                    syncingEntity={syncingEntity}
                    syncLogs={syncLogs}
                    disabled={triggersDisabled}
                    onSync={triggerSync}
                  />
                ))}
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader>
              <h2 className="font-display font-semibold">{t('syncLogsTitle')}</h2>
            </CardHeader>
            <CardBody>
              <SyncLogList logs={syncLogs} />
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
