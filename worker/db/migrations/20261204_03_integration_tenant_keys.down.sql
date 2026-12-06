-- Rollback integration tenant-scoped composite keys back to legacy single-column keys.
-- Fails closed before any writes on non-integer IDs or cross-tenant key collisions.
CREATE TABLE IF NOT EXISTS _skip_integration_down_guard (
  ok INTEGER NOT NULL CONSTRAINT integration_key_rollback_precondition CHECK (ok = 1)
);
INSERT INTO _skip_integration_down_guard
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN (
    '_rb_erpnext_product_sync_down','_rb_ti_menu_cache_down','_rb_erpnext_mappings_down','_rb_erpnext_sync_logs_down',
    '_skip_integration_down_product_sync','_skip_integration_down_menu','_skip_integration_down_mappings',
    '_skip_integration_down_logs','_skip_integration_down_sequences'
  )) AND
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='_skip_integration_legacy_mappings') AND
  NOT EXISTS (SELECT 1 FROM _skip_integration_legacy_mappings) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_mappings%' AND name NOT IN ('erpnext_mappings','erpnext_sync_logs','_skip_integration_legacy_mappings')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_sync_logs%' AND name != 'erpnext_sync_logs') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_product_sync%' AND name != 'erpnext_product_sync') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%ti_menu_cache%' AND name != 'ti_menu_cache') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache') AND sql IS NOT NULL AND name NOT IN ('idx_erpnext_mappings_tenant_id','idx_erpnext_mappings_tenant_order','idx_odoo_mappings_local','idx_odoo_mappings_status','idx_erpnext_product_sync_tenant_id','idx_odoo_product_sync_odoo_id','idx_erpnext_sync_logs_tenant_id','idx_ti_menu_active','idx_ti_menu_cache_tenant_id','idx_ti_menu_sku','idx_erpnext_product_sync_tenant_item','idx_ti_menu_cache_tenant_cached_at','idx_erpnext_mappings_tenant_local','idx_erpnext_mappings_tenant_erpnext')) AND
  NOT EXISTS (SELECT name,type,tbl_name,sql FROM sqlite_schema WHERE tbl_name IN ('erpnext_product_sync','ti_menu_cache','erpnext_mappings','erpnext_sync_logs','_skip_integration_legacy_mappings')
    EXCEPT SELECT name,type,tbl_name,sql FROM _skip_integration_schema) AND
  NOT EXISTS (SELECT name,type,tbl_name,sql FROM _skip_integration_schema EXCEPT
    SELECT name,type,tbl_name,sql FROM sqlite_schema WHERE tbl_name IN ('erpnext_product_sync','ti_menu_cache','erpnext_mappings','erpnext_sync_logs','_skip_integration_legacy_mappings')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) fk
    WHERE s.type='table' AND lower(fk."table") IN ('erpnext_product_sync','ti_menu_cache','erpnext_mappings','erpnext_sync_logs','_skip_integration_legacy_mappings')
    AND NOT (s.name='erpnext_sync_logs' AND lower(fk."table")='erpnext_mappings')) AND
  (SELECT COUNT(*) FROM pragma_table_info('erpnext_product_sync')) = 9 AND
  (SELECT COUNT(*) FROM pragma_table_info('ti_menu_cache')) = 7 AND
  (SELECT COUNT(*) FROM pragma_table_info('erpnext_mappings')) = 14 AND
  (SELECT COUNT(*) FROM pragma_table_info('erpnext_sync_logs')) = 14 AND
  NOT EXISTS (SELECT 1 FROM erpnext_product_sync GROUP BY product_id HAVING COUNT(*) > 1) AND
  NOT EXISTS (SELECT 1 FROM ti_menu_cache GROUP BY id HAVING COUNT(*) > 1) AND
  NOT EXISTS (SELECT 1 FROM erpnext_mappings GROUP BY id HAVING COUNT(*) > 1) AND
  NOT EXISTS (SELECT 1 FROM erpnext_mappings GROUP BY local_type, local_id HAVING COUNT(*) > 1) AND
  NOT EXISTS (SELECT 1 FROM erpnext_mappings WHERE CAST(CAST(id AS INTEGER) AS TEXT) != CAST(id AS TEXT)) AND
  NOT EXISTS (SELECT 1 FROM erpnext_sync_logs WHERE mapping_id IS NOT NULL AND CAST(CAST(mapping_id AS INTEGER) AS TEXT) != CAST(mapping_id AS TEXT)) AND
  NOT EXISTS (SELECT 1 FROM erpnext_sync_logs l LEFT JOIN erpnext_mappings m ON l.mapping_id=m.id AND l.tenant_id=m.tenant_id WHERE l.mapping_id IS NOT NULL AND m.id IS NULL)
THEN 1 ELSE 0 END;

CREATE TABLE IF NOT EXISTS _skip_integration_down_product_sync AS
SELECT rowid AS original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync;
CREATE TABLE IF NOT EXISTS _skip_integration_down_menu AS
SELECT rowid AS original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache;
CREATE TABLE IF NOT EXISTS _skip_integration_down_mappings AS
SELECT CAST(id AS INTEGER) AS id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings;
CREATE TABLE IF NOT EXISTS _skip_integration_down_logs AS
SELECT id,CASE WHEN mapping_id IS NULL THEN NULL ELSE CAST(mapping_id AS INTEGER) END AS mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs;
-- Restore mapping sequence saved by forward migration. Forward saved both
-- erpnext_mappings and erpnext_sync_logs sequences into _skip_integration_sequences
-- before rebuilding tables (DROP TABLE removes sqlite_sequence rows).
CREATE TABLE IF NOT EXISTS _skip_integration_down_sequences AS
SELECT name,MAX(seq) AS seq FROM (
  SELECT name,seq FROM _skip_integration_sequences
  UNION ALL
  SELECT name,seq FROM sqlite_sequence
) WHERE name IN ('erpnext_mappings','erpnext_sync_logs') GROUP BY name;

DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_erpnext;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_local;
DROP INDEX IF EXISTS idx_ti_menu_cache_tenant_cached_at;
DROP INDEX IF EXISTS idx_erpnext_product_sync_tenant_item;

-- Drop child FK table first so parent rebuild satisfies PRAGMA foreign_keys = ON without DELETE.
DROP TABLE IF EXISTS erpnext_sync_logs;

CREATE TABLE IF NOT EXISTS _rb_erpnext_product_sync_down (
  product_id TEXT PRIMARY KEY,
  erpnext_product_id INTEGER NOT NULL,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  erpnext_write_date TEXT,
  cached_stock INTEGER,
  cached_price REAL,
  erpnext_item_code TEXT,
  erpnext_modified TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default'
);
INSERT INTO _rb_erpnext_product_sync_down (rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id)
SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_down_product_sync;
DROP TABLE IF EXISTS erpnext_product_sync;
ALTER TABLE _rb_erpnext_product_sync_down RENAME TO erpnext_product_sync;

CREATE TABLE IF NOT EXISTS _rb_ti_menu_cache_down (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT,
  price REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  cached_at TEXT DEFAULT (datetime('now')),
  tenant_id TEXT NOT NULL DEFAULT 'default'
);
INSERT INTO _rb_ti_menu_cache_down (rowid,id,name,sku,price,active,cached_at,tenant_id)
SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_down_menu;
DROP TABLE IF EXISTS ti_menu_cache;
ALTER TABLE _rb_ti_menu_cache_down RENAME TO ti_menu_cache;

-- Insert into the original schema before swapping: strict legacy CHECK/NOT NULL
-- constraints must reject incompatible new runtime rows, not disappear on rollback.
INSERT INTO _skip_integration_legacy_mappings (id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id)
SELECT id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_down_mappings;
DROP TABLE IF EXISTS erpnext_mappings;
ALTER TABLE _skip_integration_legacy_mappings RENAME TO erpnext_mappings;
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM _skip_integration_down_sequences WHERE name='erpnext_mappings'),0)) WHERE name='erpnext_mappings';
INSERT INTO sqlite_sequence (name,seq) SELECT name,seq FROM _skip_integration_down_sequences WHERE name='erpnext_mappings' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='erpnext_mappings');

CREATE TABLE IF NOT EXISTS _rb_erpnext_sync_logs_down (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mapping_id INTEGER,
  attempt INTEGER,
  status TEXT NOT NULL,
  error_message TEXT,
  latency_ms INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  method TEXT DEFAULT 'POST',
  endpoint TEXT,
  request_body TEXT,
  response_body TEXT,
  error TEXT,
  retry_count INTEGER DEFAULT 0,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  FOREIGN KEY(mapping_id) REFERENCES erpnext_mappings(id)
);
INSERT INTO _rb_erpnext_sync_logs_down (id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id)
SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_down_logs;
ALTER TABLE _rb_erpnext_sync_logs_down RENAME TO erpnext_sync_logs;
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM _skip_integration_down_sequences WHERE name='erpnext_sync_logs'),0)) WHERE name='erpnext_sync_logs';
INSERT INTO sqlite_sequence (name,seq) SELECT name,seq FROM _skip_integration_down_sequences WHERE name='erpnext_sync_logs' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='erpnext_sync_logs');

CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_id ON erpnext_product_sync(tenant_id);
CREATE INDEX IF NOT EXISTS idx_odoo_product_sync_odoo_id ON erpnext_product_sync(erpnext_product_id);
CREATE INDEX IF NOT EXISTS idx_ti_menu_sku ON ti_menu_cache(sku);
CREATE INDEX IF NOT EXISTS idx_ti_menu_active ON ti_menu_cache(active);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_id ON ti_menu_cache(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_id ON erpnext_mappings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_order ON erpnext_mappings(tenant_id,aura_order_id,sync_status);
CREATE INDEX IF NOT EXISTS idx_odoo_mappings_local ON erpnext_mappings(local_type,local_id);
CREATE INDEX IF NOT EXISTS idx_odoo_mappings_status ON erpnext_mappings(sync_status);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_logs_tenant_id ON erpnext_sync_logs(tenant_id);

INSERT INTO _skip_integration_down_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM erpnext_product_sync) = (SELECT COUNT(*) FROM _skip_integration_down_product_sync) AND
  (SELECT COUNT(*) FROM ti_menu_cache) = (SELECT COUNT(*) FROM _skip_integration_down_menu) AND
  (SELECT COUNT(*) FROM erpnext_mappings) = (SELECT COUNT(*) FROM _skip_integration_down_mappings) AND
  (SELECT COUNT(*) FROM erpnext_sync_logs) = (SELECT COUNT(*) FROM _skip_integration_down_logs) AND
  NOT EXISTS (SELECT rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync EXCEPT SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_down_product_sync) AND
  NOT EXISTS (SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_down_product_sync EXCEPT SELECT rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync) AND
  NOT EXISTS (SELECT rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache EXCEPT SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_down_menu) AND
  NOT EXISTS (SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_down_menu EXCEPT SELECT rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache) AND
  NOT EXISTS (SELECT id,local_type,local_id,CAST(erpnext_id AS TEXT),erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings EXCEPT SELECT id,local_type,local_id,CAST(erpnext_id AS TEXT),erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_down_mappings) AND
  NOT EXISTS (SELECT id,local_type,local_id,CAST(erpnext_id AS TEXT),erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_down_mappings EXCEPT SELECT id,local_type,local_id,CAST(erpnext_id AS TEXT),erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings) AND
  NOT EXISTS (SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs EXCEPT SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_down_logs) AND
  NOT EXISTS (SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_down_logs EXCEPT SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs)
THEN 1 ELSE 0 END;

DROP TABLE IF EXISTS _skip_integration_down_product_sync;
DROP TABLE IF EXISTS _skip_integration_down_menu;
DROP TABLE IF EXISTS _skip_integration_down_mappings;
DROP TABLE IF EXISTS _skip_integration_down_logs;
DROP TABLE IF EXISTS _skip_integration_down_sequences;
DROP TABLE IF EXISTS _skip_integration_sequences;
DROP TABLE IF EXISTS _skip_integration_schema;
DROP TABLE IF EXISTS _skip_integration_down_guard;
