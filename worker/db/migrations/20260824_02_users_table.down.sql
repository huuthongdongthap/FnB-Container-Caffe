-- Rollback for 20260824_02_users_table.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_users_role;
DROP TABLE IF EXISTS users;
