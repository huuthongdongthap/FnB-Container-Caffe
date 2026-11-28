-- Rollback for 20260820_07_orders_staff.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_orders_updated_by;
ALTER TABLE orders DROP COLUMN updated_by;
