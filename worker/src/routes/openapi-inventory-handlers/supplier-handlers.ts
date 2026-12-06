import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env } from '../../types/env';
import { InventoryRoutes } from '../../schemas/inventory';
import { getDatabase } from '../../lib/db';
import { matchesTenantRow } from '../../middleware/tenant';
import {
  escapeLikePattern,
  getTableColumns,
  type CanonicalD1Database,
} from '@aura/domain-inventory';
import {
  INVENTORY_MUTATION_ROLES,
  INVENTORY_READ_ROLES,
  resolveInventoryTenant,
  verifyInventoryAccess,
} from './inventory-auth';

const SUPPLIER_READ_ROLES = [...INVENTORY_READ_ROLES];
const SUPPLIER_MUTATION_ROLES = [...INVENTORY_MUTATION_ROLES];

async function verifySupplierAccess(
  c: any,
  allowedRoles: readonly string[],
): Promise<{ user: { id: string; role: string; tenantId?: string }; errorResponse: null } | { user: null; errorResponse: Response }> {
  const res = await verifyInventoryAccess(c, allowedRoles);
  if (res.errorResponse) return { user: null, errorResponse: res.errorResponse };
  return { user: res.user, errorResponse: null };
}

function resolveOpenApiSupplierTenant(c: any): string {
  return resolveInventoryTenant(c);
}

export async function checkSupplierTenant(
  db: any,
  row: Record<string, unknown>,
  tenantId: string
): Promise<boolean> {
  const normTenant = (tenantId || '').trim() || 'default';
  if (normTenant === '*') return true;
  if (
    'tenant_id' in row &&
    row.tenant_id !== undefined &&
    row.tenant_id !== null &&
    String(row.tenant_id).trim() !== ''
  ) {
    return matchesTenantRow(row, normTenant);
  }
  const supId = String(row.id || '');
  if (supId) {
    const auditRow = (await db
      .prepare(
        `SELECT user_id, actor_id, tenant_id, metadata, details FROM audit_logs
         WHERE (entity_id = ? OR resource_id = ?) AND action = 'supplier_create'
         ORDER BY created_at DESC LIMIT 1`
      )
      .bind(supId, supId)
      .first()
      .catch(() => null)) as Record<string, unknown> | null;
    if (auditRow) {
      if (auditRow.tenant_id) {
        return (String(auditRow.tenant_id).trim() || 'default') === normTenant;
      }
      const rawMeta = String(auditRow.metadata || auditRow.details || '');
      if (rawMeta) {
        try {
          const parsed = JSON.parse(rawMeta);
          if (parsed && typeof parsed.tenant_id === 'string') {
            return (parsed.tenant_id.trim() || 'default') === normTenant;
          }
        } catch {
          // Ignore JSON parse error
        }
      }
      const creatorId = String(auditRow.user_id || auditRow.actor_id || '');
      if (creatorId) {
        const userRow = (await db
          .prepare('SELECT id, tenant_id FROM users WHERE id = ?')
          .bind(creatorId)
          .first()
          .catch(() => null)) as Record<string, unknown> | null;
        if (userRow && 'tenant_id' in userRow && userRow.tenant_id !== undefined) {
          return matchesTenantRow(userRow, normTenant);
        }
      }
    }
  }
  return normTenant === 'default';
}

async function writeSupplierAuditLog(
  db: any,
  userId: string,
  action: string,
  entityId: string,
  metadata: string,
  now: string,
  tenantId = 'default'
): Promise<void> {
  const normTenant = !tenantId || !tenantId.trim() || tenantId.trim() === '*' ? 'default' : tenantId.trim();
  try {
    await db.prepare(
      `INSERT INTO audit_logs (actor_id, actor_name, user_id, action, resource_type, resource_id, entity_type, entity_id, tenant_id, details, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(userId, userId, userId, action, 'supplier', entityId, 'supplier', entityId, normTenant, metadata, metadata, now).run();
  } catch {
    try {
      await db.prepare(
        `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, tenant_id, details, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'supplier', entityId, normTenant, metadata, metadata, now).run();
    } catch {
      try {
        await db.prepare(
          `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, tenant_id, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'supplier', entityId, normTenant, metadata, now).run();
      } catch {
        try {
          await db.prepare(
            `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, tenant_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(userId, userId, action, 'supplier', entityId, metadata, normTenant, now).run();
        } catch {
          try {
            await db.prepare(
              `INSERT INTO audit_logs (id, user_id, action, entity_type, entity_id, metadata, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(`audit_${crypto.randomUUID()}`, userId, action, 'supplier', entityId, metadata, now).run();
          } catch {
            try {
              await db.prepare(
                `INSERT INTO audit_logs (actor_id, actor_name, action, resource_type, resource_id, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).bind(userId, userId, action, 'supplier', entityId, metadata, now).run().catch(() => {});
            } catch {
              // Ignore audit log error
            }
          }
        }
      }
    }
  }
}

export function registerSupplierHandlers(app: OpenAPIHono<{ Bindings: Env }>) {
  // GET /api/inventory/suppliers - List suppliers
  app.openapi(InventoryRoutes.suppliers.list as any, async (c: any) => {
    const auth = await verifySupplierAccess(c, SUPPLIER_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiSupplierTenant(c);
    const query = c.req.valid('query');

    const page = query.page || 1;
    const limit = query.limit || 20;
    const offset = (page - 1) * limit;
    const fetchLimit = tenantId === '*' ? limit : Math.max(limit * 10, 500);
    const fetchOffset = tenantId === '*' ? offset : 0;

    let whereClause = '';
    const params: (string | number)[] = [];

    if (query.search) {
      const escapedSearch = `%${escapeLikePattern(String(query.search))}%`;
      whereClause += "WHERE (name LIKE ? ESCAPE '\\' OR contact_person LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\') ";
      params.push(escapedSearch, escapedSearch, escapedSearch);
    }

    const queryIsActive = query.isActive !== undefined ? query.isActive : query.is_active;
    if (queryIsActive !== undefined) {
      whereClause += whereClause ? 'AND is_active = ? ' : 'WHERE is_active = ? ';
      params.push(queryIsActive ? 1 : 0);
    }

    const scopedWhere = `${whereClause ? whereClause : 'WHERE 1=1 '}AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`;

    let total = 0;
    let supplierResults: any[] = [];
    try {
      let sqlTenantScoped = false;
      let rawItems: any[] = [];
      if (tenantId !== '*') {
        try {
          const scopedCount = (await db.prepare(
            `SELECT COUNT(*) as total FROM suppliers ${scopedWhere}`
          ).bind(...params, tenantId).first()) as { total: number } | null;
          total = scopedCount?.total || 0;

          const scopedItems = (await db.prepare(
            `SELECT * FROM suppliers ${scopedWhere} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...params, tenantId, limit, offset).all()) as { results: any[] };
          rawItems = scopedItems.results || [];
          sqlTenantScoped = true;
        } catch {
          sqlTenantScoped = false;
        }
      }

      if (!sqlTenantScoped) {
        if (tenantId !== '*' && tenantId !== 'default') {
          rawItems = [];
          total = 0;
        } else {
          const countResult = (await db.prepare(`SELECT COUNT(*) as total FROM suppliers ${whereClause}`).bind(...params).first()) as { total: number } | null;
          total = countResult?.total || 0;

          const items = (await db.prepare(
            `SELECT * FROM suppliers ${whereClause} ORDER BY name ASC LIMIT ? OFFSET ?`
          ).bind(...params, fetchLimit, fetchOffset).all()) as { results: any[] };
          rawItems = items.results || [];
          sqlTenantScoped = false;
        }
      }

      if (tenantId === '*') {
        supplierResults = rawItems;
      } else {
        const checked: any[] = [];
        for (const row of rawItems) {
          if (await checkSupplierTenant(db, row, tenantId)) {
            checked.push(row);
          }
        }
        if (!sqlTenantScoped) {
          total = checked.length;
          supplierResults = checked.slice(offset, offset + limit);
        } else {
          if (checked.length !== rawItems.length) {
            total = Math.max(0, total - (rawItems.length - checked.length));
          }
          supplierResults = checked;
        }
      }
    } catch {
      try {
        const distinctRows = (await db.prepare(
          'SELECT supplier, tenant_id FROM inventory_items WHERE supplier IS NOT NULL AND supplier != \'\' ORDER BY supplier ASC'
        ).all()) as { results: Array<Record<string, unknown>> };
        const seen = new Set<string>();
        const derived = (distinctRows.results || [])
          .filter((r) => matchesTenantRow(r, tenantId))
          .filter((r) => {
            const sup = String(r.supplier || '');
            if (!sup || seen.has(sup)) return false;
            seen.add(sup);
            return true;
          })
          .map((r) => ({
            id: String(r.supplier),
            name: String(r.supplier),
            contact_person: null,
            phone: null,
            email: null,
            address: null,
            payment_terms: 30,
            is_active: 1,
          }))
          .filter((s) => !query.search || s.name.toLowerCase().includes(String(query.search).toLowerCase()));
        total = derived.length;
        supplierResults = derived.slice(offset, offset + limit);
      } catch {
        total = 0;
        supplierResults = [];
      }
    }

    return c.json({
      success: true,
      data: supplierResults,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  });

  // GET /api/inventory/suppliers/{id} - Get supplier by ID
  app.openapi(InventoryRoutes.suppliers.get as any, async (c: any) => {
    const auth = await verifySupplierAccess(c, SUPPLIER_READ_ROLES);
    if (auth.errorResponse) return auth.errorResponse;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiSupplierTenant(c);
    const { id } = c.req.valid('param');

    let supplier: any = null;
    try {
      supplier = await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first();
      if (supplier && !(await checkSupplierTenant(db, supplier, tenantId))) {
        supplier = null;
      }
    } catch {
      const rows = (await db.prepare('SELECT supplier, tenant_id FROM inventory_items WHERE supplier = ?').bind(id).all().catch(() => ({ results: [] }))) as { results: Array<Record<string, unknown>> };
      const matched = (rows.results || []).find((r) => matchesTenantRow(r, tenantId));
      if (matched) {
        supplier = { id, name: id, contact_person: null, phone: null, email: null, address: null, payment_terms: 30, is_active: 1 };
      }
    }

    if (!supplier) {
      return c.json({ success: false, error: 'Supplier not found' }, 404);
    }

    return c.json({ success: true, data: supplier });
  });

  // POST /api/inventory/suppliers - Create supplier
  app.openapi(InventoryRoutes.suppliers.create as any, async (c: any) => {
    const auth = await verifySupplierAccess(c, SUPPLIER_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const rawTenantId = resolveOpenApiSupplierTenant(c);
    const body = c.req.valid('json');
    const rawBody = (await c.req?.json?.().catch(() => null)) as Record<string, unknown> | null;
    const bodyTenant =
      typeof (body?.tenant_id ?? body?.tenantId ?? body?.store_id ?? body?.storeId ?? rawBody?.tenant_id ?? rawBody?.tenantId ?? rawBody?.store_id ?? rawBody?.storeId) === 'string'
        ? String(body?.tenant_id ?? body?.tenantId ?? body?.store_id ?? body?.storeId ?? rawBody?.tenant_id ?? rawBody?.tenantId ?? rawBody?.store_id ?? rawBody?.storeId).trim()
        : '';
    const resolvedBodyTenant = bodyTenant && bodyTenant !== '*' && bodyTenant.toLowerCase() !== 'hq' ? bodyTenant : '';
    const tenantId =
      rawTenantId === '*' || rawTenantId.toLowerCase() === 'hq'
        ? resolvedBodyTenant || 'default'
        : rawTenantId;
    const now = new Date().toISOString();

    const supRand = new Uint8Array(4);
    crypto.getRandomValues(supRand);
    const id = `sup_${Date.now()}_${Array.from(supRand, (b) => b.toString(16).padStart(2, '0')).join('')}`;

    const contactPersonVal = body.contactName ?? body.contactPerson ?? body.contact_person ?? null;
    const taxIdVal = typeof (body.taxId ?? body.tax_id) === 'string' ? String(body.taxId ?? body.tax_id).trim() || null : null;
    const paymentTermsVal = body.paymentTerms ?? body.payment_terms ?? 30;
    const rawIsActive = body.isActive !== undefined ? body.isActive : body.is_active;
    const isActiveVal = rawIsActive !== false && rawIsActive !== 0 ? 1 : 0;
    const emailVal = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;
    const phoneVal = body.phone || null;
    const addressVal = body.address || null;
    const notesVal = body.notes || null;

    const supCols = await getTableColumns(db as unknown as CanonicalD1Database, 'suppliers');
    if (supCols && !supCols.has('tenant_id') && tenantId !== 'default') {
      return c.json({ success: false, error: 'Database schema missing tenant isolation for suppliers' }, 500);
    }

    // Check duplicate supplier name or tax_id within tenant scope
    const trimmedName = String(body.name || '').trim();
    if (trimmedName) {
      const dupCandidates = (await db.prepare(
        supCols?.has('tenant_id')
          ? `SELECT * FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          : `SELECT * FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))`
      ).bind(...(supCols?.has('tenant_id') ? [trimmedName, tenantId] : [trimmedName])).all().catch(() => ({ results: [] }))) as { results?: Array<Record<string, unknown>> };
      for (const cand of dupCandidates.results || []) {
        if (await checkSupplierTenant(db, cand, tenantId)) {
          return c.json({ success: false, error: 'Supplier with this name already exists', code: 'DUPLICATE_SUPPLIER' }, 409);
        }
      }
    }
    if (taxIdVal && (!supCols || supCols.has('tax_id'))) {
      const taxCandidates = (await db.prepare(
        supCols?.has('tenant_id')
          ? `SELECT * FROM suppliers WHERE LOWER(TRIM(tax_id)) = LOWER(TRIM(?)) AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          : `SELECT * FROM suppliers WHERE LOWER(TRIM(tax_id)) = LOWER(TRIM(?))`
      ).bind(...(supCols?.has('tenant_id') ? [taxIdVal, tenantId] : [taxIdVal])).all().catch(() => ({ results: [] }))) as { results?: Array<Record<string, unknown>> };
      for (const cand of taxCandidates.results || []) {
        if (await checkSupplierTenant(db, cand, tenantId)) {
          return c.json({ success: false, error: 'Supplier with this tax ID already exists', code: 'DUPLICATE_SUPPLIER' }, 409);
        }
      }
    }

    if (supCols) {
      const entries: Array<[string, unknown]> = [
        ['id', id],
        ['name', trimmedName],
        ['contact_person', contactPersonVal],
        ['phone', phoneVal],
        ['email', emailVal],
        ['address', addressVal],
        ['tax_id', taxIdVal],
        ['payment_terms', paymentTermsVal],
        ['notes', notesVal],
        ['is_active', isActiveVal],
        ['tenant_id', tenantId],
        ['created_at', now],
        ['updated_at', now],
      ].filter(([col]) => supCols.has(col as string)) as Array<[string, unknown]>;
      const colNames = entries.map(([col]) => col).join(', ');
      const placeholders = entries.map(() => '?').join(', ');
      const binds = entries.map(([, val]) => val);
      await db.prepare(`INSERT INTO suppliers (${colNames}) VALUES (${placeholders})`).bind(...binds).run();
    } else {
      try {
        await db.prepare(
          `INSERT INTO suppliers (id, name, contact_person, phone, email, address, payment_terms, is_active, tenant_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          trimmedName,
          contactPersonVal,
          phoneVal,
          emailVal,
          addressVal,
          paymentTermsVal,
          isActiveVal,
          tenantId,
          now,
          now
        ).run();
      } catch (err) {
        if (tenantId !== 'default') throw err;
        await db.prepare(
          `INSERT INTO suppliers (id, name, contact_person, phone, email, address, payment_terms, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          trimmedName,
          contactPersonVal,
          phoneVal,
          emailVal,
          addressVal,
          paymentTermsVal,
          isActiveVal,
          now,
          now
        ).run();
      }
    }

    await writeSupplierAuditLog(db, user.id, 'supplier_create', id, JSON.stringify({ ...body, tenant_id: tenantId }), now, tenantId);

    const supplier = (await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first()) ?? {
      id,
      name: trimmedName,
      contact_person: contactPersonVal,
      phone: phoneVal,
      email: emailVal,
      address: addressVal,
      tax_id: taxIdVal,
      payment_terms: paymentTermsVal,
      notes: notesVal,
      is_active: isActiveVal,
      tenant_id: tenantId,
      created_at: now,
      updated_at: now,
    };
    return c.json({ success: true, data: supplier }, 201);
  });

  // PATCH /api/inventory/suppliers/{id} - Update supplier
  app.openapi(InventoryRoutes.suppliers.update as any, async (c: any) => {
    const auth = await verifySupplierAccess(c, SUPPLIER_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiSupplierTenant(c);
    const writeTenant = tenantId === '*' ? 'default' : tenantId;
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const now = new Date().toISOString();

    let existing: any = null;
    let hasVerifiedTenantOwnership = false;
    existing = await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first().catch(() => null);
    if (existing) {
      hasVerifiedTenantOwnership = await checkSupplierTenant(db, existing, tenantId);
      if (!hasVerifiedTenantOwnership) {
        existing = null;
      }
    }
    if (!existing || !hasVerifiedTenantOwnership) {
      return c.json({ success: false, error: 'Supplier not found' }, 404);
    }
    const isLegacyUnscopedRow =
      existing.tenant_id === undefined || existing.tenant_id === null || String(existing.tenant_id).trim() === '';
    let rawExistingTenant = existing?.tenant_id && String(existing.tenant_id).trim() && String(existing.tenant_id).trim() !== '*'
      ? String(existing.tenant_id).trim()
      : undefined;
    if (!rawExistingTenant && tenantId === '*') {
      const auditRow = (await db
        .prepare(
          `SELECT user_id, actor_id, tenant_id, metadata, details FROM audit_logs
           WHERE (entity_id = ? OR resource_id = ?) AND action = 'supplier_create'
           ORDER BY created_at DESC LIMIT 1`
        )
        .bind(id, id)
        .first()
        .catch(() => null)) as Record<string, unknown> | null;
      if (auditRow) {
        const auditTenant = String(auditRow.tenant_id || '').trim();
        if (auditTenant && auditTenant !== '*' && auditTenant.toLowerCase() !== 'hq') {
          rawExistingTenant = auditTenant;
        } else {
          const rawMeta = String(auditRow.metadata || auditRow.details || '');
          if (rawMeta) {
            try {
              const parsed = JSON.parse(rawMeta);
              const metaTenant = typeof parsed?.tenant_id === 'string' ? parsed.tenant_id.trim() : '';
              if (metaTenant && metaTenant !== '*' && metaTenant.toLowerCase() !== 'hq') {
                rawExistingTenant = metaTenant;
              }
            } catch {
              // Ignore JSON parse error
            }
          }
          if (!rawExistingTenant) {
            const creatorId = String(auditRow.user_id || auditRow.actor_id || '').trim();
            if (creatorId) {
              const userRow = (await db
                .prepare('SELECT tenant_id FROM users WHERE id = ?')
                .bind(creatorId)
                .first()
                .catch(() => null)) as Record<string, unknown> | null;
              const userTenant = String(userRow?.tenant_id || '').trim();
              if (userTenant && userTenant !== '*' && userTenant.toLowerCase() !== 'hq') {
                rawExistingTenant = userTenant;
              }
            }
          }
        }
      }
    }
    const effectiveWriteTenant = tenantId === '*' ? (rawExistingTenant || 'default') : writeTenant;
    const supCols = await getTableColumns(db as unknown as CanonicalD1Database, 'suppliers');

    // Duplicate check on name or tax_id change within tenant scope
    if (body.name !== undefined && String(body.name).trim().toLowerCase() !== String(existing.name || '').trim().toLowerCase()) {
      const dupCandidates = (await db.prepare(
        supCols?.has('tenant_id')
          ? `SELECT * FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          : `SELECT * FROM suppliers WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ?`
      ).bind(...(supCols?.has('tenant_id') ? [String(body.name).trim(), id, effectiveWriteTenant] : [String(body.name).trim(), id])).all().catch(() => ({ results: [] }))) as { results?: Array<Record<string, unknown>> };
      for (const cand of dupCandidates.results || []) {
        if (await checkSupplierTenant(db, cand, effectiveWriteTenant)) {
          return c.json({ success: false, error: 'Supplier with this name already exists', code: 'DUPLICATE_SUPPLIER' }, 409);
        }
      }
    }
    const patchTaxId = body.taxId !== undefined ? body.taxId : body.tax_id;
    if (patchTaxId !== undefined && String(patchTaxId || '').trim() && (!supCols || supCols.has('tax_id'))) {
      const taxCandidates = (await db.prepare(
        supCols?.has('tenant_id')
          ? `SELECT * FROM suppliers WHERE LOWER(TRIM(tax_id)) = LOWER(TRIM(?)) AND id != ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
          : `SELECT * FROM suppliers WHERE LOWER(TRIM(tax_id)) = LOWER(TRIM(?)) AND id != ?`
      ).bind(...(supCols?.has('tenant_id') ? [String(patchTaxId).trim(), id, effectiveWriteTenant] : [String(patchTaxId).trim(), id])).all().catch(() => ({ results: [] }))) as { results?: Array<Record<string, unknown>> };
      for (const cand of taxCandidates.results || []) {
        if (await checkSupplierTenant(db, cand, effectiveWriteTenant)) {
          return c.json({ success: false, error: 'Supplier with this tax ID already exists', code: 'DUPLICATE_SUPPLIER' }, 409);
        }
      }
    }

    const updates: string[] = [];
    const params: (string | number | boolean | null)[] = [];
    const canWriteCol = (col: string) => !supCols || supCols.has(col);

    const patchContact = body.contactName !== undefined ? body.contactName : (body.contactPerson !== undefined ? body.contactPerson : body.contact_person);
    const patchPaymentTerms = body.paymentTerms !== undefined ? body.paymentTerms : body.payment_terms;
    const patchIsActive = body.isActive !== undefined ? body.isActive : body.is_active;

    if (body.name !== undefined && canWriteCol('name')) { updates.push('name = ?'); params.push(String(body.name).trim()); }
    if (patchContact !== undefined && canWriteCol('contact_person')) { updates.push('contact_person = ?'); params.push(patchContact); }
    if (body.phone !== undefined && canWriteCol('phone')) { updates.push('phone = ?'); params.push(body.phone); }
    if (body.email !== undefined && canWriteCol('email')) { updates.push('email = ?'); params.push(body.email || null); }
    if (body.address !== undefined && canWriteCol('address')) { updates.push('address = ?'); params.push(body.address); }
    if (patchTaxId !== undefined && canWriteCol('tax_id')) { updates.push('tax_id = ?'); params.push(String(patchTaxId).trim() || null); }
    if (patchPaymentTerms !== undefined && canWriteCol('payment_terms')) { updates.push('payment_terms = ?'); params.push(patchPaymentTerms); }
    if (body.notes !== undefined && canWriteCol('notes')) { updates.push('notes = ?'); params.push(body.notes); }
    if (patchIsActive !== undefined && canWriteCol('is_active')) { updates.push('is_active = ?'); params.push(patchIsActive && patchIsActive !== 0 ? 1 : 0); }

    if (updates.length === 0) {
      return c.json({ success: true, data: existing });
    }

    if (canWriteCol('updated_at')) {
      updates.push('updated_at = ?');
      params.push(now);
    }
    params.push(id);

    try {
      const upd = await db.prepare(
        `UPDATE suppliers SET ${updates.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(...params, effectiveWriteTenant).run();
      if (upd?.meta && typeof upd.meta.changes === 'number' && upd.meta.changes === 0) {
        if (isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
          await db.prepare(`UPDATE suppliers SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
          await db.prepare("UPDATE suppliers SET tenant_id = ? WHERE id = ? AND (tenant_id IS NULL OR TRIM(tenant_id) = '')")
            .bind(effectiveWriteTenant, id).run().catch(() => null);
        } else {
          return c.json({ success: false, error: 'Supplier not found' }, 404);
        }
      }
    } catch {
      if (isLegacyUnscopedRow && hasVerifiedTenantOwnership) {
        await db.prepare(`UPDATE suppliers SET ${updates.join(', ')} WHERE id = ?`).bind(...params).run();
      } else {
        return c.json({ success: false, error: 'Supplier not found' }, 404);
      }
    }

    await writeSupplierAuditLog(db, user.id, 'supplier_update', id, JSON.stringify({ ...body, tenant_id: effectiveWriteTenant }), now, effectiveWriteTenant);

    const supplier = await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first();
    return c.json({ success: true, data: supplier });
  });

  // DELETE /api/inventory/suppliers/{id} - Soft-deactivate supplier
  app.openapi(InventoryRoutes.suppliers.delete as any, async (c: any) => {
    const auth = await verifySupplierAccess(c, SUPPLIER_MUTATION_ROLES);
    if (auth.errorResponse) return auth.errorResponse;
    const user = auth.user;

    const db = getDatabase(c);
    const tenantId = resolveOpenApiSupplierTenant(c);
    const { id } = c.req.valid('param');
    const now = new Date().toISOString();

    const existing = (await db.prepare('SELECT * FROM suppliers WHERE id = ?').bind(id).first().catch(() => null)) as Record<string, unknown> | null;
    if (!existing || !(await checkSupplierTenant(db, existing, tenantId))) {
      return c.json({ success: false, error: 'Supplier not found' }, 404);
    }

    const rawExistingTenant = existing.tenant_id && String(existing.tenant_id).trim() && String(existing.tenant_id).trim() !== '*'
      ? String(existing.tenant_id).trim()
      : undefined;
    const effectiveWriteTenant = tenantId === '*' ? (rawExistingTenant || 'default') : tenantId;

    // Prevent deactivating supplier with open (unreceived, non-cancelled) purchase orders
    let openPoCount = 0;
    try {
      const poRow = (await db.prepare(
        `SELECT COUNT(*) as cnt FROM purchase_orders
         WHERE supplier_id = ? AND status NOT IN ('received', 'cancelled')
           AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(id, effectiveWriteTenant).first()) as { cnt?: number } | null;
      openPoCount = Number(poRow?.cnt || 0);
    } catch {
      const poRow = (await db.prepare(
        `SELECT COUNT(*) as cnt FROM purchase_orders
         WHERE supplier_id = ? AND status NOT IN ('received', 'cancelled')`
      ).bind(id).first().catch(() => null)) as { cnt?: number } | null;
      openPoCount = Number(poRow?.cnt || 0);
    }
    if (openPoCount > 0) {
      return c.json(
        {
          success: false,
          error: 'Cannot deactivate supplier with open purchase orders',
          code: 'SUPPLIER_HAS_OPEN_POS',
        },
        409
      );
    }

    const supCols = await getTableColumns(db as unknown as CanonicalD1Database, 'suppliers');
    const isLegacyUnscopedRow =
      existing.tenant_id === undefined || existing.tenant_id === null || String(existing.tenant_id).trim() === '';
    const setSql = !supCols || supCols.has('updated_at')
      ? 'is_active = 0, updated_at = ?'
      : 'is_active = 0';
    const setBinds = !supCols || supCols.has('updated_at') ? [now] : [];

    if (!supCols || supCols.has('tenant_id')) {
      const upd = await db.prepare(
        `UPDATE suppliers SET ${setSql} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
      ).bind(...setBinds, id, effectiveWriteTenant).run();
      if (upd?.meta && typeof upd.meta.changes === 'number' && upd.meta.changes === 0) {
        if (isLegacyUnscopedRow) {
          await db.prepare(`UPDATE suppliers SET ${setSql} WHERE id = ?`).bind(...setBinds, id).run();
        } else {
          return c.json({ success: false, error: 'Supplier not found' }, 404);
        }
      }
    } else {
      await db.prepare(`UPDATE suppliers SET ${setSql} WHERE id = ?`).bind(...setBinds, id).run();
    }

    await writeSupplierAuditLog(
      db,
      user.id,
      'supplier_deactivate',
      id,
      JSON.stringify({ id, is_active: 0, tenant_id: effectiveWriteTenant }),
      now,
      effectiveWriteTenant
    );

    return c.json({ success: true, data: { id, is_active: 0 } });
  });
}
