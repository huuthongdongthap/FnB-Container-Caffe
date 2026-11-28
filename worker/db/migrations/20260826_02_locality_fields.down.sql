-- Rollback for 20260826_02_locality_fields.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
ALTER TABLE menu_items DROP COLUMN ingredient_source;
ALTER TABLE menu_items DROP COLUMN is_local_specialty;
ALTER TABLE categories DROP COLUMN display_name_en;
ALTER TABLE categories DROP COLUMN display_name_vi;
ALTER TABLE orders DROP COLUMN location_id;
ALTER TABLE orders DROP COLUMN locale;
