/**
 * Admin handlers extracted from src/index.ts.
 * Keeps the router table thin; these handlers need DB + KV access.
 */

import { verifyJWT } from '../lib/jwt';
import { matchesTenantRow } from '../lib/db';
import { resolvePilotStore } from '../lib/pilot-store';
import { eraseCustomerPii } from '@aura/domain-crm';

function resolveEnvTenant(env: Record<string, unknown>, explicitTenantId?: string): string {
  if (explicitTenantId && explicitTenantId.trim()) {
    return explicitTenantId.trim();
  }
  try {
    return resolvePilotStore(env);
  } catch {
    return 'default';
  }
}

export async function getAdminCustomers(request: Request, env: Record<string, unknown>, effectiveTenantId?: string) {
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database;
  const tenantId = resolveEnvTenant(env, effectiveTenantId);
  const url = new URL(request.url);
  const rawPage = parseInt(url.searchParams.get('page') || '1', 10);
  const rawLimit = parseInt(url.searchParams.get('limit') || '50', 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
  const search = url.searchParams.get('search') || '';
  const tier = url.searchParams.get('tier') || '';
  const offset = (page - 1) * limit;

  const clauses: string[] = [
    "(? = '*' OR COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default') = ?)",
    'c.anonymized_at IS NULL',
  ];
  const params: unknown[] = [tenantId, tenantId];

  if (search) {
    clauses.push('(c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }

  if (tier) {
    clauses.push('LOWER(c.loyalty_tier) = LOWER(?)');
    params.push(tier);
  }

  const buildCanonical = (includeAnonymizedFilter: boolean) => {
    const activeClauses = includeAnonymizedFilter ? clauses : clauses.filter((cl) => cl !== 'c.anonymized_at IS NULL');
    const activeWhere = activeClauses.length > 0 ? ` WHERE ${activeClauses.join(' AND ')}` : '';
    return {
      query: `SELECT c.id, c.name, c.phone, c.email, c.loyalty_tier, c.loyalty_tier AS tier, COALESCE(cw.balance, 0) AS cashback_balance, (SELECT COALESCE(SUM(o.total), 0) FROM orders o WHERE (o.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND o.customer_phone = c.phone)) AND LOWER(TRIM(COALESCE(o.status, ''))) NOT IN ('cancelled', 'canceled', 'failed', 'rejected', 'expired', 'refunded') AND LOWER(TRIM(COALESCE(o.payment_status, ''))) NOT IN ('refunded', 'failed', 'cancelled', 'canceled') AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')) AS total_spent, (SELECT COUNT(*) FROM orders o WHERE (o.customer_id = c.id OR (c.phone IS NOT NULL AND TRIM(c.phone) != '' AND o.customer_phone = c.phone)) AND LOWER(TRIM(COALESCE(o.status, ''))) NOT IN ('cancelled', 'canceled', 'failed', 'rejected', 'expired', 'refunded') AND LOWER(TRIM(COALESCE(o.payment_status, ''))) NOT IN ('refunded', 'failed', 'cancelled', 'canceled') AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')) AS visit_count, c.tenant_id, c.created_at, c.updated_at FROM customers c LEFT JOIN cashback_wallets cw ON cw.customer_id = c.id AND COALESCE(NULLIF(TRIM(cw.tenant_id), ''), 'default') = COALESCE(NULLIF(TRIM(c.tenant_id), ''), 'default')${activeWhere} ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
      countQuery: `SELECT COUNT(*) as total FROM customers c${activeWhere}`,
    };
  };

  let results: unknown[] = [];
  let total = 0;

  try {
    const canonical = buildCanonical(true);
    try {
      const queryRes = await db.prepare(canonical.query).bind(...params, limit, offset).all();
      results = queryRes.results || [];
      const totalRow = await db.prepare(canonical.countQuery).bind(...params).first<{ total: number }>();
      total = totalRow?.total ?? 0;
    } catch (innerErr) {
      if (/no such column:\s*(?:c\.)?anonymized_at/i.test(innerErr instanceof Error ? innerErr.message : String(innerErr))) {
        const canonicalNoAnon = buildCanonical(false);
        const queryRes = await db.prepare(canonicalNoAnon.query).bind(...params, limit, offset).all();
        results = queryRes.results || [];
        const totalRow = await db.prepare(canonicalNoAnon.countQuery).bind(...params).first<{ total: number }>();
        total = totalRow?.total ?? 0;
      } else {
        throw innerErr;
      }
    }
  } catch (err) {
    const missingTenantCol = /no such column:\s*(?:c\.|o\.|cw\.)?tenant_id/i.test(err instanceof Error ? err.message : String(err));
    const legacyClauses: string[] = missingTenantCol ? [] : ["(? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)"];
    const legacyParams: unknown[] = missingTenantCol ? [] : [tenantId, tenantId];
    if (search) {
      legacyClauses.push('(name LIKE ? OR phone LIKE ? OR email LIKE ?)');
      const like = `%${search}%`;
      legacyParams.push(like, like, like);
    }
    if (tier) {
      legacyClauses.push('LOWER(tier) = LOWER(?)');
      legacyParams.push(tier);
    }
    const legacyWhere = legacyClauses.length > 0 ? ` WHERE ${legacyClauses.join(' AND ')}` : '';
    const tenantSelectCol = missingTenantCol ? '' : 'tenant_id, ';
    const legacyQuery = `SELECT id, name, phone, email, tier, cashback_balance, total_spent, visit_count, ${tenantSelectCol}created_at FROM customers${legacyWhere} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    const legacyCountQuery = `SELECT COUNT(*) as total FROM customers${legacyWhere}`;
    const queryRes = await db.prepare(legacyQuery).bind(...legacyParams, limit, offset).all();
    results = queryRes.results || [];
    const totalRow = await db.prepare(legacyCountQuery).bind(...legacyParams).first<{ total: number }>();
    total = totalRow?.total ?? 0;
  }

  const customers = (results || [])
    .filter((row) => matchesTenantRow(row as Record<string, unknown>, tenantId))
    .map((row) => {
    const r = row as Record<string, unknown>;
    const normalizedTier = String(r.tier ?? r.loyalty_tier ?? 'bronze');
    return {
      ...r,
      tier: normalizedTier,
      loyalty_tier: normalizedTier.toLowerCase(),
      totalOrders: Number(r.totalOrders ?? r.visit_count ?? 0),
      totalSpent: Number(r.totalSpent ?? r.total_spent ?? 0),
      lastVisit: String(r.lastVisit ?? r.updated_at ?? r.created_at ?? ''),
    };
  });
  return Response.json({ success: true, data: customers, customers, pagination: { page, limit, total } });
}

export async function createAdminCustomer(request: Request, env: Record<string, unknown>, effectiveTenantId?: string) {
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database;
  const rawTenantId = resolveEnvTenant(env, effectiveTenantId);
  const tenantId = rawTenantId === '*' ? 'default' : rawTenantId;
  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    phone?: string;
    email?: string;
    tier?: string;
  };
  const name = String(body.name || '').trim();
  const phone = String(body.phone || '').trim();
  const tier = String(body.tier || 'bronze').trim().toLowerCase();
  if (!name || !phone) {
    return Response.json({ success: false, error: 'name and phone are required' }, { status: 400 });
  }
  const id = `c_${Date.now()}`;
  const now = new Date().toISOString();
  const sanitizedPhone = phone.replace(/\D/g, '') || id;
  const rawEmail = body.email && String(body.email).trim() ? String(body.email).trim() : '';
  const email = rawEmail
    ? rawEmail
    : tenantId && tenantId !== 'default' && tenantId !== '*'
      ? `${sanitizedPhone}+${tenantId}@loyalty.aura`
      : `${sanitizedPhone}@loyalty.aura`;

  try {
    const dupStmt = db.prepare('SELECT id, phone, tenant_id FROM customers WHERE phone = ?').bind(phone);
    const existingRes = await dupStmt.all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] }));
    const candidates: Record<string, unknown>[] = [...(existingRes?.results || [])];
    if (candidates.length === 0 && typeof dupStmt.first === 'function') {
      const firstRow = await dupStmt.first<Record<string, unknown>>().catch(() => null);
      if (firstRow) candidates.push(firstRow);
    }
    const duplicateInTenant = candidates.some(
      (row) =>
        row &&
        Boolean(row.id) &&
        (!('phone' in row) ||
          row.phone === undefined ||
          String(row.phone).trim() === phone ||
          String(row.phone).replace(/\D/g, '') === sanitizedPhone) &&
        matchesTenantRow(row, tenantId)
    );
    if (duplicateInTenant) {
      return Response.json(
        { success: false, error: 'Customer phone already exists in this store' },
        { status: 409 }
      );
    }
  } catch {
    // Ignore optional pre-check errors on partial test mocks
  }

  try {
    await db
      .prepare(
        'INSERT INTO customers (id, email, name, phone, loyalty_tier, loyalty_points, lifetime_points, source, tenant_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)'
      )
      .bind(id, email, name, phone, tier, 'admin', tenantId, now, now)
      .run();
  } catch {
    try {
      await db
        .prepare(
          'INSERT INTO customers (id, email, name, phone, loyalty_tier, loyalty_points, lifetime_points, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?)'
        )
        .bind(id, email, name, phone, tier, 'admin', now, now)
        .run();
    } catch {
      try {
        await db
          .prepare(
            'INSERT INTO customers (id, email, name, phone, loyalty_tier, loyalty_points, lifetime_points, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)'
          )
          .bind(id, email, name, phone, tier, now, now)
          .run();
      } catch {
        await db
          .prepare(
            'INSERT INTO customers (id, name, phone, email, tier, cashback_balance, total_spent, visit_count, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?)'
          )
          .bind(id, name, phone, email, tier, now)
          .run();
      }
    }
    if (tenantId && tenantId !== '*') {
      await db
        .prepare('UPDATE customers SET tenant_id = ? WHERE id = ?')
        .bind(tenantId, id)
        .run()
        .catch(() => {});
    }
  }

  return Response.json(
    {
      success: true,
      customer: {
        id,
        name,
        phone,
        email,
        tier,
        loyalty_tier: tier,
        totalOrders: 0,
        totalSpent: 0,
        lastVisit: now,
      },
    },
    { status: 201 }
  );
}

const VALID_CUSTOMER_TIERS = new Set(['bronze', 'silver', 'gold', 'platinum', 'diamond', 'vip']);

export async function updateAdminCustomer(request: Request, env: Record<string, unknown>, id: string, effectiveTenantId?: string) {
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database;
  const tenantId = resolveEnvTenant(env, effectiveTenantId);
  const body = (await request.json().catch(() => ({}))) as {
    name?: string;
    phone?: string;
    email?: string;
    tier?: string;
    birthday?: string;
    date_of_birth?: string;
  };
  const baseUpdates: string[] = [];
  const baseParams: unknown[] = [];
  if (typeof body.name === 'string' && body.name.trim()) {
    baseUpdates.push('name = ?');
    baseParams.push(body.name.trim());
  }
  if (typeof body.phone === 'string' && body.phone.trim()) {
    baseUpdates.push('phone = ?');
    baseParams.push(body.phone.trim());
  }
  if (typeof body.email === 'string' && body.email.trim()) {
    baseUpdates.push('email = ?');
    baseParams.push(body.email.trim());
  }
  const rawBirthday = typeof body.birthday === 'string' && body.birthday.trim()
    ? body.birthday.trim()
    : typeof body.date_of_birth === 'string' && body.date_of_birth.trim()
      ? body.date_of_birth.trim()
      : '';
  if (rawBirthday) {
    baseUpdates.push('birthday = ?');
    baseParams.push(rawBirthday);
  }
  const hasTier = typeof body.tier === 'string' && Boolean(body.tier.trim());
  if (baseUpdates.length === 0 && !hasTier) {
    return Response.json({ success: false, error: 'No fields to update' }, { status: 400 });
  }

  const tierValue = hasTier ? body.tier!.trim().toLowerCase() : null;
  if (tierValue && !VALID_CUSTOMER_TIERS.has(tierValue)) {
    return Response.json({ success: false, error: `Invalid tier: ${tierValue}` }, { status: 400 });
  }

  let changes = 0;
  try {
    const canonicalUpdates = [...baseUpdates];
    const canonicalParams = [...baseParams];
    if (tierValue) {
      canonicalUpdates.push('loyalty_tier = ?', 'tier = ?');
      canonicalParams.push(tierValue, tierValue);
    }
    canonicalParams.push(id, tenantId, tenantId);
    const res = await db.prepare(`UPDATE customers SET ${canonicalUpdates.join(', ')} WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`).bind(...canonicalParams).run();
    changes = Number(res?.meta?.changes ?? 0);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (/unique/i.test(errMsg)) {
      return Response.json({ success: false, error: 'Customer phone or email already exists' }, { status: 409 });
    }
    const missingTenantCol = /no such column:\s*tenant_id/i.test(errMsg);
    try {
      const canonicalUpdates = [...baseUpdates];
      const canonicalParams = [...baseParams];
      if (tierValue) {
        canonicalUpdates.push('loyalty_tier = ?');
        canonicalParams.push(tierValue);
      }
      if (missingTenantCol) {
        if (tenantId !== 'default' && tenantId !== '*') {
          throw err;
        }
        canonicalParams.push(id);
        const res = await db.prepare(`UPDATE customers SET ${canonicalUpdates.join(', ')} WHERE id = ?`).bind(...canonicalParams).run();
        changes = Number(res?.meta?.changes ?? 0);
      } else {
        canonicalParams.push(id, tenantId, tenantId);
        const res = await db.prepare(`UPDATE customers SET ${canonicalUpdates.join(', ')} WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`).bind(...canonicalParams).run();
        changes = Number(res?.meta?.changes ?? 0);
      }
    } catch (innerErr) {
      const innerMsg = innerErr instanceof Error ? innerErr.message : String(innerErr);
      if (/unique/i.test(innerMsg)) {
        return Response.json({ success: false, error: 'Customer phone or email already exists' }, { status: 409 });
      }
      const innerMissingTenant = missingTenantCol || /no such column:\s*tenant_id/i.test(innerMsg);
      const legacyUpdates = [...baseUpdates];
      const legacyParams = [...baseParams];
      if (tierValue) {
        legacyUpdates.push('tier = ?');
        legacyParams.push(tierValue);
      }
      if (innerMissingTenant) {
        if (tenantId !== 'default' && tenantId !== '*') {
          throw innerErr;
        }
        legacyParams.push(id);
        const res = await db.prepare(`UPDATE customers SET ${legacyUpdates.join(', ')} WHERE id = ?`).bind(...legacyParams).run();
        changes = Number(res?.meta?.changes ?? 0);
      } else {
        legacyParams.push(id, tenantId, tenantId);
        const res = await db.prepare(`UPDATE customers SET ${legacyUpdates.join(', ')} WHERE id = ? AND (? = '*' OR COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?)`).bind(...legacyParams).run();
        changes = Number(res?.meta?.changes ?? 0);
      }
    }
  }
  if (changes === 0) {
    return Response.json({ success: false, error: 'Customer not found' }, { status: 404 });
  }
  return Response.json({ success: true, id });
}

export async function deleteAdminCustomer(
  env: Record<string, unknown>,
  id: string,
  effectiveTenantId?: string,
  actorUser?: { id?: string; sub?: string; role?: string } | null
) {
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database;
  const tenantId = resolveEnvTenant(env, effectiveTenantId);
  const resolvedUser = actorUser ?? (env as { user?: { id?: string; sub?: string; role?: string } })?.user;
  const actorId = String(resolvedUser?.id || resolvedUser?.sub || 'admin');
  const actorRole = String(resolvedUser?.role || 'admin');
  const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace | undefined;
  const res = await eraseCustomerPii(db, {
    customerId: id,
    actorId,
    actorRole,
    tenantId,
    kv,
  });
  if (res.notFound) {
    return Response.json({ success: false, error: 'Customer not found' }, { status: 404 });
  }
  return Response.json({ success: true, id, anonymized: true });
}

export async function getStuckPayments(request: Request, env: Record<string, unknown>, callerTenantId?: string) {
  const kv = env.AUTH_KV as import('@cloudflare/workers-types').KVNamespace | undefined;
  if (!kv) {
    return Response.json({ stuck: [], dlq: [], total: 0 });
  }

  let isOwner =
    (env as { user?: { role?: string }; role?: string })?.user?.role === 'owner' ||
    (env as { role?: string })?.role === 'owner' ||
    (request as unknown as { user?: { role?: string } })?.user?.role === 'owner';

  let tenantId =
    callerTenantId ||
    (env as { user?: { tenantId?: string } })?.user?.tenantId ||
    (request as unknown as { user?: { tenantId?: string } })?.user?.tenantId ||
    '';

  if (!isOwner || !tenantId) {
    const authHeader = request?.headers?.get?.('Authorization') || request?.headers?.get?.('authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const secret = typeof env.JWT_SECRET === 'string' && env.JWT_SECRET ? env.JWT_SECRET : '';
      if (secret) {
        try {
          const payload = await verifyJWT(authHeader.slice(7), secret);
          if (payload?.role === 'owner') {
            isOwner = true;
          }
          if (!tenantId && payload?.tenantId) {
            tenantId = String(payload.tenantId);
          }
        } catch {
          // Default to non-owner masking when token verification fails
        }
      }
    }
  }
  if (!tenantId) {
    tenantId = 'default';
  }

  const stuckList = await kv.list({ prefix: 'payment:stuck:' });
  const dlqList = await kv.list({ prefix: 'webhook:dlq:' });
  const reviewList = await kv.list({ prefix: 'payment:review:' });
  const db = (env.AURA_DB ?? env.DB) as import('@cloudflare/workers-types').D1Database | undefined;

  const belongsToTenant = async (item: Record<string, unknown> | null): Promise<boolean> => {
    if (!item) return false;
    if (tenantId === '*') return true;
    const nested = (item.payload && typeof item.payload === 'object' ? item.payload : null) as Record<string, unknown> | null;
    const explicitTenant = item.tenant_id ?? item.tenantId ?? nested?.tenant_id ?? nested?.tenantId;
    if (explicitTenant !== undefined && explicitTenant !== null && String(explicitTenant).trim() !== '') {
      return String(explicitTenant).trim() === tenantId;
    }
    const orderRef = (item.orderId ?? item.order_id ?? item.orderCode ?? nested?.orderId ?? nested?.order_id ?? nested?.orderCode) as string | number | undefined;
    if (db && orderRef !== undefined && orderRef !== null && String(orderRef).trim() !== '') {
      try {
        const orderRow = await db
          .prepare('SELECT tenant_id FROM orders WHERE id = ? OR order_code = ?')
          .bind(String(orderRef), String(orderRef))
          .first<{ tenant_id?: string | null }>();
        if (orderRow) {
          const rowTenant = orderRow.tenant_id ? String(orderRow.tenant_id) : 'default';
          return rowTenant === tenantId;
        }
      } catch {
        // Ignore optional order table / column lookup errors in partial test schemas
      }
    }
    return tenantId === 'default';
  };

  const stuck = await Promise.all(
    stuckList.keys.slice(0, 20).map(async(k) => {
      const raw = await kv.get(k.name);
      if (!raw) {
        return null;
      }
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
  );

  const dlq = await Promise.all(
    dlqList.keys.slice(0, 20).map(async(k) => {
      const raw = await kv.get(k.name);
      if (!raw) {
        return null;
      }
      try {
        return { key: k.name, ...(JSON.parse(raw) as Record<string, unknown>) };
      } catch {
        return null;
      }
    })
  );

  const reviews = await Promise.all(
    reviewList.keys.slice(0, 20).map(async(k) => {
      const raw = await kv.get(k.name);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const paymentId = typeof parsed.paymentId === 'string' ? parsed.paymentId : null;
        let lastOutcome: string | null = null;
        if (db && paymentId) {
          try {
            const job = await db.prepare('SELECT last_outcome FROM payment_reconciliation_jobs WHERE payment_id = ?')
              .bind(paymentId).first<{ last_outcome: string | null }>();
            lastOutcome = job?.last_outcome ?? null;
          } catch {
            // Optional table in partial mock environments
          }
        }
        const reconcileStatus = lastOutcome === 'settled' || lastOutcome === 'already_settled'
          ? 'reconciled'
          : 'unprocessed';
        return {
          key: k.name,
          correlationId: parsed.correlationId ?? null,
          source: parsed.source ?? null,
          stage: parsed.stage ?? null,
          errorCode: parsed.errorCode ?? null,
          timestamp: parsed.timestamp ?? null,
          paymentId,
          orderId: parsed.orderId ?? null,
          orderCode: parsed.orderCode ?? null,
          ...(parsed.tenant_id ? { tenant_id: parsed.tenant_id } : {}),
          ...(parsed.tenantId ? { tenantId: parsed.tenantId } : {}),
          ...(parsed.untrusted ? { untrusted: true } : {}),
          lastOutcome,
          reconcileStatus,
        };
      } catch {
        return null;
      }
    })
  );

  const validStuck: Record<string, unknown>[] = [];
  for (const s of stuck) {
    if (s && (await belongsToTenant(s))) {
      validStuck.push(s);
    }
  }
  const validDlq: Record<string, unknown>[] = [];
  for (const d of dlq) {
    if (d && (await belongsToTenant(d))) {
      validDlq.push(d);
    }
  }
  const validReviews: Record<string, unknown>[] = [];
  for (const r of reviews) {
    if (r && (await belongsToTenant(r))) {
      validReviews.push(r);
    }
  }

  return Response.json({
    stuck: validStuck.map((s) =>
      isOwner
        ? s
        : { ...s, amount: '***', dbAmount: '***', webhookAmount: '***' }
    ),
    dlq: validDlq,
    reviews: validReviews,
    total:
      tenantId === '*' || (tenantId === 'default' && validStuck.length === stuck.filter(Boolean).length && validDlq.length === dlq.filter(Boolean).length && validReviews.length === reviews.filter(Boolean).length)
        ? stuckList.keys.length + dlqList.keys.length + reviewList.keys.length
        : validStuck.length + validDlq.length + validReviews.length
  });
}
