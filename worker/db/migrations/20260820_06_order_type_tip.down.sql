-- Rollback for 20260820_06_order_type_tip.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_orders_type;
ALTER TABLE orders DROP COLUMN service_fee;
ALTER TABLE orders DROP COLUMN tip_amount;
ALTER TABLE orders DROP COLUMN order_type;
