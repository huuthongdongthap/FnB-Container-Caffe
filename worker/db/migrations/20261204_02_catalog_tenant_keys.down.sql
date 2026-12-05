-- Rollback catalog tenant-scoped slug key and cafe_tables tenant-number unique index.
-- Fails closed before any writes if cross-tenant duplicate category slugs exist.
CREATE TABLE IF NOT EXISTS _skip_catalog_down_guard (
  ok INTEGER NOT NULL CONSTRAINT catalog_key_rollback_precondition CHECK (ok = 1)
);
INSERT INTO _skip_catalog_down_guard
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN ('_rb_categories_down', '_skip_catalog_products_down', '_skip_catalog_order_items_down')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%categories%' AND name NOT IN ('categories','products','kds_stations','update_categories_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%products%' AND name NOT IN ('products','order_items','update_products_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type IN ('table','view','trigger')
    AND lower(sql) LIKE '%order_items%' AND name NOT IN ('order_items','orders','purchase_order_items')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('categories','products','order_items')
    AND name NOT IN ('update_categories_timestamp','update_products_timestamp')) AND
  NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND tbl_name='categories' AND sql IS NOT NULL
    AND name NOT IN ('idx_categories_slug','idx_categories_sort_order','idx_categories_tenant_id')) AND
  (SELECT COUNT(*) FROM pragma_table_info('categories')) = 13 AND
  (SELECT COUNT(*) FROM pragma_table_info('products')) = 17 AND
  (SELECT COUNT(*) FROM pragma_table_info('order_items')) = 10 AND
  NOT EXISTS (SELECT 1 FROM categories GROUP BY slug HAVING COUNT(*) > 1) AND
  -- Reject populated cascading dependents before destructive rollback.
  -- Deleting a category/product/order would silently delete child rows via ON DELETE CASCADE,
  -- losing data that rollback must never destroy.
  NOT EXISTS (SELECT 1 FROM order_items oi WHERE EXISTS (SELECT 1 FROM categories c WHERE c.id = oi.category_id)) AND
  NOT EXISTS (SELECT 1 FROM products p WHERE EXISTS (SELECT 1 FROM categories c WHERE c.id = p.category_id))
THEN 1 ELSE 0 END;

DROP INDEX IF EXISTS idx_cafe_tables_tenant_num;
DROP TRIGGER IF EXISTS update_categories_timestamp;

-- Preflight guard: reject rollback if cascading dependent child data exists.
-- After forward migration, products/order_items may hold rows referencing categories(id).
-- Rolling back would delete them silently. Fail closed instead.
CREATE TABLE IF NOT EXISTS _skip_catalog_down_dependency_guard (
  ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT catalog_rollback_no_dependent_rows CHECK (ok = 1)
);
INSERT INTO _skip_catalog_down_dependency_guard
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM products WHERE category_id IS NOT NULL) AND
  NOT EXISTS (SELECT 1 FROM order_items WHERE product_id IS NOT NULL)
THEN 1 ELSE 0 END;

CREATE TABLE IF NOT EXISTS _skip_catalog_products_down AS
SELECT rowid AS original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products;
CREATE TABLE IF NOT EXISTS _skip_catalog_order_items_down AS
SELECT rowid AS original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items;

DELETE FROM order_items;
DELETE FROM products;

CREATE TABLE IF NOT EXISTS _rb_categories_down (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  display_name_vi TEXT,
  display_name_en TEXT,
  image_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  location_id TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default'
);
INSERT INTO _rb_categories_down (rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id)
SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories;

INSERT INTO _skip_catalog_down_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM categories) = (SELECT COUNT(*) FROM _rb_categories_down) AND
  NOT EXISTS (SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories EXCEPT SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM _rb_categories_down) AND
  NOT EXISTS (SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM _rb_categories_down EXCEPT SELECT rowid,id,name,slug,description,sort_order,created_at,updated_at,display_name_vi,display_name_en,image_url,is_active,location_id,tenant_id FROM categories)
THEN 1 ELSE 0 END;

DROP TABLE IF EXISTS categories;
ALTER TABLE _rb_categories_down RENAME TO categories;

CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug);
CREATE INDEX IF NOT EXISTS idx_categories_sort_order ON categories(sort_order);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_id ON categories(tenant_id);
CREATE TRIGGER IF NOT EXISTS update_categories_timestamp
AFTER UPDATE ON categories
BEGIN
  UPDATE categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

INSERT INTO products (rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id)
SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products_down;
INSERT INTO order_items (rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id)
SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items_down;

INSERT INTO _skip_catalog_down_guard
SELECT CASE WHEN
  (SELECT COUNT(*) FROM products) = (SELECT COUNT(*) FROM _skip_catalog_products_down) AND
  (SELECT COUNT(*) FROM order_items) = (SELECT COUNT(*) FROM _skip_catalog_order_items_down) AND
  NOT EXISTS (SELECT rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products EXCEPT SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products_down) AND
  NOT EXISTS (SELECT original_rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM _skip_catalog_products_down EXCEPT SELECT rowid,id,category_id,name,price,description,image_url,tags,badge,is_available,created_at,updated_at,slug,compare_at_price,sort_order,available,category,tenant_id FROM products) AND
  NOT EXISTS (SELECT rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items EXCEPT SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items_down) AND
  NOT EXISTS (SELECT original_rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM _skip_catalog_order_items_down EXCEPT SELECT rowid,id,order_id,product_id,quantity,subtotal,modifiers,created_at,status,updated_at,tenant_id FROM order_items)
THEN 1 ELSE 0 END;

DROP TABLE IF EXISTS _skip_catalog_order_items_down;
DROP TABLE IF EXISTS _skip_catalog_products_down;
DROP TABLE IF EXISTS _skip_catalog_down_guard;
