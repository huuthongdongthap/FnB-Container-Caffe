/**
 * Canonical Sensitive Data Redaction Policy
 * Ensures credentials, tokens, and payment secrets never enter audit logs.
 */

const SENSITIVE_SUBSTRING_PATTERN = /password|passwd|token|secret|api_key|apikey|access_token|refresh_token|auth_token|authorization|bearer|cookie|credential|card_number|private_key/i;
const SENSITIVE_EXACT_TOKENS = new Set(['pin', 'pan', 'cvv', 'cvc']);
const JWT_PATTERN = /ey[A-Za-z0-9_-]{4,}\.ey[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
const CARD_NUMBER_PATTERN = /(?<!\d)(?:4\d{3}(?:[\s-]?\d{4}){2}(?:[\s-]?\d{4}|\d)?|5[1-5]\d{2}(?:[\s-]?\d{4}){3}|3[47]\d{2}[\s-]?\d{6}[\s-]?\d{5}|6(?:011|5\d{2})(?:[\s-]?\d{4}){3})(?!\d)/g;

export function isSensitiveKey(key: string): boolean {
  if (SENSITIVE_SUBSTRING_PATTERN.test(key)) return true;
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.some((token) => SENSITIVE_EXACT_TOKENS.has(token));
}

export function redactSensitiveValue(val: unknown): unknown {
  if (typeof val === 'string') {
    let redacted = val.replace(JWT_PATTERN, '[JWT_REDACTED]');
    redacted = redacted.replace(CARD_NUMBER_PATTERN, (match) => {
      const cleanNum = match.replace(/[\s-]/g, '');
      return `**** **** **** ${cleanNum.slice(-4)}`;
    });
    return redacted;
  }
  return val;
}

export function redactSensitiveData(data: unknown, seen = new WeakSet()): unknown {
  if (data === null || data === undefined) return data;
  if (data instanceof Date) return new Date(data.getTime());
  if (typeof data !== 'object') return redactSensitiveValue(data);

  if (seen.has(data as object)) return '[CIRCULAR]';
  seen.add(data as object);

  if (Array.isArray(data)) {
    const mapped = data.map(item => redactSensitiveData(item, seen));
    seen.delete(data as object);
    return mapped;
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = redactSensitiveData(value, seen);
    }
  }
  seen.delete(data as object);
  return result;
}
