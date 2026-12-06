-- Forward integration keys for the verified legacy DDL. Apply atomically.
-- Parent identifiers become text; log references use the same affinity and tenant.
-- Ownership conflicts stop the import instead of assigning a different tenant.
CREATE TABLE IF NOT EXISTS _skip_integration_guard (
  ok INTEGER NOT NULL CONSTRAINT integration_key_reconciliation_precondition CHECK (ok = 1)
);
INSERT INTO _skip_integration_guard
SELECT CASE WHEN
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('erpnext_product_sync') ORDER BY cid)) = 'product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id' AND
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('erpnext_product_sync') WHERE pk > 0 ORDER BY pk)) = 'product_id' AND
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('ti_menu_cache') ORDER BY cid)) = 'id,name,sku,price,active,cached_at,tenant_id' AND
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('ti_menu_cache') WHERE pk > 0 ORDER BY pk)) = 'id' AND
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('erpnext_mappings') ORDER BY cid)) = 'id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id' AND
  (SELECT group_concat(name || ':' || upper(type),',') FROM (SELECT name,type FROM pragma_table_info('erpnext_mappings') WHERE pk > 0 ORDER BY pk)) = 'id:INTEGER' AND
  (SELECT group_concat(name,',') FROM (SELECT name FROM pragma_table_info('erpnext_sync_logs') ORDER BY cid)) = 'id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id' AND
  (SELECT group_concat(name || ':' || upper(type),',') FROM (SELECT name,type FROM pragma_table_info('erpnext_sync_logs') WHERE pk > 0 ORDER BY pk)) = 'id:INTEGER' AND
  (SELECT COUNT(*) FROM pragma_foreign_key_list('erpnext_sync_logs')) = 1 AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('erpnext_product_sync') ORDER BY cid)) =
    'product_id:TEXT:0::1,erpnext_product_id:INTEGER:1::0,last_synced_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,erpnext_write_date:TEXT:0::0,cached_stock:INTEGER:0::0,cached_price:REAL:0::0,erpnext_item_code:TEXT:0::0,erpnext_modified:TEXT:0::0,tenant_id:TEXT:1:''default'':0' AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('ti_menu_cache') ORDER BY cid)) =
    'id:TEXT:0::1,name:TEXT:1::0,sku:TEXT:0::0,price:REAL:0:0:0,active:INTEGER:0:1:0,cached_at:TEXT:0:datetime(''now''):0,tenant_id:TEXT:1:''default'':0' AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('erpnext_mappings') ORDER BY cid)) IN (
    'id:INTEGER:0::1,local_type:TEXT:1::0,local_id:TEXT:1::0,erpnext_id:TEXT:0::0,erpnext_model:TEXT:0::0,sync_status:TEXT:0:''synced'':0,error_message:TEXT:0::0,attempts:INTEGER:0:0:0,last_synced_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,created_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,updated_at:TEXT:0::0,aura_order_id:TEXT:0::0,erpnext_invoice_id:TEXT:0::0,tenant_id:TEXT:1:''default'':0',
    'id:INTEGER:0::1,local_type:TEXT:1::0,local_id:TEXT:1::0,erpnext_id:INTEGER:1::0,erpnext_model:TEXT:1::0,sync_status:TEXT:0:''synced'':0,error_message:TEXT:0::0,attempts:INTEGER:0:0:0,last_synced_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,created_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,updated_at:TEXT:0::0,aura_order_id:TEXT:0::0,erpnext_invoice_id:TEXT:0::0,tenant_id:TEXT:1:''default'':0',
    'id:INTEGER:0::1,local_type:TEXT:1::0,local_id:TEXT:1::0,erpnext_id:TEXT:1::0,erpnext_model:TEXT:0::0,sync_status:TEXT:0:''synced'':0,error_message:TEXT:0::0,attempts:INTEGER:0:0:0,last_synced_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,created_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,updated_at:TEXT:0::0,aura_order_id:TEXT:0::0,erpnext_invoice_id:TEXT:0::0,tenant_id:TEXT:1:''default'':0'
  ) AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('erpnext_sync_logs') ORDER BY cid)) =
    'id:INTEGER:0::1,mapping_id:INTEGER:0::0,attempt:INTEGER:0::0,status:TEXT:1::0,error_message:TEXT:0::0,latency_ms:INTEGER:0::0,created_at:TIMESTAMP:0:CURRENT_TIMESTAMP:0,method:TEXT:0:''POST'':0,endpoint:TEXT:0::0,request_body:TEXT:0::0,response_body:TEXT:0::0,error:TEXT:0::0,retry_count:INTEGER:0:0:0,tenant_id:TEXT:1:''default'':0' AND
  EXISTS (SELECT 1 FROM pragma_foreign_key_list('erpnext_sync_logs') WHERE "table"='erpnext_mappings' AND "from"='mapping_id' AND "to"='id') AND
  -- Exact DDL comparisons above also reject changed CHECK, DEFAULT, UNIQUE and FK clauses.
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('_rb_erpnext_product_sync_forward','_rb_ti_menu_cache_forward','_rb_erpnext_mappings_forward','_rb_erpnext_sync_logs_forward','_skip_integration_product_sync','_skip_integration_menu','_skip_integration_mappings','_skip_integration_logs','_skip_integration_sequences','_skip_integration_legacy_mappings','_skip_integration_schema')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_mappings%' AND name NOT IN ('erpnext_mappings','erpnext_sync_logs')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_sync_logs%' AND name != 'erpnext_sync_logs') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_product_sync%' AND name != 'erpnext_product_sync') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%ti_menu_cache%' AND name != 'ti_menu_cache') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache') AND sql IS NOT NULL AND name NOT IN ('idx_erpnext_mappings_tenant_id','idx_erpnext_mappings_tenant_order','idx_odoo_mappings_local','idx_odoo_mappings_status','idx_erpnext_product_sync_tenant_id','idx_odoo_product_sync_odoo_id','idx_erpnext_sync_logs_tenant_id','idx_ti_menu_active','idx_ti_menu_cache_tenant_id','idx_ti_menu_sku')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) fk
    WHERE s.type='table' AND lower(fk."table") IN ('erpnext_product_sync','ti_menu_cache','erpnext_mappings','erpnext_sync_logs')
    AND NOT (s.name='erpnext_sync_logs' AND lower(fk."table")='erpnext_mappings')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache') AND sql IS NOT NULL
    AND replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"','') NOT IN (
      'CREATEINDEXidx_erpnext_mappings_tenant_idONerpnext_mappings(tenant_id)',
      'CREATEINDEXidx_erpnext_mappings_tenant_orderONerpnext_mappings(tenant_id,aura_order_id,sync_status)',
      'CREATEINDEXidx_odoo_mappings_localONerpnext_mappings(local_type,local_id)',
      'CREATEINDEXidx_odoo_mappings_statusONerpnext_mappings(sync_status)',
      'CREATEINDEXidx_erpnext_product_sync_tenant_idONerpnext_product_sync(tenant_id)',
      'CREATEINDEXidx_odoo_product_sync_odoo_idONerpnext_product_sync(erpnext_product_id)',
      'CREATEINDEXidx_erpnext_sync_logs_tenant_idONerpnext_sync_logs(tenant_id)',
      'CREATEINDEXidx_ti_menu_activeONti_menu_cache(active)',
      'CREATEINDEXidx_ti_menu_cache_tenant_idONti_menu_cache(tenant_id)',
      'CREATEINDEXidx_ti_menu_skuONti_menu_cache(sku)')) AND
  NOT EXISTS (SELECT 1 FROM erpnext_product_sync WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM ti_menu_cache WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM erpnext_mappings WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM erpnext_sync_logs WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM erpnext_mappings GROUP BY tenant_id, local_type, local_id HAVING COUNT(*) > 1) AND
  NOT EXISTS (SELECT 1 FROM erpnext_sync_logs l LEFT JOIN erpnext_mappings m ON CAST(l.mapping_id AS TEXT)=CAST(m.id AS TEXT) AND l.tenant_id=m.tenant_id WHERE l.mapping_id IS NOT NULL AND m.id IS NULL)
THEN 1 ELSE 0 END;

CREATE TABLE IF NOT EXISTS _skip_integration_product_sync AS
SELECT rowid AS original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync;
CREATE TABLE IF NOT EXISTS _skip_integration_menu AS
SELECT rowid AS original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache;
CREATE TABLE IF NOT EXISTS _skip_integration_mappings AS
SELECT rowid AS original_rowid,CAST(id AS TEXT) AS id,local_type,local_id,CAST(erpnext_id AS TEXT) AS erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings;
CREATE TABLE IF NOT EXISTS _skip_integration_logs AS
SELECT rowid AS original_rowid,id,CAST(mapping_id AS TEXT) AS mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs;
CREATE TABLE IF NOT EXISTS _skip_integration_sequences AS SELECT name,seq FROM sqlite_sequence WHERE name IN ('erpnext_mappings','erpnext_sync_logs');
DELETE FROM erpnext_sync_logs;

CREATE TABLE IF NOT EXISTS _rb_erpnext_product_sync_forward (
  product_id TEXT NOT NULL,
  erpnext_product_id INTEGER NOT NULL,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  erpnext_write_date TEXT,
  cached_stock INTEGER,
  cached_price REAL,
  erpnext_item_code TEXT,
  erpnext_modified TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  PRIMARY KEY(tenant_id,product_id)
);
INSERT INTO _rb_erpnext_product_sync_forward (rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id)
SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_product_sync;
DROP TABLE IF EXISTS erpnext_product_sync;
ALTER TABLE _rb_erpnext_product_sync_forward RENAME TO erpnext_product_sync;

CREATE TABLE IF NOT EXISTS _rb_ti_menu_cache_forward (
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT,
  price REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  cached_at TEXT DEFAULT (datetime('now')),
  tenant_id TEXT NOT NULL DEFAULT 'default',
  PRIMARY KEY(tenant_id,id)
);
INSERT INTO _rb_ti_menu_cache_forward (rowid,id,name,sku,price,active,cached_at,tenant_id)
SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_menu;
DROP TABLE IF EXISTS ti_menu_cache;
ALTER TABLE _rb_ti_menu_cache_forward RENAME TO ti_menu_cache;

-- Text IDs and expanded integration entity types match the runtime adapter.
-- Retain the old local-identity uniqueness, now scoped to a tenant.
CREATE TABLE IF NOT EXISTS _rb_erpnext_mappings_forward (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  local_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  erpnext_id TEXT,
  erpnext_model TEXT,
  sync_status TEXT DEFAULT 'synced',
  error_message TEXT,
  attempts INTEGER DEFAULT 0,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT,
  aura_order_id TEXT,
  erpnext_invoice_id TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  PRIMARY KEY(tenant_id,id),
  UNIQUE(tenant_id,local_type,local_id)
);
INSERT INTO _rb_erpnext_mappings_forward (rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id)
SELECT original_rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_mappings;
-- Retain the empty legacy table as the rollback schema/allocator template.
-- This preserves both supported CHECK/NOT NULL lineages without fabricating sequence rows.
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_id;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_order;
DROP INDEX IF EXISTS idx_odoo_mappings_local;
DROP INDEX IF EXISTS idx_odoo_mappings_status;
DELETE FROM erpnext_mappings;
ALTER TABLE erpnext_mappings RENAME TO _skip_integration_legacy_mappings;
ALTER TABLE _rb_erpnext_mappings_forward RENAME TO erpnext_mappings;

CREATE TABLE IF NOT EXISTS _rb_erpnext_sync_logs_forward (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mapping_id TEXT,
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
  FOREIGN KEY(tenant_id,mapping_id) REFERENCES erpnext_mappings(tenant_id,id)
);
INSERT INTO _rb_erpnext_sync_logs_forward (id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id)
SELECT id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_logs;
DROP TABLE IF EXISTS erpnext_sync_logs;
ALTER TABLE _rb_erpnext_sync_logs_forward RENAME TO erpnext_sync_logs;
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM _skip_integration_sequences WHERE name='erpnext_sync_logs'),0)) WHERE name='erpnext_sync_logs';
INSERT INTO sqlite_sequence (name,seq) SELECT name,seq FROM _skip_integration_sequences WHERE name='erpnext_sync_logs' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='erpnext_sync_logs');

CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_id ON erpnext_product_sync(tenant_id);
CREATE INDEX IF NOT EXISTS idx_odoo_product_sync_odoo_id ON erpnext_product_sync(erpnext_product_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_item ON erpnext_product_sync(tenant_id,erpnext_item_code);
CREATE INDEX IF NOT EXISTS idx_ti_menu_sku ON ti_menu_cache(sku);
CREATE INDEX IF NOT EXISTS idx_ti_menu_active ON ti_menu_cache(active);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_id ON ti_menu_cache(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_cached_at ON ti_menu_cache(tenant_id,cached_at);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_id ON erpnext_mappings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_order ON erpnext_mappings(tenant_id,aura_order_id,sync_status);
CREATE INDEX IF NOT EXISTS idx_odoo_mappings_local ON erpnext_mappings(local_type,local_id);
CREATE INDEX IF NOT EXISTS idx_odoo_mappings_status ON erpnext_mappings(sync_status);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_local ON erpnext_mappings(tenant_id,local_type,local_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_erpnext ON erpnext_mappings(tenant_id,erpnext_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_logs_tenant_id ON erpnext_sync_logs(tenant_id);

INSERT INTO _skip_integration_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM erpnext_product_sync) = (SELECT COUNT(*) FROM _skip_integration_product_sync) AND
  (SELECT COUNT(*) FROM ti_menu_cache) = (SELECT COUNT(*) FROM _skip_integration_menu) AND
  (SELECT COUNT(*) FROM erpnext_mappings) = (SELECT COUNT(*) FROM _skip_integration_mappings) AND
  (SELECT COUNT(*) FROM erpnext_sync_logs) = (SELECT COUNT(*) FROM _skip_integration_logs) AND
  NOT EXISTS (SELECT rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync EXCEPT SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_product_sync) AND
  NOT EXISTS (SELECT original_rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM _skip_integration_product_sync EXCEPT SELECT rowid,product_id,erpnext_product_id,last_synced_at,erpnext_write_date,cached_stock,cached_price,erpnext_item_code,erpnext_modified,tenant_id FROM erpnext_product_sync) AND
  NOT EXISTS (SELECT rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache EXCEPT SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_menu) AND
  NOT EXISTS (SELECT original_rowid,id,name,sku,price,active,cached_at,tenant_id FROM _skip_integration_menu EXCEPT SELECT rowid,id,name,sku,price,active,cached_at,tenant_id FROM ti_menu_cache) AND
  NOT EXISTS (SELECT rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings EXCEPT SELECT original_rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_mappings) AND
  NOT EXISTS (SELECT original_rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM _skip_integration_mappings EXCEPT SELECT rowid,id,local_type,local_id,erpnext_id,erpnext_model,sync_status,error_message,attempts,last_synced_at,created_at,updated_at,aura_order_id,erpnext_invoice_id,tenant_id FROM erpnext_mappings) AND
  NOT EXISTS (SELECT rowid,id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs EXCEPT SELECT original_rowid,id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_logs) AND
  NOT EXISTS (SELECT original_rowid,id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM _skip_integration_logs EXCEPT SELECT rowid,id,mapping_id,attempt,status,error_message,latency_ms,created_at,method,endpoint,request_body,response_body,error,retry_count,tenant_id FROM erpnext_sync_logs)
THEN 1 ELSE 0 END;
-- Retain post-cutover DDL so rollback detects changed constraints or named objects.
CREATE TABLE IF NOT EXISTS _skip_integration_schema AS
SELECT name,type,tbl_name,sql FROM sqlite_schema
WHERE tbl_name IN ('erpnext_product_sync','ti_menu_cache','erpnext_mappings','erpnext_sync_logs','_skip_integration_legacy_mappings');
DROP TABLE IF EXISTS _skip_integration_product_sync;
DROP TABLE IF EXISTS _skip_integration_menu;
DROP TABLE IF EXISTS _skip_integration_mappings;
DROP TABLE IF EXISTS _skip_integration_logs;
DROP TABLE IF EXISTS _skip_integration_guard;
