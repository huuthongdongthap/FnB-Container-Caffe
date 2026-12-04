/**
 * StitchKDSNew — Empty state component
 *
 * Displayed when no tickets match the current filter or no tickets exist.
 */

'use client';

import { useTranslation } from 'react-i18next';
import { CheckCircle2, RefreshCw } from 'lucide-react';

export function EmptyState({ onRefresh }: { onRefresh?: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
      <CheckCircle2 className="mb-4 h-16 w-16 text-[var(--kds-on-surface-variant,#c5c6cd)] opacity-30" aria-hidden="true" />
      <h3
        className="mb-2 text-[32px] leading-[1.2] font-bold text-[var(--kds-on-surface,#d4e3ff)]"
        style={{ fontFamily: 'var(--aura-font-display)' }}
      >
        {t('kds.allClear', 'All Clear!')}
      </h3>
      <p className="mb-6 max-w-xs text-[16px] leading-[1.5] text-[var(--kds-on-surface-variant,#c5c6cd)]">
        {t('kds.emptyDescription', 'No tickets to display. New orders will appear here.')}
      </p>
      {onRefresh && (
        <button type="button"
          onClick={onRefresh}
          className="flex items-center gap-2 rounded-lg bg-[var(--kds-surface-container-high,#172b45)] px-4 py-2 text-[12px] leading-none tracking-[0.1em] font-bold uppercase text-[var(--kds-primary,#b8c7e2)] transition-colors hover:bg-[var(--kds-surface-container,#0b203a)]"
          style={{ fontFamily: "var(--aura-font-body)" }}
          aria-label={t('common.refresh', 'Refresh')}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t('common.refresh', 'Refresh')}
        </button>
      )}
    </div>
  );
}
