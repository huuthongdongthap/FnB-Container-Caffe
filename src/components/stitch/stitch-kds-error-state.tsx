/**
 * StitchKDSNew — Error state component
 *
 * Displayed when ticket fetching fails. Shows error message with retry button.
 */

'use client';

import { useTranslation } from 'react-i18next';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
      <AlertTriangle className="mb-4 h-16 w-16 text-[var(--kds-error,#ffb4ab)]" aria-hidden="true" />
      <h3
        className="mb-2 text-[32px] leading-[1.2] font-bold text-[var(--kds-on-surface,#d4e3ff)]"
        style={{ fontFamily: 'var(--aura-font-display)' }}
      >
        {t('common.error', 'Error')}
      </h3>
      <p className="mb-6 max-w-md text-[16px] leading-[1.5] text-[var(--kds-on-surface-variant,#c5c6cd)]">
        {message}
      </p>
      {onRetry && (
        <button type="button"
          onClick={onRetry}
          className="flex items-center gap-2 rounded-lg bg-[var(--kds-tertiary,#efbd8a)] px-5 py-2.5 text-[12px] leading-none tracking-[0.1em] font-bold uppercase text-[var(--kds-on-tertiary,#472a03)] transition-all hover:opacity-90"
          style={{ fontFamily: "var(--aura-font-body)" }}
          aria-label={t('common.retry', 'Retry')}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t('common.retry', 'Retry')}
        </button>
      )}
    </div>
  );
}
