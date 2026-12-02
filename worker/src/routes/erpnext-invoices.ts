/**
 * ERPNext Invoices Routes — /api/erpnext-invoices
 * Invoice creation, VAT submission, retry.
 */

import { z } from 'zod';
import {
  createErpnextAccountingClient,
  createErpnextAccountingClientWithKv,
  OrderInput,
} from '../clients/erpnext-accounting-client';
import { createLogger } from '../middleware/logger';

const log = createLogger({ route: 'erpnext-invoices' });

const createInvoiceBodySchema = z.object({
  id: z.string().trim().min(1, 'order id required').max(128),
  items: z.array(z.record(z.string(), z.unknown())).optional(),
  total: z.number().finite().nonnegative().optional(),
  discount: z.number().finite().nonnegative().optional(),
  discount_amount: z.number().finite().nonnegative().optional(),
  customer_name: z.string().max(200).optional(),
  customer_phone: z.string().max(40).optional(),
  customer_id: z.string().max(128).optional(),
  status: z.string().max(64).optional(),
  payment_status: z.string().max(64).optional(),
});

const updateVatBodySchema = z.object({
  success: z.boolean(),
  invoice_number: z.string().trim().min(1).max(128).optional(),
});

async function resolveAccountingClientForTenant(
  env: InvoiceEnv,
  targetTenant: string,
) {
  const normalized = targetTenant && targetTenant.trim() && targetTenant.trim() !== '*'
    ? targetTenant.trim()
    : 'default';
  const isNonDefaultTenant = normalized !== 'default';
  const envForKv = isNonDefaultTenant
    ? { ...env, ERPNEXT_URL: undefined, ERPNEXT_API_KEY: undefined, ERPNEXT_API_SECRET: undefined }
    : env;
  return env.AUTH_KV && typeof createErpnextAccountingClientWithKv === 'function'
    ? (await createErpnextAccountingClientWithKv(envForKv, normalized)) ??
      (isNonDefaultTenant ? null : createErpnextAccountingClient(env))
    : (isNonDefaultTenant ? null : createErpnextAccountingClient(env));
}

export interface InvoiceEnv {
  AURA_DB?: D1Database;
  AUTH_KV?: import('@cloudflare/workers-types').KVNamespace;
  ERPNEXT_URL?: string;
  ERPNEXT_API_KEY?: string;
  ERPNEXT_API_SECRET?: string;
}

function matchesOrderTenant(row: Record<string, unknown> | null | undefined, tenantId: string): boolean {
  if (tenantId === '*') return true;
  if (!row) return false;
  if ('tenant_id' in row && row.tenant_id !== undefined) {
    const rowTenant = typeof row.tenant_id === 'string' && row.tenant_id.trim() ? row.tenant_id.trim() : 'default';
    return rowTenant === tenantId;
  }
  return tenantId === 'default';
}

async function loadOrderForInvoice(
  db: D1Database | undefined,
  orderId: string,
  tenantId: string,
): Promise<{ allowed: boolean; orderRow: Record<string, unknown> | null }> {
  if (!db) {
    return { allowed: true, orderRow: null };
  }
  const selectQueries = [
    'SELECT id, items, total, discount_amount, discount, customer_name, customer_phone, customer_id, status, payment_status, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount, customer_name, customer_phone, customer_id, status, payment_status, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount_amount, customer_name, customer_phone, customer_id, status, payment_status, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount_amount, discount, customer_name, customer_phone, customer_id, status, payment_status FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount, customer_name, customer_phone, customer_id, status, payment_status FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount_amount, customer_name, customer_phone, customer_id, status, payment_status FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, items, total, discount_amount, customer_name, customer_phone, customer_id, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT * FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, status, payment_status, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT id, tenant_id FROM orders WHERE id = ? LIMIT 1',
    'SELECT id FROM orders WHERE id = ? LIMIT 1',
  ];
  let hasFirstMethod = false;
  for (const sql of selectQueries) {
    try {
      const stmt = db.prepare(sql).bind(orderId);
      if (typeof stmt?.first !== 'function') {
        continue;
      }
      hasFirstMethod = true;
      const orderRow = await stmt.first<Record<string, unknown>>();
      if (!orderRow) return { allowed: false, orderRow: null };
      if (!('tenant_id' in orderRow)) {
        return { allowed: tenantId === 'default' || tenantId === '*', orderRow };
      }
      return {
        allowed: tenantId === '*' ? true : matchesOrderTenant(orderRow, tenantId),
        orderRow,
      };
    } catch {
      // Try next schema variant
    }
  }
  if (!hasFirstMethod) {
    return { allowed: tenantId === 'default' || tenantId === '*', orderRow: null };
  }
  return { allowed: false, orderRow: null };
}

async function verifyOrderTenantOwnership(
  db: D1Database | undefined,
  orderId: string,
  tenantId: string,
): Promise<boolean> {
  if (!db || tenantId === '*') return true;
  const { allowed } = await loadOrderForInvoice(db, orderId, tenantId);
  return allowed;
}

function mergeAuthoritativeOrder(
  body: OrderInput,
  orderRow: Record<string, unknown> | null,
): OrderInput {
  if (!orderRow) return body;
  const merged: OrderInput = { ...body, id: String(orderRow.id ?? body.id) };

  let parsedItems: unknown[] = [];
  if (typeof orderRow.items === 'string' && orderRow.items.trim()) {
    try {
      const raw = JSON.parse(orderRow.items);
      if (Array.isArray(raw)) parsedItems = raw;
    } catch {
      parsedItems = [];
    }
  } else if (Array.isArray(orderRow.items)) {
    parsedItems = orderRow.items;
  }

  const rawTotal = orderRow.total ?? orderRow.total_amount;
  const dbTotal =
    typeof rawTotal === 'number' && !Number.isNaN(rawTotal)
      ? rawTotal
      : typeof rawTotal === 'string' && rawTotal.trim() !== '' && !Number.isNaN(Number(rawTotal))
        ? Number(rawTotal)
        : undefined;

  if (parsedItems.length > 0) {
    merged.items = parsedItems.map((item) => {
      const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const qty = Number(rec.quantity ?? rec.qty ?? 1);
      const unitPrice = Number(rec.price ?? rec.price_unit ?? rec.unit_price ?? rec.rate ?? 0);
      return {
        id: String(rec.id ?? rec.item_code ?? 'ITEM'),
        product_id: String(rec.product_id ?? rec.item_code ?? rec.id ?? 'ITEM'),
        item_code: typeof rec.item_code === 'string' ? rec.item_code : undefined,
        name: String(rec.name ?? rec.item_name ?? rec.item_code ?? 'Order Item'),
        quantity: qty,
        price: unitPrice,
        price_unit: unitPrice,
      };
    });
  } else if (dbTotal !== undefined && dbTotal > 0) {
    const clientItems = Array.isArray(body.items) ? body.items : [];
    const clientSum = clientItems.reduce(
      (sum, item) => sum + Number(item?.price ?? 0) * Number(item?.quantity ?? 1),
      0
    );
    if (clientItems.length > 0 && clientSum !== dbTotal) {
      merged.items = [{ ...clientItems[0], quantity: 1, price: dbTotal, price_unit: dbTotal }];
    } else if (clientItems.length === 0) {
      merged.items = [
        {
          id: String(orderRow.id ?? body.id),
          product_id: 'ORDER-ITEM',
          item_code: 'ORDER-ITEM',
          name: 'Order Item',
          quantity: 1,
          price: dbTotal,
          price_unit: dbTotal,
        },
      ];
    }
  }

  const mergedRec = merged as unknown as Record<string, unknown>;
  if (dbTotal !== undefined) {
    merged.total = dbTotal;
    mergedRec.total_amount = dbTotal;
  }
  const dbSubtotal = orderRow.subtotal;
  if (typeof dbSubtotal === 'number' && !Number.isNaN(dbSubtotal)) {
    mergedRec.subtotal = dbSubtotal;
  } else if (dbTotal !== undefined || parsedItems.length > 0) {
    delete mergedRec.subtotal;
  }
  const dbTax = orderRow.tax ?? orderRow.tax_amount;
  if (typeof dbTax === 'number' && !Number.isNaN(dbTax)) {
    mergedRec.tax = dbTax;
  } else if (dbTotal !== undefined || parsedItems.length > 0) {
    delete mergedRec.tax;
  }
  const rawDiscountAmount = Number(orderRow.discount_amount);
  const rawDiscountCol = Number(orderRow.discount);
  const dbDiscount =
    Number.isFinite(rawDiscountAmount) && rawDiscountAmount > 0
      ? rawDiscountAmount
      : Number.isFinite(rawDiscountCol) && rawDiscountCol > 0
        ? rawDiscountCol
        : Number.isFinite(rawDiscountAmount) && orderRow.discount_amount !== null && orderRow.discount_amount !== undefined
          ? rawDiscountAmount
          : Number.isFinite(rawDiscountCol) && orderRow.discount !== null && orderRow.discount !== undefined
            ? rawDiscountCol
            : undefined;
  if (dbDiscount !== undefined) {
    mergedRec.discount_amount = dbDiscount;
    mergedRec.discount = dbDiscount;
  } else if (dbTotal !== undefined || parsedItems.length > 0) {
    delete mergedRec.discount_amount;
    delete mergedRec.discount;
  }
  if (typeof orderRow.customer_name === 'string' && orderRow.customer_name.trim()) {
    merged.customer_name = orderRow.customer_name;
  }
  if (typeof orderRow.customer_phone === 'string' && orderRow.customer_phone.trim()) {
    merged.customer_phone = orderRow.customer_phone;
  }
  if (typeof orderRow.customer_email === 'string' && orderRow.customer_email.trim()) {
    merged.customer_email = orderRow.customer_email;
  }
  if (typeof orderRow.customer_id === 'string' && orderRow.customer_id.trim()) {
    (merged as unknown as Record<string, unknown>).customer_id = orderRow.customer_id;
  }

  return merged;
}

async function verifyInvoiceTenantOwnership(
  db: D1Database | undefined,
  invoiceId: string,
  tenantId: string,
): Promise<boolean> {
  if (!invoiceId || !invoiceId.trim()) return false;
  if (!db || tenantId === '*') return true;
  const scopedTenant = tenantId.trim() || 'default';
  const queries: Array<{ sql: string; binds: unknown[] }> = [
    {
      sql: "SELECT COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') AS tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE NULLIF(TRIM(m.erpnext_id), '') = ? AND COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') AS tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE NULLIF(TRIM(m.erpnext_name), '') = ? AND COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT o.tenant_id AS tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE NULLIF(TRIM(m.erpnext_id), '') = ? AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT o.tenant_id AS tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE NULLIF(TRIM(m.erpnext_name), '') = ? AND COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT tenant_id FROM erpnext_mappings WHERE NULLIF(TRIM(erpnext_name), '') = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT tenant_id FROM erpnext_mappings WHERE NULLIF(TRIM(erpnext_id), '') = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
    {
      sql: "SELECT tenant_id FROM erpnext_mappings WHERE NULLIF(TRIM(erpnext_invoice_id), '') = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? LIMIT 1",
      binds: [invoiceId, scopedTenant],
    },
  ];

  let hasMappingTenantCol = false;
  for (let idx = 0; idx < queries.length; idx++) {
    const q = queries[idx];
    if ((idx === 2 || idx === 3) && hasMappingTenantCol) {
      continue;
    }
    try {
      const row = await db.prepare(q.sql).bind(...q.binds).first<Record<string, unknown>>();
      if (idx === 0 || idx === 1) {
        hasMappingTenantCol = true;
      }
      if (row) {
        return matchesOrderTenant(row, scopedTenant);
      }
    } catch {
      // Try next schema variant
    }
  }

  return false;
}

export async function handleErpnextInvoicesRequest(
  request: Request,
  env: InvoiceEnv,
  resolvedTenantId?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/erpnext-invoices', '');
  const method = request.method;
  const rawTenantHeader = (request.headers.get('X-Tenant-ID') || request.headers.get('x-tenant-id') || '').trim();
  const tenantId = resolvedTenantId ?? (rawTenantHeader && rawTenantHeader !== '*' ? rawTenantHeader : 'default');

  const json = (data: unknown, status = 200): Response =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });

  try {
    // POST /api/erpnext-invoices/create — create invoice from order
    if (method === 'POST' && path === '/create') {
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return json({ success: false, error: 'Invalid JSON body' }, 400);
      }
      const parsedBody = createInvoiceBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        const firstIssue = parsedBody.error.issues[0];
        const isMissingOrderId = firstIssue?.path[0] === 'id' && firstIssue.code === 'invalid_type';
        return json({ success: false, error: isMissingOrderId ? 'order id required' : firstIssue?.message || 'Invalid invoice payload' }, 400);
      }
      const body = parsedBody.data as unknown as OrderInput;

      const { allowed, orderRow } = await loadOrderForInvoice(env.AURA_DB, body.id, tenantId);
      if (!allowed) {
        return json({ success: false, error: 'Order not found' }, 404);
      }
      const bodyRec = body as unknown as Record<string, unknown>;
      const statusSource: Record<string, unknown> = orderRow ? (orderRow as Record<string, unknown>) : bodyRec;
      const hasOrderStatus = 'status' in statusSource;
      const hasPaymentStatus = 'payment_status' in statusSource;
      const rawOrderStatus = typeof statusSource.status === 'string'
        ? statusSource.status.trim().toLowerCase()
        : '';
      const rawPaymentStatus = typeof statusSource.payment_status === 'string'
        ? statusSource.payment_status.trim().toLowerCase()
        : '';
      if (
        (hasOrderStatus && ['cancelled', 'canceled', 'failed', 'rejected', 'expired', 'refunded'].includes(rawOrderStatus)) ||
        (hasPaymentStatus && ['refunded', 'failed', 'cancelled', 'canceled'].includes(rawPaymentStatus))
      ) {
        return json({ success: false, error: 'Cannot invoice a cancelled, failed, or refunded order' }, 409);
      }
      if (hasPaymentStatus && !['paid', 'completed', 'partially_refunded'].includes(rawPaymentStatus)) {
        return json({ success: false, error: 'Cannot invoice an unpaid or pending order' }, 409);
      }

      const rawOrderTenant = typeof orderRow?.tenant_id === 'string' && orderRow.tenant_id.trim()
        ? orderRow.tenant_id.trim()
        : '';
      const effectiveTenant = tenantId && tenantId !== '*'
        ? tenantId
        : (rawOrderTenant && rawOrderTenant !== '*' ? rawOrderTenant : 'default');
      const orderAccountingClient = await resolveAccountingClientForTenant(env, effectiveTenant);
      if (!orderAccountingClient) {
        return json({ success: false, error: 'ERPNext accounting not configured' }, 503);
      }

      const authoritativeOrder = mergeAuthoritativeOrder(body, orderRow);
      const result = await orderAccountingClient.processOrderToInvoice(authoritativeOrder, env, effectiveTenant);
      return json({ success: true, data: result }, 201);
    }

    const accountingClient = await resolveAccountingClientForTenant(env, tenantId);

    // GET /api/erpnext-invoices/list — list all invoice mappings
    if (method === 'GET' && path === '/list') {
      const db = env.AURA_DB;
      if (!db) return json({ success: false, error: 'Database not available' }, 503);

      let dataResults: unknown[] = [];
      try {
        let results: Array<Record<string, unknown>> | undefined;
        try {
          const res = await db.prepare(`
            SELECT m.id, m.local_id as order_id, m.erpnext_id, m.erpnext_model, m.sync_status,
                   m.attempts, m.created_at, m.last_synced_at, o.customer_name, o.total AS total_amount,
                   o.customer_email, o.customer_phone,
                   COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') AS tenant_id
            FROM erpnext_mappings m
            LEFT JOIN orders o ON o.id = m.local_id
            WHERE m.local_type = ?
              AND (? = '*' OR COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)
            ORDER BY m.created_at DESC LIMIT 100
          `).bind('order', tenantId, tenantId).all<Record<string, unknown>>();
          results = res.results;
        } catch {
          try {
            const res = await db.prepare(`
              SELECT m.id, m.local_id as order_id, m.erpnext_id, m.erpnext_model, m.sync_status,
                     m.attempts, m.created_at, m.last_synced_at, o.customer_name, o.total AS total_amount,
                     o.customer_email, o.customer_phone, o.tenant_id
              FROM erpnext_mappings m
              LEFT JOIN orders o ON o.id = m.local_id
              WHERE m.local_type = ?
                AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?)
              ORDER BY m.created_at DESC LIMIT 100
            `).bind('order', tenantId, tenantId).all<Record<string, unknown>>();
            results = res.results;
          } catch {
            const res = await db.prepare(`
              SELECT m.id, m.local_id as order_id, m.erpnext_id, m.erpnext_model, m.sync_status,
                     m.attempts, m.created_at, m.last_synced_at, o.customer_name, o.total AS total_amount,
                     o.customer_email, o.customer_phone, o.tenant_id
              FROM erpnext_mappings m
              LEFT JOIN orders o ON o.id = m.local_id
              WHERE m.local_type = ?
              ORDER BY m.created_at DESC LIMIT 100
            `).bind('order').all<Record<string, unknown>>();
            results = res.results;
          }
        }
        dataResults = (results || []).filter((r) => matchesOrderTenant(r, tenantId));
      } catch {
        try {
          const { results } = await db.prepare(`
            SELECT m.id, COALESCE(m.local_id, m.aura_order_id) as order_id,
                   COALESCE(m.erpnext_id, m.erpnext_invoice_id) as erpnext_id,
                   m.sync_status, m.created_at, m.last_synced_at
            FROM erpnext_mappings m ORDER BY m.created_at DESC LIMIT 100
          `).all();
          dataResults = tenantId === 'default' || tenantId === '*' ? (results || []) : [];
        } catch {
          dataResults = [];
        }
      }
      return json({ success: true, data: dataResults });
    }

    // POST /api/erpnext-invoices/retry — retry failed syncs
    if (method === 'POST' && path === '/retry') {
      if (!accountingClient) return json({ success: false, error: 'ERPNext accounting not configured' }, 503);
      const db = env.AURA_DB;
      if (!db) return json({ success: false, error: 'Database not available' }, 503);

      let rows: Array<{ local_id: string; tenant_id?: string | null }> = [];
      try {
        let res: { results?: Array<{ local_id: string; tenant_id?: string | null }> };
        try {
          res = await db.prepare(
            "SELECT m.local_id, COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') AS tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE m.sync_status = 'failed' AND m.attempts < 5 AND (? = '*' OR COALESCE(NULLIF(TRIM(m.tenant_id), ''), NULLIF(TRIM(o.tenant_id), ''), 'default') = ?) ORDER BY m.created_at ASC LIMIT 10"
          ).bind(tenantId, tenantId).all<{ local_id: string; tenant_id?: string | null }>();
        } catch {
          try {
            res = await db.prepare(
              "SELECT m.local_id, o.tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE m.sync_status = 'failed' AND m.attempts < 5 AND (? = '*' OR COALESCE(NULLIF(TRIM(o.tenant_id), ''), 'default') = ?) ORDER BY m.created_at ASC LIMIT 10"
            ).bind(tenantId, tenantId).all<{ local_id: string; tenant_id?: string | null }>();
          } catch {
            res = await db.prepare(
              "SELECT m.local_id, o.tenant_id FROM erpnext_mappings m LEFT JOIN orders o ON o.id = m.local_id WHERE m.sync_status = 'failed' AND m.attempts < 5 ORDER BY m.created_at ASC LIMIT 10"
            ).all<{ local_id: string; tenant_id?: string | null }>();
          }
        }
        rows = (res.results || []).filter((r) => matchesOrderTenant(r as unknown as Record<string, unknown>, tenantId));
      } catch {
        if (tenantId === 'default' || tenantId === '*') {
          const res = await db.prepare(
            "SELECT local_id FROM erpnext_mappings WHERE sync_status = 'failed' AND attempts < 5 ORDER BY created_at ASC LIMIT 10"
          ).all<{ local_id: string }>();
          rows = res.results || [];
        }
      }

      const retried: string[] = [];
      const failed: Array<{ orderId: string; error: string }> = [];

      for (const row of rows) {
        try {
          const loaded = await loadOrderForInvoice(db, row.local_id, tenantId).catch(() => ({
            allowed: false,
            orderRow: null,
          }));
          if (!loaded.allowed) {
            continue;
          }
          const retryStatus = typeof loaded.orderRow?.status === 'string' ? loaded.orderRow.status.trim().toLowerCase() : '';
          const retryPayStatus = typeof loaded.orderRow?.payment_status === 'string' ? loaded.orderRow.payment_status.trim().toLowerCase() : '';
          if (
            ['cancelled', 'canceled', 'failed', 'rejected', 'expired', 'refunded'].includes(retryStatus) ||
            ['refunded', 'failed', 'cancelled', 'canceled'].includes(retryPayStatus) ||
            (retryPayStatus && !['paid', 'completed', 'partially_refunded'].includes(retryPayStatus))
          ) {
            continue;
          }
          const rawRowTenant = (typeof row.tenant_id === 'string' && row.tenant_id.trim() && row.tenant_id.trim() !== '*')
            ? row.tenant_id.trim()
            : (typeof loaded.orderRow?.tenant_id === 'string' && (loaded.orderRow.tenant_id as string).trim() && (loaded.orderRow.tenant_id as string).trim() !== '*')
              ? (loaded.orderRow.tenant_id as string).trim()
              : 'default';
          const effectiveTenant = tenantId && tenantId !== '*' ? tenantId : rawRowTenant;
          const rowClient = await resolveAccountingClientForTenant(env, effectiveTenant);
          if (!rowClient) {
            failed.push({ orderId: row.local_id, error: 'ERPNext accounting not configured for tenant' });
            continue;
          }
          const baseOrder: OrderInput = { id: row.local_id, items: [] };
          const order = mergeAuthoritativeOrder(baseOrder, loaded.orderRow);
          await rowClient.processOrderToInvoice(order, env, effectiveTenant);
          retried.push(row.local_id);
        } catch (e: unknown) {
          log.error('erpnext_invoice_retry_failed', { orderId: row.local_id, error: e instanceof Error ? e.message : String(e) });
          failed.push({ orderId: row.local_id, error: 'Retry failed' });
        }
      }
      return json({ success: true, data: { retried: retried.length, failed } });
    }

    // GET /api/erpnext-invoices/:orderId — get invoice by order ID
    if (method === 'GET' && path.match(/^\/[^/]+$/)) {
      const orderId = path.slice(1);
      if (!(await verifyOrderTenantOwnership(env.AURA_DB, orderId, tenantId))) {
        return json({ success: false, error: 'Order not found' }, 404);
      }
      if (!accountingClient) return json({ success: false, error: 'ERPNext accounting not configured' }, 503);
      const explicitTenant = resolvedTenantId ?? (rawTenantHeader && rawTenantHeader !== '*' ? rawTenantHeader : undefined);
      const invoice = explicitTenant
        ? await accountingClient.getInvoiceByOrderId(orderId, env, explicitTenant)
        : await accountingClient.getInvoiceByOrderId(orderId, env);
      if (!invoice) return json({ success: false, error: 'No invoice found for this order' }, 404);
      return json({ success: true, data: invoice });
    }

    // POST /api/erpnext-invoices/:id/vat — submit VAT e-invoice
    if (method === 'POST' && path.endsWith('/vat')) {
      const invoiceId = path.replace('/vat', '').slice(1);
      if (!(await verifyInvoiceTenantOwnership(env.AURA_DB, invoiceId, tenantId))) {
        return json({ success: false, error: 'Invoice not found' }, 404);
      }
      if (!accountingClient) return json({ success: false, error: 'ERPNext accounting not configured' }, 503);
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return json({ success: false, error: 'Invalid JSON body' }, 400);
      }
      const parsedVat = updateVatBodySchema.safeParse(rawBody);
      if (!parsedVat.success) {
        return json({ success: false, error: parsedVat.error.issues[0]?.message || 'Invalid VAT payload' }, 400);
      }
      await accountingClient.updateInvoiceVAT(invoiceId, parsedVat.data);
      return json({ success: true, message: 'VAT status updated' });
    }

    // GET /api/erpnext-invoices/:id/pdf — proxy authenticated PDF from ERPNext
    if (method === 'GET' && path.endsWith('/pdf')) {
      let invoiceId: string;
      try {
        invoiceId = decodeURIComponent(path.slice(1, -'/pdf'.length));
      } catch {
        return json({ success: false, error: 'Invalid invoice ID' }, 400);
      }
      if (!invoiceId || invoiceId.includes('..') || /[\x00-\x1f]/.test(invoiceId)) {
        return json({ success: false, error: 'Invalid invoice ID' }, 400);
      }
      if (!(await verifyInvoiceTenantOwnership(env.AURA_DB, invoiceId, tenantId))) {
        return json({ success: false, error: 'Invoice not found' }, 404);
      }
      if (!accountingClient) return json({ success: false, error: 'ERPNext accounting not configured' }, 503);
      const MAX_PDF_BYTES = 10 * 1024 * 1024;
      let upstream: Response;
      try {
        upstream = await accountingClient.fetchInvoicePDF(invoiceId);
      } catch {
        return json({ success: false, error: 'ERPNext PDF fetch failed' }, 502);
      }
      const upstreamContentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!upstream.ok || !upstreamContentType.includes('application/pdf')) {
        return json({ success: false, error: 'ERPNext PDF fetch failed' }, 502);
      }
      const contentLengthHeader = upstream.headers.get('content-length');
      if (contentLengthHeader !== null) {
        const parsedLength = Number(contentLengthHeader);
        if (Number.isFinite(parsedLength) && parsedLength > MAX_PDF_BYTES) {
          return json({ success: false, error: 'Invoice PDF exceeds maximum allowed size' }, 413);
        }
      }
      const pdfBytes = await upstream.arrayBuffer();
      if (pdfBytes.byteLength > MAX_PDF_BYTES) {
        return json({ success: false, error: 'Invoice PDF exceeds maximum allowed size' }, 413);
      }
      const safeFileName = invoiceId.replace(/[^a-zA-Z0-9._-]/g, '_');
      return new Response(pdfBytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': `inline; filename="${safeFileName}.pdf"`,
          'Cache-Control': 'private, max-age=60',
        },
      });
    }

    if (!accountingClient) return json({ success: false, error: 'ERPNext accounting not configured' }, 503);

    return json({ success: false, error: 'Not found' }, 404);
  } catch (e: unknown) {
    log.error('erpnext_invoices_request_failed', { error: e instanceof Error ? e.message : String(e) });
    return json({ success: false, error: 'Internal integration error' }, 500);
  }
}
