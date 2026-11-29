-- Rollback: 20261128_02_inventory_guards_indexes_and_bom_cost_fix.down.sql
-- Removes additive guard table, indexes, and stock_movements audit columns.

DROP INDEX IF EXISTS idx_stock_movements_order_dedup;
DROP INDEX IF EXISTS idx_stock_movements_receipt_key_uniq;
DROP INDEX IF EXISTS idx_po_tenant_number;
DROP INDEX IF EXISTS idx_inventory_items_tenant_sku;
DROP INDEX IF EXISTS idx_ingredients_tenant_sku;

DROP TABLE IF EXISTS inventory_mutation_guards;

ALTER TABLE stock_movements DROP COLUMN receipt_key;
ALTER TABLE stock_movements DROP COLUMN unit_cost;
