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
  (SELECT replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"erpnext_product_sync"','erpnext_product_sync') FROM sqlite_schema WHERE name='erpnext_product_sync') =
    'CREATETABLEerpnext_product_sync(product_idTEXTPRIMARYKEY,erpnext_product_idINTEGERNOTNULL,last_synced_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,erpnext_write_dateTEXT,cached_stockINTEGER,cached_priceREAL,erpnext_item_codeTEXT,erpnext_modifiedTEXT,tenant_idTEXTNOTNULLDEFAULT''default'')' AND
  (SELECT replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"ti_menu_cache"','ti_menu_cache') FROM sqlite_schema WHERE name='ti_menu_cache') =
    'CREATETABLEti_menu_cache(idTEXTPRIMARYKEY,nameTEXTNOTNULL,skuTEXT,priceREALDEFAULT0,activeINTEGERDEFAULT1,cached_atTEXTDEFAULT(datetime(''now'')),tenant_idTEXTNOTNULLDEFAULT''default'')' AND
  (SELECT replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"erpnext_mappings"','erpnext_mappings') FROM sqlite_schema WHERE name='erpnext_mappings') IN (
    'CREATETABLEerpnext_mappings(idINTEGERPRIMARYKEYAUTOINCREMENT,local_typeTEXTNOTNULL,local_idTEXTNOTNULL,erpnext_idTEXT,erpnext_modelTEXT,sync_statusTEXTDEFAULT''synced'',error_messageTEXT,attemptsINTEGERDEFAULT0,last_synced_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,created_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,updated_atTEXT,aura_order_idTEXT,erpnext_invoice_idTEXT,tenant_idTEXTNOTNULLDEFAULT''default'',UNIQUE(local_type,local_id))',
    'CREATETABLEerpnext_mappings(idINTEGERPRIMARYKEYAUTOINCREMENT,local_typeTEXTNOTNULLCHECK(local_typeIN(''order'',''customer'',''product'')),local_idTEXTNOTNULL,erpnext_idINTEGERNOTNULL,erpnext_modelTEXTNOTNULL,sync_statusTEXTDEFAULT''synced'',error_messageTEXT,attemptsINTEGERDEFAULT0,last_synced_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,created_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,updated_atTEXT,aura_order_idTEXT,erpnext_invoice_idTEXT,tenant_idTEXTNOTNULLDEFAULT''default'',UNIQUE(local_type,local_id))') AND
  (SELECT replace(replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"erpnext_sync_logs"','erpnext_sync_logs'),'"erpnext_mappings"','erpnext_mappings') FROM sqlite_schema WHERE name='erpnext_sync_logs') =
    'CREATETABLEerpnext_sync_logs(idINTEGERPRIMARYKEYAUTOINCREMENT,mapping_idINTEGER,attemptINTEGER,statusTEXTNOTNULL,error_messageTEXT,latency_msINTEGER,created_atTIMESTAMPDEFAULTCURRENT_TIMESTAMP,methodTEXTDEFAULT''POST'',endpointTEXT,request_bodyTEXT,response_bodyTEXT,errorTEXT,retry_countINTEGERDEFAULT0,tenant_idTEXTNOTNULLDEFAULT''default'',FOREIGNKEY(mapping_id)REFERENCESerpnext_mappings(id))' AND
  EXISTS (SELECT 1 FROM pragma_foreign_key_list('erpnext_sync_logs') WHERE "table"='erpnext_mappings' AND "from"='mapping_id' AND "to"='id') AND
  -- Reject incompatible schema drift: any extra CHECK/DEFAULT/UNIQUE constraints
  -- beyond the verified legacy DDL would be silently dropped by the rebuild.
  -- Reject incompatible schema drift: any extra CHECK/DEFAULT/UNIQUE constraints
  -- beyond the verified legacy DDL would be silently dropped by the rebuild.
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name='erpnext_product_sync' AND sql LIKE '%CHECK%') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name='ti_menu_cache' AND sql LIKE '%CHECK%') AND
  NOT EXISTS (
    SELECT 1 FROM sqlite_schema WHERE name='erpnext_mappings'
    AND sql LIKE '%CHECK%'
    AND sql NOT LIKE '%CHECK(local_type%IN(%'')order%''
  ) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name='erpnext_sync_logs' AND sql LIKE '%CHECK%') AND
  -- Defaults must match verified legacy DDL exactly; silent default changes lose data integrity.
  NOT EXISTS (SELECT 1 FROM pragma_table_info('erpnext_product_sync') WHERE dflt_value IS NOT NULL AND dflt_value NOT IN ('0','CURRENT_TIMESTAMP','''default''') AND name NOT IN ('erpnext_write_date','erpnext_modified','tenant_id')) AND
  NOT EXISTS (SELECT 1 FROM pragma_table_info('ti_menu_cache') WHERE dflt_value IS NOT NULL AND dflt_value NOT IN ('''default''','''now()''','0','1') AND name NOT IN ('sku','price','cached_at','tenant_id')) AND
  NOT EXISTS (SELECT 1 FROM pragma_table_info('erpnext_mappings') WHERE dflt_value IS NOT NULL AND dflt_value NOT IN ('''synced''','0','''default''','CURRENT_TIMESTAMP') AND name NOT IN ('erpnext_id','erpnext_model','error_message','attempts','last_synced_at','created_at','updated_at','aura_order_id','erpnext_invoice_id','tenant_id')) AND
  NOT EXISTS (SELECT 1 FROM pragma_table_info('erpnext_sync_logs') WHERE dflt_value IS NOT NULL AND dflt_value NOT IN ('''POST''','0','CURRENT_TIMESTAMP','''default''') AND name NOT IN ('mapping_id','attempt','status','error_message','latency_ms','created_at','method','endpoint','request_body','response_body','error','retry_count','tenant_id')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('_rb_erpnext_product_sync_forward','_rb_ti_menu_cache_forward','_rb_erpnext_mappings_forward','_rb_erpnext_sync_logs_forward','_skip_integration_product_sync','_skip_integration_menu','_skip_integration_mappings','_skip_integration_logs','_skip_integration_sequences')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_mappings%' AND name NOT IN ('erpnext_mappings','erpnext_sync_logs')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_sync_logs%' AND name != 'erpnext_sync_logs') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%erpnext_product_sync%' AND name != 'erpnext_product_sync') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger') AND lower(sql) LIKE '%ti_menu_cache%' AND name != 'ti_menu_cache') AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name IN ('erpnext_mappings','erpnext_sync_logs','erpnext_product_sync','ti_menu_cache') AND sql IS NOT NULL AND name NOT IN ('idx_erpnext_mappings_tenant_id','idx_erpnext_mappings_tenant_order','idx_odoo_mappings_local','idx_odoo_mappings_status','idx_erpnext_product_sync_tenant_id','idx_odoo_product_sync_odoo_id','idx_erpnext_sync_logs_tenant_id','idx_ti_menu_active','idx_ti_menu_cache_tenant_id','idx_ti_menu_sku')) AND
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
  id TEXT NOT NULL DEFAULT '',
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
-- Keep the original allocator high-water mark through the text-key cutover.
-- SQLite renames this sequence row along with the rebuilt table, even for text keys.
UPDATE sqlite_sequence SET name='_rb_erpnext_mappings_forward' WHERE name='erpnext_mappings';
DROP TABLE IF EXISTS erpnext_mappings;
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
DROP TABLE IF EXISTS _skip_integration_product_sync;
DROP TABLE IF EXISTS _skip_integration_menu;
DROP TABLE IF EXISTS _skip_integration_mappings;
DROP TABLE IF EXISTS _skip_integration_logs;
DROP TABLE IF EXISTS _skip_integration_guard;
