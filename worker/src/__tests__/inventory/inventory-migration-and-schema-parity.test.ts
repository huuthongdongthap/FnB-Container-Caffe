// @vitest-environment node
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  DB_SCHEMA_PATH,
  INVENTORY_DOWN_MIGRATION_PATH,
  INVENTORY_MIGRATION_PATH,
  WORKER_SCHEMA_PATH,
} from './sqlite-d1-test-harness';

function createPreMigrationBaselineSqlite(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE suppliers (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      name TEXT NOT NULL,
      contact_person TEXT,
      email TEXT,
      phone TEXT,
      address TEXT,
      tax_id TEXT,
      payment_terms TEXT DEFAULT 'NET30',
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE ingredients (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      sku TEXT,
      name TEXT NOT NULL,
      category TEXT,
      unit TEXT NOT NULL,
      current_stock REAL DEFAULT 0,
      min_stock REAL DEFAULT 0,
      max_stock REAL DEFAULT 1000,
      cost_per_unit REAL DEFAULT 0,
      supplier_id TEXT REFERENCES suppliers(id),
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE inventory_items (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT,
      unit TEXT NOT NULL DEFAULT 'pcs',
      current_stock REAL DEFAULT 0,
      min_stock REAL DEFAULT 0,
      max_stock REAL DEFAULT 1000,
      cost_per_unit REAL DEFAULT 0,
      unit_cost REAL DEFAULT 0,
      supplier TEXT,
      supplier_id TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE stock_movements (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
      type TEXT NOT NULL,
      quantity REAL NOT NULL,
      reference_id TEXT,
      reference_type TEXT,
      notes TEXT,
      created_by TEXT,
      created_at TEXT
    );
    CREATE TABLE purchase_orders (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      po_number TEXT NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      order_date TEXT,
      status TEXT DEFAULT 'draft',
      subtotal REAL DEFAULT 0,
      total REAL DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE recipes (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      product_id TEXT NOT NULL,
      item_id TEXT,
      name TEXT NOT NULL,
      instructions TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE recipe_items (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
      ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
      quantity REAL NOT NULL,
      unit TEXT NOT NULL DEFAULT 'g'
    );
    CREATE TABLE recipe_ingredients (
      id TEXT PRIMARY KEY,
      tenant_id TEXT DEFAULT 'default',
      recipe_id TEXT REFERENCES recipes(id) ON DELETE CASCADE,
      product_id TEXT,
      ingredient_id TEXT NOT NULL REFERENCES ingredients(id),
      item_id TEXT,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL DEFAULT 'g',
      waste_percentage REAL DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    INSERT INTO suppliers (id, tenant_id, name, is_active) VALUES
      ('sup_vinamilk_dt', 'default', 'Vinamilk Đồng Tháp', 1),
      ('sup_tra_loc_phat', 'default', 'Trà Lộc Phát', 1),
      ('sup_uji_matcha', 'default', 'Uji Matcha VN', 1);

    INSERT INTO ingredients (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, supplier_id) VALUES
      ('ing_coffee_bean', 'default', 'ING-COF-01', 'Cà phê hạt', 'coffee_beans', 'g', 5000, 1000, 0.32, NULL),
      ('ing_condensed_milk', 'default', 'ING-MIL-01', 'Sữa đặc', 'dairy', 'ml', 3000, 500, 0.06, NULL),
      ('ing_fresh_milk', 'default', 'ING-MIL-02', 'Sữa tươi', 'dairy', 'ml', 4000, 1000, 0.035, NULL),
      ('ing_sugar_syrup', 'default', 'ING-SYR-01', 'Nước đường', 'syrup', 'ml', 2000, 400, 0.02, NULL),
      ('ing_salted_cream', 'default', 'ING-CRM-01', 'Kem muối', 'dairy', 'ml', 1500, 300, 0.09, NULL),
      ('ing_black_tea', 'default', 'ING-TEA-01', 'Hồng trà', 'tea', 'ml', 4000, 800, 0.015, NULL),
      ('ing_jasmine_tea', 'default', 'ING-TEA-02', 'Trà nhài', 'tea', 'ml', 3000, 600, 0.018, NULL),
      ('ing_peach_syrup', 'default', 'ING-SYR-02', 'Syrup đào', 'syrup', 'ml', 2000, 400, 0.08, NULL),
      ('ing_matcha_powder', 'default', 'ING-MAT-01', 'Bột matcha', 'tea', 'g', 1000, 200, 1.8, NULL),
      ('ing_cocoa_powder', 'default', 'ING-COC-01', 'Bột cacao', 'other', 'g', 1000, 200, 0.45, NULL),
      ('ing_yogurt_base', 'default', 'ING-YOG-01', 'Sữa chua', 'dairy', 'ml', 1000, 200, 0.05, NULL),
      ('ing_cup_lid_straw', 'default', 'ING-CUP-01', 'Ly + nắp + ống hút', 'packaging', 'pcs', 1000, 200, 1200, NULL);

    INSERT INTO inventory_items (id, tenant_id, sku, name, category, unit, current_stock, min_stock, cost_per_unit, unit_cost, supplier_id) VALUES
      ('ing_coffee_bean', 'default', 'ING-COF-01', 'Cà phê hạt', 'raw_materials', 'g', 5000, 1000, 0.32, 0.32, NULL),
      ('ing_matcha_powder', 'default', 'ING-MAT-01', 'Bột matcha', 'raw_materials', 'g', 1000, 200, 1.8, 1.8, NULL);

    INSERT INTO recipes (id, tenant_id, product_id, item_id, name, is_active) VALUES
      ('rcp_ot001', 'default', 'ot001', 'ot001', 'Legacy orphan matcha', 1),
      ('rcp_ot002', 'default', 'ot002', 'ot002', 'Legacy orphan cocoa', 1);
    INSERT INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit) VALUES
      ('ri_ot001_1', 'default', 'rcp_ot001', 'ing_matcha_powder', 8, 'g');
  `);
  return sqlite;
}

describe('Inventory migration and schema parity', () => {
  it('applies additive migration cleanly with foreign keys enabled, normalizes VND costs, links Viva Star, and repairs BOM recipes', () => {
    const sqlite = createPreMigrationBaselineSqlite();
    try {
      const migrationSql = fs.readFileSync(INVENTORY_MIGRATION_PATH, 'utf8');
      sqlite.exec(migrationSql);

      const fkViolations = sqlite.prepare('PRAGMA foreign_key_check').all();
      expect(fkViolations).toEqual([]);

      // Viva Star seeded as active primary supplier while preserving multi-supplier entries
      const suppliers = sqlite
        .prepare("SELECT id, name, is_active FROM suppliers WHERE tenant_id = 'default' ORDER BY id")
        .all() as Array<{ id: string; name: string; is_active: number }>;
      expect(suppliers.map((s) => s.id)).toContain('sup_viva_star');
      expect(suppliers.map((s) => s.id)).toContain('sup_vinamilk_dt');

      const coffeeIng = sqlite
        .prepare("SELECT supplier_id, cost_per_unit FROM ingredients WHERE id = 'ing_coffee_bean'")
        .get() as { supplier_id: string; cost_per_unit: number };
      expect(coffeeIng.supplier_id).toBe('sup_viva_star');
      expect(coffeeIng.cost_per_unit).toBe(320);

      const coffeeInv = sqlite
        .prepare("SELECT supplier_id, supplier, cost_per_unit, unit_cost FROM inventory_items WHERE id = 'ing_coffee_bean'")
        .get() as { supplier_id: string; supplier: string; cost_per_unit: number; unit_cost: number };
      expect(coffeeInv.supplier_id).toBe('sup_viva_star');
      expect(coffeeInv.supplier).toBe('Viva Star Coffee Vietnam');
      expect(coffeeInv.cost_per_unit).toBe(320);
      expect(coffeeInv.unit_cost).toBe(320);

      // All seeded ingredient unit costs normalized to VND scale (>= 5)
      const deflated = sqlite
        .prepare('SELECT id, cost_per_unit FROM ingredients WHERE cost_per_unit > 0 AND cost_per_unit < 5')
        .all();
      expect(deflated).toEqual([]);

      // Orphan ot001/ot002 recipes removed and flagship BOMs aligned to canonical product IDs
      const orphans = sqlite
        .prepare("SELECT id FROM recipes WHERE id IN ('rcp_ot001', 'rcp_ot002') OR product_id IN ('ot001', 'ot002')")
        .all();
      expect(orphans).toEqual([]);

      const repairedRecipes = sqlite
        .prepare("SELECT product_id FROM recipes WHERE is_active = 1 ORDER BY product_id")
        .all() as Array<{ product_id: string }>;
      expect(repairedRecipes.map((r) => r.product_id)).toEqual([
        'hc003',
        'hc004',
        'hc005',
        'hc006',
        'tc003',
        'tc004',
        'tc005',
        'tc006',
        'tc007',
        'te001',
        'te002',
        'te006',
      ]);

      // Tenant-scoped unique indexes allow duplicate SKU & PO number across different tenants, reject within same tenant
      sqlite
        .prepare(
          "INSERT INTO ingredients (id, tenant_id, sku, name, unit) VALUES ('ing_a_shared', 'tenant_a', 'SKU-SHARED', 'Bean A', 'g')"
        )
        .run();
      sqlite
        .prepare(
          "INSERT INTO ingredients (id, tenant_id, sku, name, unit) VALUES ('ing_b_shared', 'tenant_b', 'SKU-SHARED', 'Bean B', 'g')"
        )
        .run();
      expect(() =>
        sqlite
          .prepare(
            "INSERT INTO ingredients (id, tenant_id, sku, name, unit) VALUES ('ing_a_dup', 'tenant_a', 'SKU-SHARED', 'Dup Bean', 'g')"
          )
          .run()
      ).toThrow(/UNIQUE constraint failed/i);

      sqlite
        .prepare(
          "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_id, status) VALUES ('po_a_1', 'tenant_a', 'PO-SHARED-1', 'sup_viva_star', 'ordered')"
        )
        .run();
      sqlite
        .prepare(
          "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_id, status) VALUES ('po_b_1', 'tenant_b', 'PO-SHARED-1', 'sup_viva_star', 'ordered')"
        )
        .run();
      expect(() =>
        sqlite
          .prepare(
            "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_id, status) VALUES ('po_a_dup', 'tenant_a', 'PO-SHARED-1', 'sup_viva_star', 'ordered')"
          )
          .run()
      ).toThrow(/UNIQUE constraint failed/i);

      // Guard table rejects 0 to abort D1 batches atomically
      expect(() =>
        sqlite.prepare('INSERT INTO inventory_mutation_guards (stock_ok) VALUES (0)').run()
      ).toThrow(/inv_stock_cas_conflict|CHECK constraint failed/i);
      expect(() =>
        sqlite.prepare('INSERT INTO inventory_mutation_guards (po_state_ok) VALUES (0)').run()
      ).toThrow(/inv_po_state_conflict|CHECK constraint failed/i);

      // Down migration cleanly reverses additive indexes and guard table
      const downSql = fs.readFileSync(INVENTORY_DOWN_MIGRATION_PATH, 'utf8');
      sqlite.exec(downSql);
      const guardTable = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_mutation_guards'")
        .get();
      expect(guardTable).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });

  it('maintains parity across fresh worker/schema.sql and db/schema.sql for guard table, ledger columns, and indexes', () => {
    const requiredIndexes = [
      'idx_stock_movements_order_dedup',
      'idx_stock_movements_receipt_key_uniq',
      'idx_ingredients_tenant_sku',
      'idx_inventory_items_tenant_sku',
      'idx_po_tenant_number',
    ];

    for (const schemaPath of [WORKER_SCHEMA_PATH, DB_SCHEMA_PATH]) {
      const sqlite = new DatabaseSync(':memory:');
      try {
        sqlite.exec(fs.readFileSync(schemaPath, 'utf8'));
        const fkViolations = sqlite.prepare('PRAGMA foreign_key_check').all();
        expect(fkViolations).toEqual([]);

        const guardTable = sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inventory_mutation_guards'")
          .get();
        expect(guardTable).toBeDefined();

        const smCols = (sqlite.prepare('PRAGMA table_info(stock_movements)').all() as Array<{ name: string }>).map(
          (r) => r.name
        );
        expect(smCols).toContain('unit_cost');
        expect(smCols).toContain('receipt_key');

        const indexes = (
          sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>
        ).map((r) => r.name);
        for (const idx of requiredIndexes) {
          expect(indexes).toContain(idx);
        }
      } finally {
        sqlite.close();
      }
    }
  });
});
