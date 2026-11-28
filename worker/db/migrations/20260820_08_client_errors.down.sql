-- Rollback for 20260820_08_client_errors.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_client_errors_ts;
DROP INDEX IF EXISTS idx_client_errors_route;
DROP TABLE IF EXISTS client_errors;
