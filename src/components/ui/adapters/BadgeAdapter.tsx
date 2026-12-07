import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

/**
 * BadgeAdapter — backward-compatible Badge rendering with Material Design 3 tokens.
 * Preserves legacy Badge API: variant (default|success|warning|destructive|info|outline).
 */
export interface BadgeAdapterProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'success' | 'warning' | 'destructive' | 'info' | 'outline';
}

const variantClasses: Record<NonNullable<BadgeAdapterProps['variant']>, string> = {
  default: 'bg-[var(--aura-secondary,#c6c6c7)]/15 text-[var(--aura-secondary,#c6c6c7)] border border-[var(--aura-outline-variant,#44474d)]',
  success: 'bg-[var(--aura-primary,#b8c7e2)]/15 text-[var(--aura-primary,#b8c7e2)] border border-[var(--aura-outline-variant,#44474d)]',
  warning: 'bg-[var(--aura-tertiary,#efbd8a)]/15 text-[var(--aura-tertiary,#efbd8a)] border border-[var(--aura-outline-variant,#44474d)]',
  destructive: 'bg-[var(--aura-error,#ffb4ab)]/15 text-[var(--aura-error,#ffb4ab)] border border-[var(--aura-outline-variant,#44474d)]',
  info: 'bg-[var(--aura-primary,#b8c7e2)]/15 text-[var(--aura-primary,#b8c7e2)] border border-[var(--aura-outline-variant,#44474d)]',
  outline: 'border border-current bg-transparent',
};

export const Badge = forwardRef<HTMLSpanElement, BadgeAdapterProps>(
  function Badge({ className, variant = 'default', children, ...rest }, ref) {
    return (
      <span
        ref={ref}
        className={cn(
          'inline-flex items-center rounded-md-full px-2.5 py-0.5 text-xs font-medium font-utility',
          variantClasses[variant],
          className,
        )}
        {...rest}
      >
        {children}
      </span>
    );
  },
);

Badge.displayName = 'Badge';