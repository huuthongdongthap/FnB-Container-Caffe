/**
 * Safe redirect and external payment URL validation helpers (OWASP A01 / CWE-601).
 */

const ALLOWED_PAYMENT_HOST_PATTERNS: RegExp[] = [
  /^(?:[a-z0-9-]+\.)?payos\.vn$/i,
  /^(?:[a-z0-9-]+\.)?auraspace\.cafe$/i,
  /^(?:[a-z0-9-]+\.)?auracafe\.vn$/i,
];

/**
 * Validates that a relative redirect target stays on the current origin.
 * Rejects protocol-relative URLs (`//evil.com`), backslash tricks (`/\evil.com`),
 * and non-http(s) schemes (`javascript:`).
 */
export function sanitizeInternalRedirect(
  nextPath: string | null | undefined,
  fallback = '/account',
  originOverride?: string,
): string {
  if (!nextPath || typeof nextPath !== 'string') {
    return fallback;
  }
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.includes('\\')) {
    return fallback;
  }
  const baseOrigin =
    originOverride ||
    (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://auraspace.cafe');
  try {
    const parsed = new URL(trimmed, baseOrigin);
    if (
      parsed.origin !== baseOrigin ||
      parsed.pathname.startsWith('//') ||
      parsed.pathname.startsWith('/\\')
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

/**
 * Validates that an external payment redirect URL uses HTTPS and points to an
 * allowlisted payment gateway host (PayOS) or the current origin.
 */
export function isAllowedPaymentUrl(
  url: string | null | undefined,
  originOverride?: string,
): url is string {
  if (!url || typeof url !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(url.trim());
    const baseOrigin =
      originOverride ||
      (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');
    if (
      baseOrigin &&
      parsed.origin === baseOrigin &&
      (parsed.protocol === 'https:' || parsed.protocol === 'http:')
    ) {
      return true;
    }
    if (parsed.protocol !== 'https:') {
      return false;
    }
    return ALLOWED_PAYMENT_HOST_PATTERNS.some((rx) => rx.test(parsed.hostname));
  } catch {
    return false;
  }
}

/**
 * Validates that a redirect target is either a safe same-origin relative path
 * or an HTTPS URL matching the payment/domain allowlist (or custom host patterns).
 */
export function isSafeRedirectUrl(
  url: string | null | undefined,
  allowedHostPatterns: RegExp[] = ALLOWED_PAYMENT_HOST_PATTERNS,
  originOverride?: string,
): url is string {
  if (!url || typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith('/')) {
    return sanitizeInternalRedirect(trimmed, '', originOverride) !== '';
  }
  try {
    const parsed = new URL(trimmed);
    const baseOrigin =
      originOverride ||
      (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '');
    if (
      baseOrigin &&
      parsed.origin === baseOrigin &&
      (parsed.protocol === 'https:' || parsed.protocol === 'http:')
    ) {
      return true;
    }
    if (parsed.protocol !== 'https:') {
      return false;
    }
    return allowedHostPatterns.some((rx) => rx.test(parsed.hostname));
  } catch {
    return false;
  }
}
