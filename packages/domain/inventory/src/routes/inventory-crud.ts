import { Hono } from 'hono';
import { getTenantId, matchesTenantRow } from 'worker/src/lib/db';
import { inventoryItemSchema, inventoryItemUpdateSchema } from '../model/inventory-schemas';
import {
  getTableColumns,
  isSchemaCompatError,
  runAtomicBatch,
  type CanonicalD1Database,
  type CanonicalD1Statement,
} from '../policies/canonical-ledger';

interface D1Database {
  prepare: (sql: string) => {
    bind: (...args: any[]) => {
      all: <T = any>() => Promise<{ results: T[] }>;
      first: <T = any>() => Promise<T | null>;
      run: () => Promise<{ meta: { changes: number } }>;
    };
  };
  batch: (ops: any[]) => Promise<any[]>;
}

interface AppEnv {
  AURA_DB: D1Database;
  executionCtx?: { waitUntil: (p: Promise<any>) => void };
}

type AppContext = { Bindings: AppEnv };

const INVENTORY_READ_ROLES = new Set([
  'owner',
  'admin',
  'manager',
  'supervisor',
  'staff',
  'cashier',
  'barista',
  'kitchen',
  'chef',
  'warehouse',
]);
const INVENTORY_MUTATION_ROLES = new Set(['owner', 'manager', 'supervisor', 'admin']);

function verifyInventoryTenant(
  c: {
    get?: (k: string) => unknown;
    req: { query: (k: string) => string | undefined; header: (k: string) => string | undefined };
  },
  mode: 'read' | 'write'
): { ok: true; tenantId: string } | { ok: false } {
  const user = c.get?.('user') as { id?: string; role?: string; tenantId?: string; tenant_id?: string } | undefined;
  const resolvedTenant = getTenantId(c as unknown as Parameters<typeof getTenantId>[0]).trim() || 'default';
  const candidateOverrides = [
    c.req.query('tenant_id'),
    c.req.query('tenantId'),
    c.req.query('store_id'),
    c.req.query('storeId'),
    c.req.header('X-Tenant-ID'),
    c.req.header('x-tenant-id'),
    c.req.header('X-Store-ID'),
    c.req.header('x-store-id'),
  ]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  if (new Set(candidateOverrides).size > 1) {
    return { ok: false };
  }
  const requestedTenant = candidateOverrides[0] || '';

  if (!user) {
    if (mode === 'write') {
      return { ok: false };
    }
    if ((requestedTenant && requestedTenant !== 'default') || resolvedTenant !== 'default') {
      return { ok: false };
    }
    return { ok: true, tenantId: 'default' };
  }

  const userRole = String(user.role || '').trim().toLowerCase();
  if (mode === 'read' && !INVENTORY_READ_ROLES.has(userRole)) {
    return { ok: false };
  }
  if (mode === 'write' && !INVENTORY_MUTATION_ROLES.has(userRole)) {
    return { ok: false };
  }

  const rawUserTenant = user.tenantId ?? user.tenant_id;
  const contextTenant = typeof c.get?.('tenantId') === 'string' ? String(c.get('tenantId')).trim() : '';
  const userTenant =
    (rawUserTenant && String(rawUserTenant).trim()) ||
    (!requestedTenant && contextTenant && contextTenant !== '*' && contextTenant.toLowerCase() !== 'hq'
      ? contextTenant
      : 'default');
  const isHqAdmin =
    (userRole === 'owner' || userRole === 'admin') &&
    (userTenant === '*' || userTenant.toLowerCase() === 'hq');

  if (isHqAdmin) {
    const candidate = requestedTenant || (resolvedTenant.toLowerCase() === 'hq' ? '*' : resolvedTenant);
    return { ok: true, tenantId: !candidate || candidate.toLowerCase() === 'hq' ? '*' : candidate };
  }

  if (
    userTenant === '*' ||
    userTenant.toLowerCase() === 'hq' ||
    requestedTenant === '*' ||
    requestedTenant.toLowerCase() === 'hq' ||
    resolvedTenant === '*' ||
    resolvedTenant.toLowerCase() === 'hq' ||
    (!rawUserTenant && (contextTenant === '*' || contextTenant.toLowerCase() === 'hq'))
  ) {
    return { ok: false };
  }

  if (mode === 'write') {
    if (resolvedTenant !== userTenant || (requestedTenant && requestedTenant !== userTenant)) {
      return { ok: false };
    }
    return { ok: true, tenantId: userTenant };
  }

  if (resolvedTenant !== userTenant) {
    return { ok: false };
  }
  if (requestedTenant && requestedTenant !== userTenant) {
    return { ok: false };
  }

  return { ok: true, tenantId: userTenant };
}

function matchesInventoryTenant(row: Record<string, unknown> | null | undefined, tenantId: string): boolean {
  if (!row) return false;
  return matchesTenantRow(row, tenantId);
}

export function inventoryCRUD(app: Hono<AppContext>) {
  const handleListItems = async (c: any) => {
    const tenantCheck = verifyInventoryTenant(c as never, 'read');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory access denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const tenantId = tenantCheck.tenantId;
    const category = c.req.query('category');
    const rawLimit = parseInt(c.req.query('limit') || '100', 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
    const fetchLimit = Math.max(limit, 500);

    let query = 'SELECT * FROM inventory_items WHERE active = 1';
    const params: (string | number)[] = [];
    if (category) {
      query += ' AND category = ?';
      params.push(category);
    }
    query += ' ORDER BY name LIMIT ?';
    params.push(fetchLimit);

    let results: { results: any[] };
    try {
      if (tenantId !== '*') {
        try {
          let tenantQuery = "SELECT * FROM inventory_items WHERE active = 1 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
          const tenantParams: (string | number)[] = [tenantId];
          if (category) {
            tenantQuery += ' AND category = ?';
            tenantParams.push(category);
          }
          tenantQuery += ' ORDER BY name LIMIT ?';
          tenantParams.push(fetchLimit);
          results = await db.prepare(tenantQuery).bind(...tenantParams).all();
        } catch (err) {
          if (tenantId === 'default') {
            results = await db.prepare(query).bind(...params).all();
          } else {
            throw err;
          }
        }
      } else {
        results = await db.prepare(query).bind(...params).all();
      }
    } catch {
      let fallbackQuery = 'SELECT * FROM ingredients WHERE is_active = 1';
      const fallbackParams: (string | number)[] = [];
      if (category) {
        fallbackQuery += ' AND category = ?';
        fallbackParams.push(category);
      }
      fallbackQuery += ' ORDER BY name LIMIT ?';
      fallbackParams.push(fetchLimit);
      if (tenantId !== '*') {
        try {
          let tenantFallbackQuery = "SELECT * FROM ingredients WHERE is_active = 1 AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?";
          const tenantFallbackParams: (string | number)[] = [tenantId];
          if (category) {
            tenantFallbackQuery += ' AND category = ?';
            tenantFallbackParams.push(category);
          }
          tenantFallbackQuery += ' ORDER BY name LIMIT ?';
          tenantFallbackParams.push(fetchLimit);
          results = await db.prepare(tenantFallbackQuery).bind(...tenantFallbackParams).all();
        } catch {
          results =
            tenantId === 'default'
              ? await db.prepare(fallbackQuery).bind(...fallbackParams).all()
              : { results: [] };
        }
      } else {
        results = await db.prepare(fallbackQuery).bind(...fallbackParams).all();
      }
    }
    const items = (results.results || [])
      .filter((r: Record<string, unknown>) => matchesInventoryTenant(r, tenantId))
      .slice(0, limit);
    return c.json({ success: true, data: { items } });
  };

  app.get('/', handleListItems);
  app.get('/items', handleListItems);

  app.get('/low-stock', async (c) => {
    const tenantCheck = verifyInventoryTenant(c as never, 'read');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory access denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const tenantId = tenantCheck.tenantId;
    let rows: Record<string, unknown>[] = [];
    try {
      const res =
        tenantId !== '*'
          ? await db
              .prepare(
                "SELECT * FROM inventory_items WHERE active = 1 AND current_stock <= min_stock AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ? ORDER BY name LIMIT 500"
              )
              .bind(tenantId)
              .all<Record<string, unknown>>()
          : await db
              .prepare('SELECT * FROM inventory_items WHERE active = 1 AND current_stock <= min_stock ORDER BY name LIMIT 500')
              .bind()
              .all<Record<string, unknown>>();
      rows = res.results || [];
    } catch {
      rows = [];
    }
    const items = rows.filter((r) => matchesInventoryTenant(r, tenantId));
    return c.json({ success: true, data: { items } });
  });

  const handleGetItemById = async (c: any) => {
    const tenantCheck = verifyInventoryTenant(c as never, 'read');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory access denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const tenantId = tenantCheck.tenantId;
    const id = c.req.param('id');
    let item: Record<string, unknown> | null = await db
      .prepare('SELECT * FROM inventory_items WHERE id = ?')
      .bind(id)
      .first()
      .catch(() => null);
    if (!item) {
      item = await db
        .prepare('SELECT * FROM ingredients WHERE id = ?')
        .bind(id)
        .first()
        .catch(() => null);
    }
    if (!item || !matchesInventoryTenant(item, tenantId)) {
      return c.json({ success: false, error: 'Không tìm thấy / Item not found' }, 404);
    }
    return c.json({ success: true, data: item });
  };

  app.get('/items/:id', handleGetItemById);
  app.get('/:id', handleGetItemById);

  app.post('/', async (c) => {
    const userRole = String(
      (c as unknown as { get?: (k: string) => { role?: string } | undefined }).get?.('user')?.role || ''
    )
      .trim()
      .toLowerCase();
    if (!userRole || !INVENTORY_MUTATION_ROLES.has(userRole)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const tenantCheck = verifyInventoryTenant(c as never, 'write');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory mutation denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const rawTenantId = tenantCheck.tenantId;
    const body = await c.req.json();
    const bodyTenant =
      typeof (body?.tenant_id ?? body?.tenantId ?? body?.store_id ?? body?.storeId) === 'string'
        ? String(body.tenant_id ?? body.tenantId ?? body.store_id ?? body.storeId).trim()
        : '';
    const tenantId =
      rawTenantId === '*' || rawTenantId.toLowerCase() === 'hq'
        ? bodyTenant
        : rawTenantId;
    if (!tenantId || tenantId === '*' || tenantId.toLowerCase() === 'hq') {
      return c.json(
        { success: false, error: 'Explicit store tenant_id is required when creating an inventory item under HQ wildcard' },
        400
      );
    }
    const parsed = inventoryItemSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid inventory item payload' }, 400);
    }
    const input = parsed.data;

    let existingRows: Record<string, unknown>[] = [];
    try {
      const res = await db
        .prepare('SELECT * FROM inventory_items WHERE sku = ?')
        .bind(input.sku)
        .all<Record<string, unknown>>();
      existingRows = res.results || [];
    } catch {
      existingRows = [];
    }
    if (existingRows.length === 0) {
      const single = await db
        .prepare('SELECT * FROM inventory_items WHERE sku = ?')
        .bind(input.sku)
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (single) existingRows = [single];
    }
    if (existingRows.some((r) => matchesInventoryTenant(r, tenantId))) {
      return c.json({ success: false, error: 'SKU đã tồn tại / SKU already exists' }, 409);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const openingStock = Number(input.current_stock || 0);
    const openingMovId = crypto.randomUUID();
    const openingTxId = crypto.randomUUID();
    const canonicalDb = db as unknown as CanonicalD1Database;

    const [invCols, ingCols, smCols, itxCols] = await Promise.all([
      getTableColumns(canonicalDb, 'inventory_items'),
      getTableColumns(canonicalDb, 'ingredients'),
      getTableColumns(canonicalDb, 'stock_movements'),
      getTableColumns(canonicalDb, 'inventory_transactions'),
    ]);

    const buildDynamicInsert = (
      table: string,
      cols: Set<string>,
      entries: Array<[string, unknown]>,
      orIgnore = false
    ): CanonicalD1Statement => {
      const filtered = entries.filter(([col]) => cols.has(col));
      const colList = filtered.map(([col]) => col).join(', ');
      const placeholders = filtered.map(() => '?').join(', ');
      const binds = filtered.map(([, val]) => val);
      const verb = orIgnore ? 'INSERT OR IGNORE INTO' : 'INSERT INTO';
      return db
        .prepare(`${verb} ${table} (${colList}) VALUES (${placeholders})`)
        .bind(...binds) as unknown as CanonicalD1Statement;
    };

    if (invCols) {
      if (!invCols.has('tenant_id') && tenantId !== 'default') {
        return c.json({ success: false, error: 'Database schema missing tenant isolation for inventory_items' }, 500);
      }
      const batchStmts: CanonicalD1Statement[] = [];
      batchStmts.push(
        buildDynamicInsert('inventory_items', invCols, [
          ['id', id],
          ['sku', input.sku],
          ['name', input.name],
          ['name_en', input.name_en || null],
          ['category', input.category],
          ['unit', input.unit],
          ['current_stock', openingStock],
          ['min_stock', input.min_stock],
          ['max_stock', input.max_stock],
          ['cost_per_unit', input.cost_per_unit],
          ['supplier', input.supplier || null],
          ['active', 1],
          ['is_active', 1],
          ['tenant_id', tenantId],
          ['created_at', now],
          ['updated_at', now],
        ])
      );
      if (ingCols && (ingCols.has('tenant_id') || tenantId === 'default')) {
        batchStmts.push(
          buildDynamicInsert(
            'ingredients',
            ingCols,
            [
              ['id', id],
              ['sku', input.sku],
              ['name', input.name],
              ['category', input.category],
              ['unit', input.unit],
              ['current_stock', openingStock],
              ['min_stock', input.min_stock],
              ['max_stock', input.max_stock],
              ['cost_per_unit', input.cost_per_unit],
              ['is_active', 1],
              ['tenant_id', tenantId],
              ['created_at', now],
              ['updated_at', now],
            ],
            true
          )
        );
      }
      if (openingStock > 0) {
        if (ingCols && smCols && (smCols.has('tenant_id') || tenantId === 'default')) {
          batchStmts.push(
            buildDynamicInsert('stock_movements', smCols, [
              ['id', openingMovId],
              ['ingredient_id', id],
              ['type', 'opening_balance'],
              ['quantity', openingStock],
              ['reference_type', 'adjustment'],
              ['notes', 'Opening stock balance'],
              ['tenant_id', tenantId],
              ['unit_cost', input.cost_per_unit],
              ['created_at', now],
            ])
          );
        }
        if (itxCols && (itxCols.has('tenant_id') || tenantId === 'default')) {
          batchStmts.push(
            buildDynamicInsert('inventory_transactions', itxCols, [
              ['id', openingTxId],
              ['item_id', id],
              ['type', 'in'],
              ['quantity', openingStock],
              ['reference_type', 'adjustment'],
              ['notes', 'Opening stock balance'],
              ['tenant_id', tenantId],
              ['created_at', now],
            ])
          );
        }
      }
      await runAtomicBatch(canonicalDb, batchStmts);
    } else {
      const buildCreateStmts = (opts: {
        withTenant: boolean;
        withCanonical: boolean;
        withOpeningLedger: boolean;
        withUnitCost: boolean;
      }): CanonicalD1Statement[] => {
        const stmts: CanonicalD1Statement[] = [];
        if (opts.withTenant) {
          stmts.push(
            db
              .prepare(
                `INSERT INTO inventory_items
                 (id, sku, name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active, tenant_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
              )
              .bind(
                id,
                input.sku,
                input.name,
                input.name_en || null,
                input.category,
                input.unit,
                openingStock,
                input.min_stock,
                input.max_stock,
                input.cost_per_unit,
                input.supplier || null,
                tenantId
              ) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db
              .prepare(
                `INSERT INTO inventory_items
                 (id, sku, name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
              )
              .bind(
                id,
                input.sku,
                input.name,
                input.name_en || null,
                input.category,
                input.unit,
                openingStock,
                input.min_stock,
                input.max_stock,
                input.cost_per_unit,
                input.supplier || null
              ) as unknown as CanonicalD1Statement
          );
        }

        if (opts.withCanonical) {
          if (opts.withTenant) {
            stmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO ingredients
                   (id, sku, name, category, unit, current_stock, min_stock, max_stock, cost_per_unit, is_active, tenant_id, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
                )
                .bind(
                  id,
                  input.sku,
                  input.name,
                  input.category,
                  input.unit,
                  openingStock,
                  input.min_stock,
                  input.max_stock,
                  input.cost_per_unit,
                  tenantId,
                  now,
                  now
                ) as unknown as CanonicalD1Statement
            );
          } else {
            stmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO ingredients
                   (id, sku, name, category, unit, current_stock, min_stock, max_stock, cost_per_unit, is_active, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
                )
                .bind(
                  id,
                  input.sku,
                  input.name,
                  input.category,
                  input.unit,
                  openingStock,
                  input.min_stock,
                  input.max_stock,
                  input.cost_per_unit,
                  now,
                  now
                ) as unknown as CanonicalD1Statement
            );
          }
        }

        if (opts.withOpeningLedger && openingStock > 0) {
          if (opts.withCanonical) {
            if (opts.withTenant && opts.withUnitCost) {
              stmts.push(
                db
                  .prepare(
                    `INSERT INTO stock_movements
                     (id, ingredient_id, type, quantity, reference_type, notes, tenant_id, unit_cost, created_at)
                     VALUES (?, ?, 'opening_balance', ?, 'adjustment', 'Opening stock balance', ?, ?, ?)`
                  )
                  .bind(openingMovId, id, openingStock, tenantId, input.cost_per_unit, now) as unknown as CanonicalD1Statement
              );
            } else if (opts.withTenant) {
              stmts.push(
                db
                  .prepare(
                    `INSERT INTO stock_movements
                     (id, ingredient_id, type, quantity, reference_type, notes, tenant_id, created_at)
                     VALUES (?, ?, 'opening_balance', ?, 'adjustment', 'Opening stock balance', ?, ?)`
                  )
                  .bind(openingMovId, id, openingStock, tenantId, now) as unknown as CanonicalD1Statement
              );
            }
          }
          if (opts.withTenant) {
            stmts.push(
              db
                .prepare(
                  `INSERT INTO inventory_transactions
                   (id, item_id, type, quantity, reference_type, notes, tenant_id, created_at)
                   VALUES (?, ?, 'in', ?, 'adjustment', 'Opening stock balance', ?, ?)`
                )
                .bind(openingTxId, id, openingStock, tenantId, now) as unknown as CanonicalD1Statement
            );
          }
        }
        return stmts;
      };

      const attempts: Array<{ withTenant: boolean; withCanonical: boolean; withOpeningLedger: boolean; withUnitCost: boolean }> = [
        { withTenant: true, withCanonical: true, withOpeningLedger: true, withUnitCost: true },
        { withTenant: true, withCanonical: true, withOpeningLedger: true, withUnitCost: false },
        { withTenant: true, withCanonical: true, withOpeningLedger: false, withUnitCost: false },
        { withTenant: true, withCanonical: false, withOpeningLedger: false, withUnitCost: false },
      ];
      if (tenantId === 'default') {
        attempts.push({ withTenant: false, withCanonical: false, withOpeningLedger: false, withUnitCost: false });
      }

      let created = false;
      let lastCreateErr: unknown = null;
      for (let i = 0; i < attempts.length; i++) {
        try {
          await runAtomicBatch(canonicalDb, buildCreateStmts(attempts[i]));
          created = true;
          break;
        } catch (err) {
          lastCreateErr = err;
          if (!isSchemaCompatError(err) || i === attempts.length - 1) {
            throw err;
          }
        }
      }
      if (!created && lastCreateErr) {
        throw lastCreateErr;
      }
    }

    return c.json({ success: true, data: { id, ...input } }, 201);
  });

  app.put('/:id', async (c) => {
    const userRole = String(
      (c as unknown as { get?: (k: string) => { role?: string } | undefined }).get?.('user')?.role || ''
    )
      .trim()
      .toLowerCase();
    if (!userRole || !INVENTORY_MUTATION_ROLES.has(userRole)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const tenantCheck = verifyInventoryTenant(c as never, 'write');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory mutation denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const tenantId = tenantCheck.tenantId;
    const id = c.req.param('id');
    const body = await c.req.json();
    const parsed = inventoryItemUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid inventory item update payload' }, 400);
    }
    const input = parsed.data;

    const existing = await db
      .prepare('SELECT * FROM inventory_items WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!existing || !matchesInventoryTenant(existing, tenantId)) {
      return c.json({ success: false, error: 'Item không tồn tại / Item not found' }, 404);
    }

    if (
      input.current_stock !== undefined ||
      (body && typeof body === 'object' && ('current_stock' in body || 'currentStock' in body))
    ) {
      return c.json(
        {
          success: false,
          error:
            'Direct current_stock mutation is forbidden. Use POST /api/inventory/:id/transactions or /api/inventory/movements to adjust stock.',
          code: 'DIRECT_STOCK_MUTATION_FORBIDDEN',
        },
        400
      );
    }

    const effectiveRowTenant =
      existing.tenant_id &&
      String(existing.tenant_id).trim() &&
      String(existing.tenant_id).trim() !== '*' &&
      String(existing.tenant_id).trim().toLowerCase() !== 'hq'
        ? String(existing.tenant_id).trim()
        : tenantId === '*'
          ? 'default'
          : tenantId;

    if (input.sku !== undefined && input.sku !== existing.sku) {
      let duplicateRows: Record<string, unknown>[] = [];
      const dupStmt = db
        .prepare('SELECT * FROM inventory_items WHERE sku = ? AND id != ?')
        .bind(input.sku, id) as unknown as {
        all?: <T = Record<string, unknown>>() => Promise<{ results?: T[] }>;
        first?: <T = Record<string, unknown>>() => Promise<T | null>;
      };
      if (typeof dupStmt.all === 'function') {
        const res = await dupStmt.all<Record<string, unknown>>().catch(() => ({ results: [] }));
        duplicateRows = res.results || [];
      } else if (typeof dupStmt.first === 'function') {
        const row = await dupStmt.first<Record<string, unknown>>().catch(() => null);
        if (row) duplicateRows = [row];
      }
      const conflict = duplicateRows.find((r) => String(r.id ?? '') !== id && matchesInventoryTenant(r, effectiveRowTenant));
      if (conflict) {
        return c.json({ success: false, error: `SKU '${input.sku}' already exists` }, 409);
      }
    }

    const sets: string[] = [];
    const params: (string | number)[] = [];
    const fields: (keyof typeof input)[] = [
      'sku', 'name', 'name_en', 'category', 'unit',
      'min_stock', 'max_stock', 'cost_per_unit', 'supplier',
    ];
    for (const f of fields) {
      if (input[f] !== undefined) {
        sets.push(`${f} = ?`);
        params.push(input[f] as string | number);
      }
    }
    if (sets.length === 0) {
      return c.json({ success: false, error: 'Không có trường để cập nhật' }, 400);
    }
    const now = new Date().toISOString();
    sets.push('updated_at = ?');
    params.push(now, id);

    const ingSets: string[] = [];
    const ingParams: (string | number)[] = [];
    const ingFields: (keyof typeof input)[] = ['name', 'category', 'unit', 'min_stock', 'max_stock', 'cost_per_unit'];
    for (const f of ingFields) {
      if (input[f] !== undefined) {
        ingSets.push(`${f} = ?`);
        ingParams.push(input[f] as string | number);
      }
    }
    if (ingSets.length > 0) {
      ingSets.push('updated_at = ?');
      ingParams.push(now, id);
    }

    const buildPutStmts = (withTenant: boolean, withCanonical: boolean): CanonicalD1Statement[] => {
      const stmts: CanonicalD1Statement[] = [];
      if (withTenant) {
        stmts.push(
          db
            .prepare(
              `UPDATE inventory_items SET ${sets.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            )
            .bind(...params, effectiveRowTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(`UPDATE inventory_items SET ${sets.join(', ')} WHERE id = ?`).bind(...params) as unknown as CanonicalD1Statement
        );
      }
      if (withCanonical && ingSets.length > 0) {
        if (withTenant) {
          stmts.push(
            db
              .prepare(
                `UPDATE ingredients SET ${ingSets.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
              )
              .bind(...ingParams, effectiveRowTenant) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db.prepare(`UPDATE ingredients SET ${ingSets.join(', ')} WHERE id = ?`).bind(...ingParams) as unknown as CanonicalD1Statement
          );
        }
      }
      return stmts;
    };

    const putAttempts: Array<{ withTenant: boolean; withCanonical: boolean }> = [
      { withTenant: true, withCanonical: true },
      { withTenant: true, withCanonical: false },
    ];
    if (effectiveRowTenant === 'default') {
      putAttempts.push({ withTenant: false, withCanonical: false });
    }
    for (let i = 0; i < putAttempts.length; i++) {
      try {
        await runAtomicBatch(
          db as unknown as CanonicalD1Database,
          buildPutStmts(putAttempts[i].withTenant, putAttempts[i].withCanonical)
        );
        break;
      } catch (err) {
        if (!isSchemaCompatError(err) || i === putAttempts.length - 1) {
          throw err;
        }
      }
    }
    if (ingSets.length > 0) {
      ingSets.push('updated_at = ?');
      ingParams.push(now, id);
    }

    const buildPutStmts = (withTenant: boolean, withCanonical: boolean): CanonicalD1Statement[] => {
      const stmts: CanonicalD1Statement[] = [];
      if (withTenant) {
        stmts.push(
          db
            .prepare(
              `UPDATE inventory_items SET ${sets.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            )
            .bind(...params, effectiveRowTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db.prepare(`UPDATE inventory_items SET ${sets.join(', ')} WHERE id = ?`).bind(...params) as unknown as CanonicalD1Statement
        );
      }
      if (withCanonical && ingSets.length > 0) {
        if (withTenant) {
          stmts.push(
            db
              .prepare(
                `UPDATE ingredients SET ${ingSets.join(', ')} WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
              )
              .bind(...ingParams, effectiveRowTenant) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db.prepare(`UPDATE ingredients SET ${ingSets.join(', ')} WHERE id = ?`).bind(...ingParams) as unknown as CanonicalD1Statement
          );
        }
      }
      return stmts;
    };

    const putAttempts: Array<{ withTenant: boolean; withCanonical: boolean }> = [
      { withTenant: true, withCanonical: true },
      { withTenant: true, withCanonical: false },
    ];
    if (effectiveRowTenant === 'default') {
      putAttempts.push({ withTenant: false, withCanonical: false });
    }
    for (let i = 0; i < putAttempts.length; i++) {
      try {
        await runAtomicBatch(
          db as unknown as CanonicalD1Database,
          buildPutStmts(putAttempts[i].withTenant, putAttempts[i].withCanonical)
        );
        break;
      } catch (err) {
        if (!isSchemaCompatError(err) || i === putAttempts.length - 1) {
          throw err;
        }
      }
    }

    return c.json({ success: true, data: { id, ...input } });
  });

  app.delete('/:id', async (c) => {
    const userRole = String(
      (c as unknown as { get?: (k: string) => { role?: string } | undefined }).get?.('user')?.role || ''
    )
      .trim()
      .toLowerCase();
    if (!userRole || !INVENTORY_MUTATION_ROLES.has(userRole)) {
      return c.json({ success: false, error: 'Insufficient permissions' }, 403);
    }
    const tenantCheck = verifyInventoryTenant(c as never, 'write');
    if (!tenantCheck.ok) {
      return c.json({ success: false, error: 'Cross-tenant inventory mutation denied' }, 403);
    }
    const db = c.env.AURA_DB;
    const tenantId = tenantCheck.tenantId;
    const id = c.req.param('id');
    const existing = await db
      .prepare('SELECT * FROM inventory_items WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>()
      .catch(() => null);
    if (!existing || !matchesInventoryTenant(existing, tenantId)) {
      return c.json({ success: false, error: 'Item không tồn tại / Item not found' }, 404);
    }
    const effectiveRowTenant =
      existing.tenant_id &&
      String(existing.tenant_id).trim() &&
      String(existing.tenant_id).trim() !== '*' &&
      String(existing.tenant_id).trim().toLowerCase() !== 'hq'
        ? String(existing.tenant_id).trim()
        : tenantId === '*'
          ? 'default'
          : tenantId;

    const now = new Date().toISOString();
    const deleteAttempts: Array<{ withTenant: boolean; withCanonical: boolean; activeCol: 'active' | 'is_active' }> = [
      { withTenant: true, withCanonical: true, activeCol: 'active' },
      { withTenant: true, withCanonical: false, activeCol: 'active' },
      { withTenant: true, withCanonical: true, activeCol: 'is_active' },
      { withTenant: true, withCanonical: false, activeCol: 'is_active' },
    ];
    if (effectiveRowTenant === 'default') {
      deleteAttempts.push(
        { withTenant: false, withCanonical: false, activeCol: 'active' },
        { withTenant: false, withCanonical: false, activeCol: 'is_active' }
      );
    }

    let changes = 0;
    for (let i = 0; i < deleteAttempts.length; i++) {
      const attempt = deleteAttempts[i];
      const stmts: CanonicalD1Statement[] = [];
      if (attempt.withTenant) {
        stmts.push(
          db
            .prepare(
              `UPDATE inventory_items SET ${attempt.activeCol} = 0, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?`
            )
            .bind(now, id, effectiveRowTenant) as unknown as CanonicalD1Statement
        );
      } else {
        stmts.push(
          db
            .prepare(`UPDATE inventory_items SET ${attempt.activeCol} = 0, updated_at = ? WHERE id = ?`)
            .bind(now, id) as unknown as CanonicalD1Statement
        );
      }
      if (attempt.withCanonical) {
        if (attempt.withTenant) {
          stmts.push(
            db
              .prepare(
                "UPDATE ingredients SET is_active = 0, updated_at = ? WHERE id = ? AND COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = ?"
              )
              .bind(now, id, effectiveRowTenant) as unknown as CanonicalD1Statement
          );
        } else {
          stmts.push(
            db
              .prepare('UPDATE ingredients SET is_active = 0, updated_at = ? WHERE id = ?')
              .bind(now, id) as unknown as CanonicalD1Statement
          );
        }
      }
      try {
        const res = await runAtomicBatch(db as unknown as CanonicalD1Database, stmts);
        changes = Number(res[0]?.meta?.changes ?? 0);
        break;
      } catch (err) {
        if (!isSchemaCompatError(err) || i === deleteAttempts.length - 1) {
          throw err;
        }
      }
    }
    return c.json({ success: changes > 0, data: { id, deleted: changes > 0, active: 0 } });
  });
}
