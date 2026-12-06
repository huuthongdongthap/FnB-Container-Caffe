-- Rollback for 20260826_01_users_tenant_binding.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_users_tenant;
ALTER TABLE users DROP COLUMN tenant_id;
