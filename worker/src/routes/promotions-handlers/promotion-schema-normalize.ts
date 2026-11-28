/**
 * Canonical promotion field normalization shared by the legacy handlers,
 * the OpenAPI handlers and the public signage reader.
 *
 * The promotions table evolved two column families: the canonical
 * (`discount_type` / `discount_value` / `max_uses` / `current_uses`) and the
 * legacy (`type` / `percent` / `value` / `usage_limit` / `usage_count`).
 * `percent` and `discount_value` both default to 0 and are NOT NULL, so a
 * plain `COALESCE(percent, discount_value)` silently returns 0 for rows that
 * only populate the other family. Pick the first non-zero candidate instead.
 */

const FIXED_TYPE_TOKENS = new Set(['fixed', 'fixed_amount', 'amount', 'vnd', 'fixed_value']);

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** First non-zero finite candidate, else 0. */
export function firstNonZeroNumber(...candidates: unknown[]): number {
  for (const candidate of candidates) {
    const n = toFiniteNumber(candidate);
    if (n !== null && n !== 0) return n;
  }
  return 0;
}

/** Largest finite candidate >= 0, else 0. */
function maxNonNegative(...candidates: unknown[]): number {
  let max = 0;
  for (const candidate of candidates) {
    const n = toFiniteNumber(candidate);
    if (n !== null && n > max) max = n;
  }
  return max;
}

export type NormalizedPromotionType = 'percentage' | 'fixed';

export function normalizePromotionDiscountType(
  row: Record<string, unknown> | null | undefined,
): NormalizedPromotionType {
  if (!row) return 'percentage';
  const raw = String(row.discount_type ?? row.type ?? '').trim().toLowerCase();
  return FIXED_TYPE_TOKENS.has(raw) ? 'fixed' : 'percentage';
}

/**
 * Discount magnitude regardless of which column family stored it:
 * percentage points for percentage promos, VND for fixed promos.
 *
 * Canonical `discount_value` takes precedence over legacy `percent`/`value`
 * so a stale or default `percent` column never shadows fixed-amount discounts
 * or canonical updates.
 */
export function normalizePromotionDiscountValue(
  row: Record<string, unknown> | null | undefined,
): number {
  if (!row) return 0;
  if (normalizePromotionDiscountType(row) === 'fixed') {
    return firstNonZeroNumber(row.discount_value, row.value, row.percent);
  }
  return firstNonZeroNumber(row.discount_value, row.percent, row.value);
}

export function normalizePromotionMinOrder(
  row: Record<string, unknown> | null | undefined,
): number {
  if (!row) return 0;
  return firstNonZeroNumber(row.min_order_value, row.min_order, row.min_order_amount);
}

export function normalizePromotionMaxDiscount(
  row: Record<string, unknown> | null | undefined,
): number {
  if (!row) return 0;
  return firstNonZeroNumber(row.max_discount_value, row.max_discount, row.max_discount_amount);
}

export function normalizePromotionUsageLimit(
  row: Record<string, unknown> | null | undefined,
): number {
  if (!row) return 0;
  return maxNonNegative(row.max_uses, row.usage_limit);
}

export function normalizePromotionUsageCount(
  row: Record<string, unknown> | null | undefined,
): number {
  if (!row) return 0;
  return maxNonNegative(row.current_uses, row.used_count, row.usage_count);
}

/** Tenants stored as NULL/blank belong to the flagship 'default' tenant. */
export function normalizePromotionTenant(raw: unknown): string {
  const tenant = typeof raw === 'string' ? raw.trim() : '';
  if (!tenant || tenant === '*' || tenant.toLowerCase() === 'hq') return 'default';
  return tenant;
}
