-- Rollback for 20261007_01_catalog_canonical_reconciliation.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_products_sort_order;
DROP INDEX IF EXISTS idx_products_slug;
DROP INDEX IF EXISTS idx_categories_sort_order;
ALTER TABLE menu_items DROP COLUMN image_url;
ALTER TABLE products DROP COLUMN sort_order;
ALTER TABLE products DROP COLUMN compare_at_price;
ALTER TABLE products DROP COLUMN slug;
ALTER TABLE categories DROP COLUMN image_url;
