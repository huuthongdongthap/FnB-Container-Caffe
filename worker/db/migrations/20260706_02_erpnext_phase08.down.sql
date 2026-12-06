-- Rollback for 20260706_02_erpnext_phase08.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_sync_queue_status;
DROP TABLE IF EXISTS erpnext_sync_queue;
