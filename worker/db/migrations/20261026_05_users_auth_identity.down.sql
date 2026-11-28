-- Rollback for 20261026_05_users_auth_identity.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_users_email;
ALTER TABLE users DROP COLUMN email;
