-- Rollback for 20260706_01_qr_table_ordering.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_table_qr_codes_slug;
DROP TABLE IF EXISTS table_qr_codes;
