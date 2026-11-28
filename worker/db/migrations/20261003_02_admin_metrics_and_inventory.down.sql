-- Rollback for 20261003_02_admin_metrics_and_inventory.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TRIGGER IF EXISTS trg_audit_logs_sync;
DROP INDEX IF EXISTS idx_waste_log_ingredient;
DROP INDEX IF EXISTS idx_recipe_items_recipe;
DROP INDEX IF EXISTS idx_recipes_product;
DROP INDEX IF EXISTS idx_po_items_po;
DROP INDEX IF EXISTS idx_po_status;
DROP INDEX IF EXISTS idx_po_supplier;
DROP INDEX IF EXISTS idx_suppliers_name;
DROP INDEX IF EXISTS idx_stock_movements_created;
DROP INDEX IF EXISTS idx_stock_movements_ingredient;
DROP INDEX IF EXISTS idx_ingredients_category;
DROP INDEX IF EXISTS idx_ingredients_sku;
DROP INDEX IF EXISTS idx_inventory_snapshots_item_date;
DROP INDEX IF EXISTS idx_inventory_transactions_created;
DROP INDEX IF EXISTS idx_inventory_transactions_item;
DROP INDEX IF EXISTS idx_inventory_items_category;
DROP INDEX IF EXISTS idx_inventory_items_sku;
DROP INDEX IF EXISTS idx_audit_entity;
DROP INDEX IF EXISTS idx_audit_resource;
DROP INDEX IF EXISTS idx_audit_action;
DROP INDEX IF EXISTS idx_audit_user;
DROP INDEX IF EXISTS idx_audit_actor;
DROP INDEX IF EXISTS idx_alerts_key_created;
DROP INDEX IF EXISTS idx_metrics_name_created;
DROP TABLE IF EXISTS waste_log;
DROP TABLE IF EXISTS recipe_items;
DROP TABLE IF EXISTS recipes;
DROP TABLE IF EXISTS purchase_order_items;
DROP TABLE IF EXISTS purchase_orders;
DROP TABLE IF EXISTS suppliers;
DROP TABLE IF EXISTS stock_movements;
DROP TABLE IF EXISTS ingredients;
DROP TABLE IF EXISTS inventory_snapshots;
DROP TABLE IF EXISTS inventory_transactions;
DROP TABLE IF EXISTS inventory_items;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS audit_logs_new;
DROP TABLE IF EXISTS _alerts;
DROP TABLE IF EXISTS _metrics;
