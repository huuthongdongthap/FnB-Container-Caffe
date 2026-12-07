import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';
import type { Tab } from './types';

interface ManageMenuTabBarProps {
  activeTab: Tab;
  onChange: (tab: Tab) => void;
}

/**
 * Tab strip for the menu admin page. Extracted from ManageMenu so the page stays
 * under the file-size budget as more admin surfaces are added.
 */
export function ManageMenuTabBar({ activeTab, onChange }: ManageMenuTabBarProps) {
  const { t } = useTranslation();

  const tabs: Array<{ key: Tab; label: string }> = [
    { key: 'products', label: t('adminMenu.tabProducts') },
    { key: 'categories', label: t('adminMenu.tabCategories') },
    { key: 'modifiers', label: t('adminMenu.tabModifiers') },
    { key: 'happy-hour', label: t('adminMenu.tabHappyHour', { defaultValue: 'Giờ vàng (Happy Hour)' }) },
  ];

  return (
    <div className="mb-6 flex gap-1 border-b border-[var(--aura-outline-variant,#44474d)]">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          onClick={() => onChange(tab.key)}
          className={cn(
            'px-4 py-3 text-sm font-medium transition-colors border-b-2 -mb-px',
            activeTab === tab.key
              ? 'border-[var(--aura-primary,#b8c7e2)] text-[var(--aura-primary,#b8c7e2)]'
              : 'border-transparent text-[var(--aura-text-muted,#8a8e96)] hover:text-[var(--aura-on-surface,#d4e3ff)]',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
