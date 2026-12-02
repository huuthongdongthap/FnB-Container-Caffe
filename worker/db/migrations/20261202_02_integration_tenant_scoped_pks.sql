-- Convert global PRIMARY KEYs on integration tables to tenant-scoped composite PRIMARY KEYs.
-- Tables: erpnext_product_sync, ti_menu_cache, erpnext_mappings.

-- 1. erpnext_product_sync -> PRIMARY KEY (tenant_id, product_id)
CREATE TABLE IF NOT EXISTS _rb_erpnext_product_sync (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  product_id TEXT NOT NULL,
  erpnext_product_id INTEGER NOT NULL,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  erpnext_write_date TEXT,
  cached_stock INTEGER,
  cached_price REAL,
  erpnext_item_code TEXT,
  erpnext_modified TEXT,
  PRIMARY KEY (tenant_id, product_id)
);

INSERT OR IGNORE INTO _rb_erpnext_product_sync (
  tenant_id, product_id, erpnext_product_id, last_synced_at,
  erpnext_write_date, cached_stock, cached_price, erpnext_item_code, erpnext_modified
)
SELECT
  COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'),
  product_id,
  erpnext_product_id,
  last_synced_at,
  erpnext_write_date,
  cached_stock,
  cached_price,
  erpnext_item_code,
  erpnext_modified
FROM erpnext_product_sync;

DROP TABLE IF EXISTS erpnext_product_sync;
ALTER TABLE _rb_erpnext_product_sync RENAME TO erpnext_product_sync;
CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_id ON erpnext_product_sync(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_item ON erpnext_product_sync(tenant_id, erpnext_item_code);

-- 2. ti_menu_cache -> PRIMARY KEY (tenant_id, id)
CREATE TABLE IF NOT EXISTS _rb_ti_menu_cache (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT,
  price REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  cached_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, id)
);

INSERT OR IGNORE INTO _rb_ti_menu_cache (
  tenant_id, id, name, sku, price, active, cached_at
)
SELECT
  COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'),
  id,
  name,
  sku,
  price,
  active,
  cached_at
FROM ti_menu_cache;

DROP TABLE IF EXISTS ti_menu_cache;
ALTER TABLE _rb_ti_menu_cache RENAME TO ti_menu_cache;
CREATE INDEX IF NOT EXISTS idx_ti_menu_sku ON ti_menu_cache(sku);
CREATE INDEX IF NOT EXISTS idx_ti_menu_active ON ti_menu_cache(active);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_id ON ti_menu_cache(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_cached_at ON ti_menu_cache(tenant_id, cached_at);

-- 3. erpnext_mappings -> PRIMARY KEY (tenant_id, id)
CREATE TABLE IF NOT EXISTS _rb_erpnext_mappings (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT NOT NULL,
  local_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  erpnext_id TEXT,
  erpnext_model TEXT,
  sync_status TEXT DEFAULT 'pending',
  attempts INTEGER DEFAULT 0,
  last_synced_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  error_message TEXT,
  updated_at TEXT,
  aura_order_id TEXT,
  erpnext_invoice_id TEXT,
  PRIMARY KEY (tenant_id, id)
);

INSERT OR IGNORE INTO _rb_erpnext_mappings (
  tenant_id, id, local_type, local_id, erpnext_id, erpnext_model,
  sync_status, attempts, last_synced_at, created_at, error_message, updated_at,
  aura_order_id, erpnext_invoice_id
)
SELECT
  COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'),
  COALESCE(NULLIF(TRIM(id), ''), 'map_' || rowid),
  local_type,
  local_id,
  erpnext_id,
  erpnext_model,
  sync_status,
  attempts,
  last_synced_at,
  created_at,
  error_message,
  updated_at,
  aura_order_id,
  erpnext_invoice_id
FROM erpnext_mappings;

DROP TABLE IF EXISTS erpnext_mappings;
ALTER TABLE _rb_erpnext_mappings RENAME TO erpnext_mappings;
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_local ON erpnext_mappings(local_type, local_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_order ON erpnext_mappings(tenant_id, aura_order_id, sync_status);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_id ON erpnext_mappings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_local ON erpnext_mappings(tenant_id, local_type, local_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_erpnext ON erpnext_mappings(tenant_id, erpnext_id);
