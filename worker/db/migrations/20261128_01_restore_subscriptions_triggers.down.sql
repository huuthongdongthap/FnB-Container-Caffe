-- Rollback for 20261128_01_restore_subscriptions_triggers.sql

DROP TRIGGER IF EXISTS set_next_billing_on_insert;
DROP TRIGGER IF EXISTS update_subscriptions_timestamp;
DROP INDEX IF EXISTS idx_subscriptions_next_billing;
