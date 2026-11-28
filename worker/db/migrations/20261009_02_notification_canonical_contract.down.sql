-- Rollback for 20261009_02_notification_canonical_contract.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_notification_audit_correlation;
DROP INDEX IF EXISTS idx_notification_audit_idempotency;
ALTER TABLE notification_audit_log DROP COLUMN provider;
ALTER TABLE notification_audit_log DROP COLUMN correlation_id;
ALTER TABLE notification_audit_log DROP COLUMN idempotency_key;
ALTER TABLE notification_audit_log DROP COLUMN event_id;
