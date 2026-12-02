-- Multi-Tenant & Franchise Rollback Schema
PRAGMA foreign_keys = OFF;
DROP INDEX IF EXISTS idx_orders_tenant_created;
DROP INDEX IF EXISTS idx_orders_tenant_status;
DROP INDEX IF EXISTS idx_cafe_tables_tenant_num;
DROP INDEX IF EXISTS idx_inventory_items_tenant;
DROP INDEX IF EXISTS idx_reservations_tenant_date;
DROP INDEX IF EXISTS idx_franchise_tenant;
DROP INDEX IF EXISTS idx_franchise_code;
DROP INDEX IF EXISTS idx_franchise_status;
DROP INDEX IF EXISTS idx_reservations_active_slot;
DROP INDEX IF EXISTS idx_reservations_active_v1_slot;
ALTER TABLE reservations DROP COLUMN tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_inventory_items;
CREATE TABLE IF NOT EXISTS _rb_inventory_items (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  name_en TEXT,
  category TEXT NOT NULL DEFAULT 'raw_materials',
  unit TEXT NOT NULL DEFAULT 'pcs',
  current_stock REAL NOT NULL DEFAULT 0,
  min_stock REAL NOT NULL DEFAULT 0,
  max_stock REAL NOT NULL DEFAULT 1000,
  cost_per_unit REAL DEFAULT 0,
  supplier TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  reorder_point REAL DEFAULT 10,
  location TEXT DEFAULT 'main',
  expiry_date TEXT,
  supplier_id TEXT,
  unit_cost REAL DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  last_restocked_at TEXT
);
INSERT INTO _rb_inventory_items (id, sku, name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active, created_at, updated_at, reorder_point, location, expiry_date, supplier_id, unit_cost, is_active, last_restocked_at) SELECT id, sku, name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active, created_at, updated_at, reorder_point, location, expiry_date, supplier_id, unit_cost, is_active, last_restocked_at FROM inventory_items;
DROP TABLE IF EXISTS inventory_items;
ALTER TABLE _rb_inventory_items RENAME TO inventory_items;
ALTER TABLE cafe_tables DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_orders_tenant_shipper_status;
DROP INDEX IF EXISTS idx_orders_tenant_session;
ALTER TABLE orders DROP COLUMN tenant_id;
DROP TABLE IF EXISTS franchise_locations;
PRAGMA foreign_keys = ON;
