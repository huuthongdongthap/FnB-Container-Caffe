/**
 * Scheduled Cron Handler for Cloudflare Worker
 */

import { pruneOldMetrics, recordMetric } from './lib/metrics-collector';
import { dispatchAlerts } from './lib/alert-dispatcher';
import { withPrimarySession } from './lib/db';
import { createLogger } from './middleware/logger';
import type { Env } from './types/env';
import {
  checkOverdueOrders,
  expireUnpaidOnlineOrders,
  checkInventoryAlerts,
  retryPendingRefundLoyaltyWork,
  processErpnextRetryQueue,
  processErpnextProductSync,
  sendCashbackExpiryWarnings,
  syncMauticContacts,
  detectWinbackCandidates,
  detectBirthdayCandidates,
  runCampaignTriggers,
  runSopReminders,
  runPaymentReconciliation,
} from './routes/cron';
import {
  autoPostDailySpecials,
  autoPostNewPromotions,
  autoPostWeeklyHighlights,
} from './routes/mixpost';
import { sendShiftReminders } from './routes/reminders/shifts/route';
import { runSaasLifecycleCron } from './lib/saas-lifecycle-cron';
import { mineProductAffinitiesForAllTenants } from './routes/recommendations';

export async function handleScheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
  now = Number.isFinite(controller.scheduledTime) ? new Date(controller.scheduledTime) : new Date(),
): Promise<void> {
  const primaryDb = env.AURA_DB ? withPrimarySession(env.AURA_DB) : env.AURA_DB;
  const primaryEnv: Env = env.AURA_DB ? { ...env, AURA_DB: primaryDb } : env;

  const log = createLogger({ route: 'scheduled-cron' });

  const safeWait = (jobName: string, promise: Promise<unknown>) => {
    ctx.waitUntil(
      promise.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        log.error('Scheduled cron job failed', { job: jobName, error: message });
        if (primaryDb) {
          recordMetric(primaryDb, 'cron_job_error', 1, { job: jobName });
        }
      })
    );
  };

  safeWait('checkOverdueOrders', checkOverdueOrders(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('expireUnpaidOnlineOrders', expireUnpaidOnlineOrders(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('checkInventoryAlerts', checkInventoryAlerts(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('retryPendingRefundLoyaltyWork', retryPendingRefundLoyaltyWork(primaryEnv));
  safeWait('runPaymentReconciliation', runPaymentReconciliation(primaryEnv as unknown as Record<string, unknown>, { tenantId: '*' }));
  safeWait('pruneOldMetrics', pruneOldMetrics(primaryDb, 30));
  safeWait('processErpnextRetryQueue', processErpnextRetryQueue(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('processErpnextProductSync', processErpnextProductSync(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('sendCashbackExpiryWarnings', sendCashbackExpiryWarnings(primaryEnv as unknown as Record<string, unknown>, '*'));
  safeWait('mauticSyncAndRetention', (async () => {
    try {
      await syncMauticContacts(primaryEnv as unknown as Record<string, unknown>);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      log.error('Scheduled mautic contact sync failed', { job: 'syncMauticContacts', error: message });
      if (primaryDb) {
        recordMetric(primaryDb, 'cron_job_error', 1, { job: 'syncMauticContacts' });
      }
    }
    const results = await Promise.allSettled([
      detectWinbackCandidates(primaryEnv as unknown as Record<string, unknown>),
      detectBirthdayCandidates(primaryEnv as unknown as Record<string, unknown>),
    ]);
    results.forEach((res, idx) => {
      if (res.status === 'rejected') {
        const subJob = idx === 0 ? 'detectWinbackCandidates' : 'detectBirthdayCandidates';
        const message = res.reason instanceof Error ? res.reason.message : String(res.reason);
        log.error('Scheduled retention detection failed', { job: subJob, error: message });
        if (primaryDb) {
          recordMetric(primaryDb, 'cron_job_error', 1, { job: subJob });
        }
      }
    });
  })());
  safeWait('autoPostDailySpecials', autoPostDailySpecials(primaryEnv as unknown as Record<string, unknown>, undefined, now));
  safeWait('autoPostNewPromotions', autoPostNewPromotions(primaryEnv as unknown as Record<string, unknown>, undefined, now));
  safeWait('autoPostWeeklyHighlights', autoPostWeeklyHighlights(primaryEnv as unknown as Record<string, unknown>, undefined, now));
  safeWait('runCampaignTriggers', runCampaignTriggers(primaryEnv as unknown as Record<string, unknown>));
  safeWait('runSopReminders', runSopReminders(primaryEnv as unknown as Record<string, unknown>));
  safeWait('sendShiftReminders', sendShiftReminders(primaryEnv as unknown as Record<string, unknown>));
  safeWait('runSaasLifecycleCron', runSaasLifecycleCron(primaryEnv));
  safeWait('mineProductAffinitiesForAllTenants', mineProductAffinitiesForAllTenants(primaryEnv));
  safeWait('dispatchAlerts', dispatchAlerts(primaryEnv));
}
