-- Rollback tenant-scoped composite PRIMARY KEYs on integration tables.
-- Note: rollback retains first row per global key if multi-tenant collisions exist.

DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_erpnext;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_local;
DROP INDEX IF EXISTS idx_ti_menu_cache_tenant_cached_at;
DROP INDEX IF EXISTS idx_erpnext_product_sync_tenant_item;

CREATE TABLE IF NOT EXISTS _rb_erpnext_product_sync (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  product_id TEXT PRIMARY KEY,
  erpnext_product_id INTEGER NOT NULL,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  erpnext_write_date TEXT,
  cached_stock INTEGER,
  cached_price REAL,
  erpnext_item_code TEXT,
  erpnext_modified TEXT
);

INSERT OR IGNORE INTO _rb_erpnext_product_sync (
  tenant_id, product_id, erpnext_product_id, last_synced_at,
  erpnext_write_date, cached_stock, cached_price, erpnext_item_code, erpnext_modified
)
SELECT
  tenant_id, product_id, erpnext_product_id, last_synced_at,
  erpnext_write_date, cached_stock, cached_price, erpnext_item_code, erpnext_modified
FROM erpnext_product_sync;

DROP TABLE IF EXISTS erpnext_product_sync;
ALTER TABLE _rb_erpnext_product_sync RENAME TO erpnext_product_sync;

CREATE TABLE IF NOT EXISTS _rb_ti_menu_cache (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT,
  price REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  cached_at TEXT DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO _rb_ti_menu_cache (
  tenant_id, id, name, sku, price, active, cached_at
)
SELECT
  tenant_id, id, name, sku, price, active, cached_at
FROM ti_menu_cache;

DROP TABLE IF EXISTS ti_menu_cache;
ALTER TABLE _rb_ti_menu_cache RENAME TO ti_menu_cache;

CREATE TABLE IF NOT EXISTS _rb_erpnext_mappings (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  local_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  erpnext_id TEXT,
  erpnext_model TEXT,
  sync_status TEXT DEFAULT 'pending',
  attempts INTEGER DEFAULT 0,
  last_synced_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  error_message TEXT,
  updated_at TEXT
);

INSERT OR IGNORE INTO _rb_erpnext_mappings (
  tenant_id, id, local_type, local_id, erpnext_id, erpnext_model,
  sync_status, attempts, last_synced_at, created_at, error_message, updated_at
)
SELECT
  tenant_id, id, local_type, local_id, erpnext_id, erpnext_model,
  sync_status, attempts, last_synced_at, created_at, error_message, updated_at
FROM erpnext_mappings;

DROP TABLE IF EXISTS erpnext_mappings;
ALTER TABLE _rb_erpnext_mappings RENAME TO erpnext_mappings;
