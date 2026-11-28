-- Rollback for 20260824_01_checkins_table.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_checkins_status;
DROP INDEX IF EXISTS idx_checkins_date;
DROP INDEX IF EXISTS idx_checkins_customer_date;
DROP TABLE IF EXISTS checkins;
