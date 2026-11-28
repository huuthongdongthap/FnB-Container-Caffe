-- Rollback for 20260820_04_menu_modifiers.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TRIGGER IF EXISTS update_hh_ts;
DROP TRIGGER IF EXISTS update_mod_groups_ts;
DROP INDEX IF EXISTS idx_hh_day;
DROP INDEX IF EXISTS idx_pm_groups_product;
DROP INDEX IF EXISTS idx_mod_choices_group;
DROP TABLE IF EXISTS happy_hour_windows;
DROP TABLE IF EXISTS product_modifier_groups;
DROP TABLE IF EXISTS modifier_choices;
DROP TABLE IF EXISTS modifier_groups;
