// auth-register.ts — self-service registration with email verification

// Transitive module imports resolved via barrel exports at build-time
import { jsonResponse, errorResponse } from '../middleware/cors';
import { createLogger } from '../middleware/logger';
import { hashPassword } from '../lib/jwt';
import { registerSchema } from '../lib/validators';
import { generateId } from '../tree/auth/helpers';
import { generateVerifyToken, expiresAtFromNow, storeVerifyCode } from '../tree/auth/email-verification';

const log = createLogger({ route: 'auth-register' });

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildVerifyUrl(env: Record<string, unknown>, email: string, code: string): string {
  const feBaseUrl = String(env.FE_BASE_URL || env.APP_URL || '').trim().replace(/\/+$/, '');
  const isProd = env.ENVIRONMENT === 'production' || env.NODE_ENV === 'production';
  const resolvedBaseUrl = feBaseUrl || (isProd ? '' : 'http://localhost:3000');
  return resolvedBaseUrl
    ? `${resolvedBaseUrl}/verify-email?email=${encodeURIComponent(email)}&code=${code}`
    : `/verify-email?email=${encodeURIComponent(email)}&code=${code}`;
}

export async function registerWithVerification(
  request: Request,
  env: Record<string, unknown>,
  executionCtx?: { waitUntil?: (p: Promise<unknown>) => void },
) {
  try {
    const body = await request.json();
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return errorResponse(first.message, 400);
    }

    const { email: rawEmail, password, name, phone } = parsed.data;
    const email = rawEmail.trim().toLowerCase();

    const authKV = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
    const existingUser = (await authKV.get(`user:${email}`)) || (rawEmail !== email ? await authKV.get(`user:${rawEmail}`) : null);
    if (existingUser) {
      return errorResponse('Email đã được đăng ký', 409);
    }

    const hashedPassword = await hashPassword(password);
    let userId = generateId('USR_');
    const now = new Date().toISOString();
    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const headerCandidates = [
      request.headers.get('X-Tenant-ID'),
      request.headers.get('x-tenant-id'),
      request.headers.get('X-Store-ID'),
      request.headers.get('x-store-id'),
    ]
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .filter(Boolean);
    const urlCandidates = (() => {
      try {
        const u = new URL(request.url);
        return [
          u.searchParams.get('tenant_id'),
          u.searchParams.get('tenantId'),
          u.searchParams.get('store_id'),
          u.searchParams.get('storeId'),
        ]
          .map((v) => (typeof v === 'string' ? v.trim() : ''))
          .filter(Boolean);
      } catch {
        return [] as string[];
      }
    })();
    const allTenantCandidates = [...headerCandidates, ...urlCandidates];
    if (new Set(allTenantCandidates).size > 1) {
      return errorResponse('Forbidden: conflicting tenant overrides', 403);
    }
    const requestedTenant = allTenantCandidates[0] || '';
    if (requestedTenant === '*' || requestedTenant.toLowerCase() === 'hq') {
      return errorResponse('Forbidden: invalid store tenant', 403);
    }
    const validTenantPattern = /^[a-zA-Z0-9_-]{1,64}$/;
    const rawPilotTenant = requestedTenant && validTenantPattern.test(requestedTenant)
      ? requestedTenant
      : (typeof env.PILOT_TENANT_ID === 'string' &&
          env.PILOT_TENANT_ID.trim() &&
          env.PILOT_TENANT_ID.trim() !== '*' &&
          env.PILOT_TENANT_ID.trim().toLowerCase() !== 'hq'
          ? env.PILOT_TENANT_ID.trim()
          : 'default');

    if (email.endsWith('@loyalty.aura')) {
      return errorResponse('Email không hợp lệ', 400);
    }

    if (db?.prepare) {
      try {
        let existingCustomer: { id: string; email?: string | null; phone?: string | null; tenant_id?: string | null } | null = null;
        try {
          existingCustomer = await db.prepare(
            `SELECT id, email, phone, tenant_id FROM customers
             WHERE (lower(email) = lower(?) OR (? != '' AND phone = ?))
               AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?
             LIMIT 1`
          ).bind(email, phone || '', phone || '', rawPilotTenant).first<{ id: string; email?: string | null; phone?: string | null; tenant_id?: string | null }>();
        } catch {
          if (rawPilotTenant === 'default') {
            existingCustomer = await db.prepare(
              `SELECT id, email, phone FROM customers
               WHERE lower(email) = lower(?) OR (? != '' AND phone = ?)
               LIMIT 1`
            ).bind(email, phone || '', phone || '').first<{ id: string; email?: string | null; phone?: string | null }>().catch(() => null);
          }
        }

        if (existingCustomer?.id) {
          return jsonResponse(
            {
              success: false,
              error: 'Tài khoản hoặc số điện thoại đã tồn tại. Vui lòng xác thực OTP để liên kết tài khoản.',
              code: 'ACCOUNT_ALREADY_EXISTS',
            },
            409
          );
        }

        const normalizedCustomerPhone = String(phone || '').trim() || null;

        try {
          await db.prepare(
            'INSERT INTO customers (id, email, name, phone, loyalty_points, lifetime_points, loyalty_tier, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)'
          ).bind(userId, email, name || 'Thành viên', normalizedCustomerPhone, 'bronze', rawPilotTenant, now, now).run();
        } catch {
          if (rawPilotTenant === 'default') {
            await db.prepare(
              'INSERT INTO customers (id, email, name, phone, loyalty_points, loyalty_tier, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
            ).bind(userId, email, name || 'Thành viên', normalizedCustomerPhone, 'bronze', now).run().catch(() => {});
          }
        }
        const walletId = generateId('wal_');
        await db.prepare(
          'INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, tenant_id, created_at, updated_at) VALUES (?, ?, 0, 0, 0, ?, ?, ?)'
        ).bind(walletId, userId, rawPilotTenant, now, now).run().catch(async () => {
          if (rawPilotTenant === 'default') {
            await db.prepare(
              'INSERT INTO cashback_wallets (id, customer_id, balance, total_earned, total_spent, created_at, updated_at) VALUES (?, ?, 0, 0, 0, ?, ?)'
            ).bind(walletId, userId, now, now).run().catch(() => {});
          }
        });
      } catch {
        // Optional D1 customer provisioning on registration
      }
    }

    const user = {
      id: userId,
      email,
      name: name || '',
      phone: phone || '',
      password: hashedPassword,
      role: 'customer',
      tenant_id: rawPilotTenant,
      email_verified: false,
      created_at: now,
      updated_at: now
    };

    await authKV.put(`user:${email}`, JSON.stringify(user));

    const verifyId = generateId('EV_');
    const code = generateVerifyToken();
    const expiresAt = expiresAtFromNow();
    await storeVerifyCode(db as unknown as Parameters<typeof storeVerifyCode>[0], verifyId, email, code, expiresAt);

    const { sendEmail } = await import('../lib/email');
    const verifyUrl = buildVerifyUrl(env, email, code);

    const safeName = escapeHtml(name || 'bạn');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px">
      <h2>Xác thực email — AURA CAFE</h2>
      <p>Chào ${safeName},</p>
      <p>Mã xác thực của bạn: <strong style="font-size:24px">${code}</strong></p>
      <p>Nhập mã này trong vòng 10 phút. Hoặc nhấn:<br><a href="${verifyUrl}">Xác thực ngay</a></p>
      <hr/>
      <p style="font-size:12px;color:#888">AURA CAFE — F&B Container Caffe SaaS</p>
    </div>`;
    const text = `Mã xác thực AURA CAFE: ${code}. Hết hạn sau 10 phút. ${verifyUrl}`;

    const emailPromise = sendEmail(env as Record<string, unknown>, {
      to: email,
      subject: 'Xác thực email — AURA CAFE',
      html,
      text
    }).catch((err: unknown) => log.warn('Verification email failed', { error: String(err) }));

    if (executionCtx?.waitUntil) {
      executionCtx.waitUntil(emailPromise);
    } else {
      await emailPromise;
    }

    return jsonResponse({
      success: true,
      message: 'Đăng ký thành công. Vui lòng kiểm tra email để xác thực.',
      user: { id: user.id, email: user.email, name: user.name, phone: user.phone, tenantId: rawPilotTenant, tenant_id: rawPilotTenant }
    }, 201);
  } catch (error) {
    log.error('Register error:', { message: (error as Error).message });
    return errorResponse('Đăng ký thất bại', 500);
  }
}

export async function resendVerificationEmail(
  request: Request,
  env: Record<string, unknown>,
  executionCtx?: { waitUntil?: (p: Promise<unknown>) => void },
) {
  try {
    const body = (await request.json().catch(() => ({}))) as { email?: unknown };
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
    const email = rawEmail.toLowerCase();
    if (!email || !email.includes('@') || email.length > 254) {
      return errorResponse('Email không hợp lệ', 400);
    }

    const authKV = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace;
    const clientIp = (request.headers.get('CF-Connecting-IP') || 'unknown').trim() || 'unknown';
    const ipRlKey = `resend_verify_ip_rl:${clientIp}`;
    const existingIpRl = await authKV.get(ipRlKey).catch(() => null);
    if (existingIpRl) {
      return errorResponse('Vui lòng đợi 60 giây trước khi yêu cầu gửi lại mã xác thực', 429);
    }

    const userStr = await authKV.get(`user:${email}`);
    if (!userStr) {
      await authKV.put(ipRlKey, '1', { expirationTtl: 60 }).catch(() => {});
      return jsonResponse({
        success: true,
        message: 'Nếu tài khoản chưa xác thực, mã xác thực mới đã được gửi đến email của bạn.',
      });
    }

    const user = JSON.parse(userStr) as {
      id?: string;
      email?: string;
      name?: string;
      email_verified?: boolean | number;
    };
    if (user.email_verified === true || user.email_verified === 1) {
      await authKV.put(ipRlKey, '1', { expirationTtl: 60 }).catch(() => {});
      return jsonResponse({
        success: true,
        message: 'Nếu tài khoản chưa xác thực, mã xác thực mới đã được gửi đến email của bạn.',
      });
    }

    const rlKey = `resend_verify_rl:${email}`;
    const existingRl = await authKV.get(rlKey).catch(() => null);
    if (existingRl) {
      return errorResponse('Vui lòng đợi 60 giây trước khi yêu cầu gửi lại mã xác thực', 429);
    }
    await authKV.put(rlKey, '1', { expirationTtl: 60 }).catch(() => {});
    await authKV.put(ipRlKey, '1', { expirationTtl: 60 }).catch(() => {});

    const db = env.AURA_DB as import('@cloudflare/workers-types').D1Database;
    const verifyId = generateId('EV_');
    const code = generateVerifyToken();
    const expiresAt = expiresAtFromNow();
    await storeVerifyCode(db as unknown as Parameters<typeof storeVerifyCode>[0], verifyId, email, code, expiresAt);

    const { sendEmail } = await import('../lib/email');
    const verifyUrl = buildVerifyUrl(env, email, code);
    const safeName = escapeHtml(user.name || 'bạn');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:auto;padding:24px">
      <h2>Xác thực email — AURA CAFE</h2>
      <p>Chào ${safeName},</p>
      <p>Mã xác thực mới của bạn: <strong style="font-size:24px">${code}</strong></p>
      <p>Nhập mã này trong vòng 10 phút. Hoặc nhấn:<br><a href="${verifyUrl}">Xác thực ngay</a></p>
      <hr/>
      <p style="font-size:12px;color:#888">AURA CAFE — F&B Container Caffe SaaS</p>
    </div>`;
    const text = `Mã xác thực AURA CAFE: ${code}. Hết hạn sau 10 phút. ${verifyUrl}`;

    const emailPromise = sendEmail(env as Record<string, unknown>, {
      to: email,
      subject: 'Xác thực email — AURA CAFE',
      html,
      text,
    }).catch((err: unknown) => log.warn('Resend verification email failed', { error: String(err) }));

    if (executionCtx?.waitUntil) {
      executionCtx.waitUntil(emailPromise);
    } else {
      await emailPromise;
    }

    return jsonResponse({
      success: true,
      message: 'Nếu tài khoản chưa xác thực, mã xác thực mới đã được gửi đến email của bạn.',
    });
  } catch (error) {
    log.error('Resend verification error:', { message: (error as Error).message });
    return errorResponse('Không thể gửi lại mã xác thực', 500);
  }
}
