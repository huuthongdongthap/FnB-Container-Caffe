-- Rollback for 20261124_02_tenant_scoped_unique_keys.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TRIGGER IF EXISTS update_customers_timestamp;
DROP INDEX IF EXISTS idx_customers_phone;
DROP INDEX IF EXISTS idx_customers_loyalty_tier;
DROP INDEX IF EXISTS idx_customers_email;
DROP TABLE IF EXISTS customers;
