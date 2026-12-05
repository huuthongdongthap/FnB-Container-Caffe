import { invalidateClientSession, readClientSession, sessionErrorRequiresLogin, storedValue } from './client-session';
import { logger } from './logger';

export const API_BASE = import.meta.env.VITE_API_BASE || (import.meta.env.DEV ? '' : 'https://aura-space-worker.sadec-marketing-hub.workers.dev');

interface ApiError {
  status: number;
  message: string;
  errors?: Record<string, string[]>;
  code?: string;
  details?: Record<string, unknown>;
  ambiguous_payment_ids?: string[];
}

export class ApiClientError extends Error {
  status: number;
  errors?: Record<string, string[]>;
  code?: string;
  details?: Record<string, unknown>;
  ambiguous_payment_ids?: string[];

  constructor({ status, message, errors, code, details, ambiguous_payment_ids }: ApiError) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.errors = errors;
    this.code = code;
    this.details = details;
    this.ambiguous_payment_ids = ambiguous_payment_ids;
  }
}

/* ── Error interceptor ───────────────────────── */

interface ErrorInterceptor {
  (error: ApiClientError, context: { path: string; method: string }): void;
}

let onError: ErrorInterceptor | null = null;

export function setErrorInterceptor(handler: ErrorInterceptor | null): void {
  onError = handler;
}

function reportError(error: ApiClientError, path: string, method: string, silent = false): void {
  // Call external interceptor if configured
  onError?.(error, { path, method });

  // Log to console in development
  if (import.meta.env.DEV && !silent) {
    if (error.status === 0) {
      logger.warn(`[API Warning] ${method} ${path}`, { status: error.status, message: error.message });
    } else {
      logger.error(`[API Error] ${method} ${path}`, { status: error.status, message: error.message });
    }
  }

  // Report to analytics endpoint (fire-and-forget) only when network is reachable.
  // Suppress 401 & 403 auth rejections to prevent client-error beacon storms when unauthenticated.
  if (error.status !== 0 && error.status !== 401 && error.status !== 403) {
    try {
      const body = JSON.stringify({
        type: 'api_error',
        status: error.status,
        message: error.message,
        path,
        method,
        url: window.location.href,
        timestamp: new Date().toISOString(),
      });
      const errorUrl = `${API_BASE}/api/client-error`;
      if (navigator.sendBeacon) {
        navigator.sendBeacon(errorUrl, body);
      } else {
        fetch(errorUrl, { method: 'POST', body, keepalive: true }).catch(() => {});
      }
    } catch {
      // Silently fail
    }
  }
}

export interface ApiFetchOptions extends RequestInit {
  silent?: boolean;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const { silent = false, ...fetchOptions } = options;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };

  // Safari ITP / Cross-Origin Bearer Token Support:
  // If a token is stored in localStorage and not explicitly provided in headers, attach Bearer auth.
  try {
    const token = typeof window !== 'undefined' ? localStorage.getItem('aura_auth_token') : null;
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // restricted storage access
  }

  const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${API_BASE}${path}`;

  // Network-level fetch — catches Safari "Load failed" / Chrome "Failed to fetch"
  let res: Response;
  try {
    // Credentials are omitted on purpose. The session cookie is SameSite=None so
    // a cross-site write would otherwise present it and be treated as the user;
    // this client never reads that cookie back, it names its credential with an
    // Authorization header instead. SSE keeps the cookie via EventSource's own
    // separate withCredentials flag, which reads are allowed to use.
    res = await fetch(url, {
      ...fetchOptions,
      headers,
    });
  } catch (networkErr) {
    if (
      (networkErr instanceof DOMException && networkErr.name === 'AbortError') ||
      (networkErr instanceof Error && networkErr.name === 'AbortError')
    ) {
      throw networkErr;
    }
    // Translate browser-level network errors into readable Vietnamese messages
    const isNetworkError =
      networkErr instanceof TypeError &&
      (networkErr.message === 'Load failed' ||
        networkErr.message === 'Failed to fetch' ||
        networkErr.message.includes('NetworkError'));
    const friendlyMessage = isNetworkError
      ? 'Không kết nối được máy chủ. Vui lòng kiểm tra mạng và thử lại.'
      : (networkErr instanceof Error ? networkErr.message : 'Lỗi kết nối không xác định');
    const apiError = new ApiClientError({ status: 0, message: friendlyMessage });
    reportError(apiError, path, fetchOptions.method ?? 'GET', silent);
    throw apiError;
  }

  if (!res.ok) {
    let body: Partial<ApiError> & { error?: string; success?: boolean } = {};
    try {
      body = await res.json();
    } catch {
      // non-JSON error response
    }
    // Some endpoints return { success: false, error: "..." } shape
    const message = body.error || body.message || `Lỗi máy chủ (${res.status})`;
    const apiError = new ApiClientError({
      status: res.status,
      message,
      errors: body.errors,
      code: body.code,
      details: body.details,
      ambiguous_payment_ids: Array.isArray(body.ambiguous_payment_ids)
        ? body.ambiguous_payment_ids.map(String)
        : Array.isArray(body.details?.ambiguous_payment_ids)
          ? (body.details.ambiguous_payment_ids as unknown[]).map(String)
          : undefined,
    });
    const presentedToken = headers.Authorization?.replace(/^Bearer /, '');
    const publicAuthAction = /\/(?:auth|mobile)\/(?:login|register|bootstrap-owner|reset-password|forgot-password|verify-email)(?:[?]|$)/.test(path);
    if (!publicAuthAction && sessionErrorRequiresLogin(res.status, body.code)) {
      if (presentedToken) {
        invalidateClientSession(presentedToken, message);
      } else {
        const hasTokenlessStoredUser =
          !readClientSession().token &&
          Boolean(
            storedValue<unknown>('aura_auth_user', null) ||
              storedValue<unknown>('aura_user_data', null) ||
              storedValue<unknown>('mobile_user', null),
          );
        if (hasTokenlessStoredUser) {
          invalidateClientSession(null, message);
        }
      }
    }
    reportError(apiError, path, fetchOptions.method ?? 'GET', silent);
    throw apiError;
  }

  // 204 No Content
  if (res.status === 204) return undefined as T;

  return await res.json();
}

export async function apiFetchBlob(
  path: string,
  options: ApiFetchOptions = {},
): Promise<Blob> {
  const { silent = false, ...fetchOptions } = options;
  const headers: Record<string, string> = {
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };
  try {
    const token = typeof window !== 'undefined' ? localStorage.getItem('aura_auth_token') : null;
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // restricted storage access
  }

  const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${API_BASE}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...fetchOptions,
      headers,
    });
  } catch (networkErr) {
    const msg = networkErr instanceof Error ? networkErr.message : 'Lỗi kết nối không xác định';
    const apiError = new ApiClientError({ status: 0, message: msg });
    reportError(apiError, path, fetchOptions.method ?? 'GET', silent);
    throw apiError;
  }

  if (!res.ok || typeof res.blob !== 'function') {
    const apiError = new ApiClientError({
      status: res.status || 500,
      message: `Lỗi tải tệp (${res.status})`,
    });
    reportError(apiError, path, fetchOptions.method ?? 'GET', silent);
    throw apiError;
  }

  return await res.blob();
}

/* ── Catalog API methods ───────────────────────── */

export const apiClient = {
  getCustomerMenu: async (opts?: { includeUnavailable?: boolean; category?: string; locale?: string }) => {
    const searchParams = new URLSearchParams();
    if (opts?.includeUnavailable) searchParams.set('include_unavailable', 'true');
    if (opts?.category) searchParams.set('category', opts.category);
    if (opts?.locale) searchParams.set('locale', opts.locale);

    const qs = searchParams.toString();
    const res = await apiFetch<{ success: boolean; data: import('@aura/domain-catalog').CustomerMenu; meta: { locale: string } }>(
      `/api/menu${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  getMenuItem: async (id: string) => {
    const res = await apiFetch<{ success: boolean; data: import('@aura/domain-catalog').CustomerMenuItem }>(
      `/api/menu/${id}`
    );
    return res.data;
  },
};

