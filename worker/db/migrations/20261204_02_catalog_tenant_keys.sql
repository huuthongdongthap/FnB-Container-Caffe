-- Forward catalog key reconciliation for the verified legacy column layout.
-- Import atomically. Unknown dependencies, triggers or extra columns fail closed.
-- cafe_tables already has no global table-number key on this lineage: do not
-- rebuild it or orders, which would risk feedback and ON DELETE CASCADE sessions.
CREATE TABLE IF NOT EXISTS _skip_catalog_key_guard (
  ok INTEGER NOT NULL CONSTRAINT catalog_key_reconciliation_precondition CHECK (ok = 1)
);
INSERT INTO _skip_catalog_key_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM pragma_table_info('categories')) = 13 AND
  (SELECT COUNT(*) FROM pragma_table_info('products')) = 17 AND
  (SELECT COUNT(*) FROM pragma_table_info('order_items')) = 10 AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('_rb_categories_forward', '_skip_catalog_products', '_skip_catalog_order_items', '_skip_catalog_schema')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%categories%' AND name NOT IN ('categories','products','kds_stations','update_categories_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%products%' AND name NOT IN ('products','order_items','update_products_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%order_items%' AND name NOT IN ('order_items','orders','purchase_order_items')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger'
    AND tbl_name IN ('categories','products','order_items') AND name NOT IN ('update_categories_timestamp','update_products_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='categories' AND sql IS NOT NULL
    AND replace(replace(replace(replace(replace(sql,' ',''),char(9),''),char(10),''),char(13),''),'"','') NOT IN (
      'CREATEINDEXidx_categories_slugONcategories(slug)',
      'CREATEINDEXidx_categories_sort_orderONcategories(sort_order)',
      'CREATEINDEXidx_categories_tenant_idONcategories(tenant_id)')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema s JOIN pragma_foreign_key_list(s.name) fk
    WHERE s.type='table' AND lower(fk."table") IN ('categories','products','order_items') AND NOT (
      (s.name='products' AND lower(fk."table")='categories') OR (s.name='order_items' AND lower(fk."table")='products'))) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='cafe_tables' AND name='idx_cafe_tables_tenant_num') AND
  NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM cafe_tables WHERE tenant_id IS NULL OR trim(tenant_id)='' OR tenant_id='*') AND
  NOT EXISTS (SELECT 1 FROM cafe_tables GROUP BY tenant_id, table_number HAVING COUNT(*) > 1) AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('categories') ORDER BY cid)) =
    'id:TEXT:0::1,name:TEXT:1::0,slug:TEXT:1::0,description:TEXT:0::0,sort_order:INTEGER:0:0:0,created_at:DATETIME:0:CURRENT_TIMESTAMP:0,updated_at:DATETIME:0:CURRENT_TIMESTAMP:0,display_name_vi:TEXT:0::0,display_name_en:TEXT:0::0,image_url:TEXT:0::0,is_active:INTEGER:1:1:0,location_id:TEXT:0::0,tenant_id:TEXT:1:''default'':0' AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('products') ORDER BY cid)) =
    'id:TEXT:0::1,category_id:TEXT:1::0,name:TEXT:1::0,price:INTEGER:1::0,description:TEXT:0::0,image_url:TEXT:0::0,tags:TEXT:0::0,badge:TEXT:0::0,is_available:BOOLEAN:0:1:0,created_at:DATETIME:0:CURRENT_TIMESTAMP:0,updated_at:DATETIME:0:CURRENT_TIMESTAMP:0,slug:TEXT:0:'''':0,compare_at_price:INTEGER:0::0,sort_order:INTEGER:0:0:0,available:INTEGER:0:1:0,category:TEXT:0::0,tenant_id:TEXT:1:''default'':0' AND
  (SELECT group_concat(name||':'||type||':'||"notnull"||':'||coalesce(dflt_value,'')||':'||pk, ',') AS sig FROM (SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info('order_items') ORDER BY cid)) =
    'id:TEXT:0::1,order_id:TEXT:1::0,product_id:TEXT:1::0,quantity:INTEGER:1:1:0,subtotal:INTEGER:1::0,modifiers:TEXT:0::0,created_at:DATETIME:0:CURRENT_TIMESTAMP:0,status:TEXT:0:''pending'':0,updated_at:TEXT:0::0,tenant_id:TEXT:1:''default'':0' AND
  (SELECT replace(replace(replace(replace(sql, ' ', ''), char(9), ''), char(10), ''), char(13), '') FROM sqlite_schema WHERE name='update_categories_timestamp') =
    replace(replace(replace(replace('CREATE TRIGGER update_categories_timestamp
AFTER UPDATE ON categories
BEGIN
    UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END', ' ', ''), char(9), ''), char(10), ''), char(13), '') AND
  (SELECT replace(replace(replace(replace(sql, ' ', ''), char(9), ''), char(10), ''), char(13), '') FROM sqlite_schema WHERE name='update_products_timestamp') =
    replace(replace(replace(replace('CREATE TRIGGER update_products_timestamp
AFTER UPDATE ON products
BEGIN
    UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END', ' ', ''), char(9), ''), char(10), ''), char(13), '')
THEN 1 ELSE 0 END;

CREATE TABLE IF NOT EXISTS _skip_catalog_products AS
SELECT rowid AS original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products;
CREATE TABLE IF NOT EXISTS _skip_catalog_order_items AS
SELECT rowid AS original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items;
DELETE FROM order_items;
DELETE FROM products;
CREATE TABLE IF NOT EXISTS _rb_categories_forward (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  display_name_vi TEXT,
  display_name_en TEXT,
  image_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  location_id TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  UNIQUE(tenant_id, slug)
);
INSERT INTO _rb_categories_forward (rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id)
SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories;
INSERT INTO _skip_catalog_key_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM categories) = (SELECT COUNT(*) FROM _rb_categories_forward) AND
  NOT EXISTS (SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories EXCEPT SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM _rb_categories_forward) AND
  NOT EXISTS (SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM _rb_categories_forward EXCEPT SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories)
THEN 1 ELSE 0 END;
DROP TABLE IF EXISTS categories;
ALTER TABLE _rb_categories_forward RENAME TO categories;
CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug);
CREATE INDEX IF NOT EXISTS idx_categories_sort_order ON categories(sort_order);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_id ON categories(tenant_id);
CREATE TRIGGER IF NOT EXISTS update_categories_timestamp
AFTER UPDATE ON categories
BEGIN
  UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
INSERT INTO products (rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id)
SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products;
INSERT INTO order_items (rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id)
SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items;
INSERT INTO _skip_catalog_key_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM products) = (SELECT COUNT(*) FROM _skip_catalog_products) AND
  (SELECT COUNT(*) FROM order_items) = (SELECT COUNT(*) FROM _skip_catalog_order_items) AND
  NOT EXISTS (SELECT rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products EXCEPT SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products) AND
  NOT EXISTS (SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products EXCEPT SELECT rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products) AND
  NOT EXISTS (SELECT rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items EXCEPT SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items) AND
  NOT EXISTS (SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items EXCEPT SELECT rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items)
THEN 1 ELSE 0 END;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cafe_tables_tenant_num ON cafe_tables(tenant_id,table_number);
-- Exact post-cutover DDL is the rollback drift boundary, including constraints,
-- index definitions and trigger bodies (column counts alone cannot prove parity).
CREATE TABLE IF NOT EXISTS _skip_catalog_schema AS
SELECT name,type,tbl_name,sql FROM sqlite_schema
WHERE tbl_name IN ('categories','products','order_items') OR name='idx_cafe_tables_tenant_num';
DROP TABLE IF EXISTS _skip_catalog_order_items;
DROP TABLE IF EXISTS _skip_catalog_products;
DROP TABLE IF EXISTS _skip_catalog_key_guard;
