-- Rollback for 20260706_11_push_staff_fixed.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_push_subscriptions_endpoint;
DROP INDEX IF EXISTS idx_push_subscriptions_customer;
DROP INDEX IF EXISTS idx_push_subscriptions_role;
DROP TABLE IF EXISTS push_subscriptions;
