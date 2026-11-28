-- Rollback for 20261029_05_catalog_modifiers_kds_stations_and_table_cutover.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_table_qr_slug;
