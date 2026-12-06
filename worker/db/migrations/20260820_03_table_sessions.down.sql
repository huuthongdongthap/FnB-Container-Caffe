-- Rollback for 20260820_03_table_sessions.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TRIGGER IF EXISTS update_table_sessions_timestamp;
DROP INDEX IF EXISTS idx_table_sessions_one_active;
DROP INDEX IF EXISTS idx_table_sessions_opened;
DROP INDEX IF EXISTS idx_table_sessions_status;
DROP INDEX IF EXISTS idx_table_sessions_table;
DROP TABLE IF EXISTS table_sessions;
