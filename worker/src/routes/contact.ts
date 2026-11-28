/**
 * Contact Routes
 * Converted from routes/contact.js with TypeScript.
 * POST /api/contact - submit a contact message
 */

import { jsonResponse, errorResponse } from '../middleware/cors';
import { createLogger } from '../middleware/logger';
import { contactSchema } from '../lib/validators';
import { contactMessageRepository, ContactSchemaUnavailable } from '../lib/contact-message-repository';
import { resolvePilotStore } from '../lib/pilot-store';
import { privacyError } from '../lib/pilot-privacy-access';
import type { Env } from '../types/env';

const log = createLogger({ route: 'contact' });

type ThrottleOutcome = 'allowed' | 'limited' | 'unavailable';

function resolveContactClientIp(request: Request, env: Record<string, unknown>): string {
  const cfIp = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (cfIp) return cfIp;

  const envName = String(env.ENVIRONMENT || env.NODE_ENV || '').toLowerCase();
  if (envName !== 'production') {
    const xff = (request.headers.get('X-Forwarded-For') || '').split(',')[0]?.trim();
    if (xff && /^[a-fA-F0-9:.]{3,45}$/.test(xff)) return xff;
    const realIp = (request.headers.get('X-Real-IP') || '').trim();
    if (realIp && /^[a-fA-F0-9:.]{3,45}$/.test(realIp)) return realIp;
  }
  return 'unknown';
}

async function throttle(
  request: Request,
  env: Record<string, unknown>,
  key: string,
  max: number,
  windowSec: number,
  tenantId = 'default'
): Promise<ThrottleOutcome> {
  const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace | undefined;
  const envName = String(env.ENVIRONMENT || env.NODE_ENV || '').toLowerCase();
  if (!kv) {
    return envName === 'production' ? 'unavailable' : 'allowed';
  }
  const ip = resolveContactClientIp(request, env);
  const legacyKey = `rl:${key}:${ip}`;
  const fullKey = tenantId && tenantId !== 'default' ? `rl:${key}:${tenantId}:${ip}` : legacyKey;
  try {
    const scopedCount = parseInt((await kv.get(fullKey)) || '0', 10) || 0;
    const legacyCount = fullKey !== legacyKey ? parseInt((await kv.get(legacyKey)) || '0', 10) || 0 : 0;
    const cur = Math.max(scopedCount, legacyCount);
    if (cur >= max) {
      return 'limited';
    }
    await kv.put(fullKey, String(cur + 1), { expirationTtl: windowSec });
    return 'allowed';
  } catch {
    return 'unavailable';
  }
}

export interface ContactRequestOptions {
  hostTenantId?: string;
}

function resolveContactTenantId(env: Record<string, unknown>, options?: ContactRequestOptions): string {
  const hostTenant = typeof options?.hostTenantId === 'string' ? options.hostTenantId.trim() : '';
  if (hostTenant && hostTenant !== '*' && hostTenant.toLowerCase() !== 'hq') {
    return hostTenant;
  }
  return resolvePilotStore(env as unknown as Env);
}

export async function submitContact(
  request: Request,
  env: Record<string, unknown>,
  options?: ContactRequestOptions
) {
  try {
    const tenantId = resolveContactTenantId(env, options);

    let body: Record<string, unknown>;
    try {
      const parsedJson = await request.json();
      if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
        return errorResponse('Invalid JSON payload', 400);
      }
      body = parsedJson as Record<string, unknown>;
    } catch {
      return errorResponse('Invalid JSON payload', 400);
    }
    const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : body.phone;
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : body.email;
    const phoneLooksLikeEmail = typeof rawPhone === 'string' && rawPhone.includes('@') && !rawEmail;

    const parsed = contactSchema.safeParse({
      name: body.name,
      phone: phoneLooksLikeEmail ? '' : rawPhone,
      email: phoneLooksLikeEmail ? rawPhone : (rawEmail || undefined),
      category: body.category || undefined,
      content: body.content
    });

    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(`${first.path.join('.')}: ${first.message}`, 400);
    }

    const rateLimitStatus = await throttle(request, env, 'ct', 3, 3600, tenantId);
    if (rateLimitStatus === 'limited') {
      return errorResponse('Quá nhiều tin nhắn, vui lòng thử lại sau', 429);
    }
    if (rateLimitStatus === 'unavailable') {
      return errorResponse('Contact unavailable', 503);
    }

    const { name, phone, email, category, content } = parsed.data;
    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const messages = await contactMessageRepository(db);
    const id = await messages.insert({ tenantId, classification: 'contact',
      name: name.trim(), phone: (phone || '').trim(), email: email?.trim() || undefined, category: category || 'other',
      content: content.trim(), direction: 'customer' });

    return jsonResponse({
      success: true,
      message: 'Tin nhắn đã được gửi. Chúng tôi sẽ phản hồi trong 24h.',
      id
    }, 201);
  } catch (error) {
    const expected = privacyError(error);
    if (expected) return expected;
    if (error instanceof ContactSchemaUnavailable) return errorResponse('Contact unavailable', 503);
    log.error('Contact submit error');
    return errorResponse('Failed to submit contact message', 500);
  }
}

export const contactRouter = {
  async fetch(request: Request, env: Record<string, unknown>, options?: ContactRequestOptions) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === '/api/contact' && method === 'POST') {
      return submitContact(request, env, options);
    }
    return errorResponse('Not Found', 404);
  }
};
