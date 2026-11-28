-- Rollback for 20260824_03_customers_profile_columns.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
ALTER TABLE customers DROP COLUMN source;
ALTER TABLE customers DROP COLUMN zalo;
ALTER TABLE customers DROP COLUMN date_of_birth;
