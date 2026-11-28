-- Rollback for 20260818_01_email_verifications.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_email_verifications_code;
DROP INDEX IF EXISTS idx_email_verifications_email;
DROP TABLE IF EXISTS email_verifications;
