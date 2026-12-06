-- Rollback for 20261007_02_catalog_modifiers_contract.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_pm_groups_prod_grp;
DROP INDEX IF EXISTS idx_mod_choices_group_avail;
ALTER TABLE modifier_choices DROP COLUMN is_available;
ALTER TABLE modifier_groups DROP COLUMN is_active;
