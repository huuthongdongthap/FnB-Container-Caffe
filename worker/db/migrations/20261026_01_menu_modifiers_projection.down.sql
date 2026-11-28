-- Rollback for 20261026_01_menu_modifiers_projection.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_menu_modifiers_group;
DROP TABLE IF EXISTS menu_modifiers;
