-- Rollback for 20261009_01_audit_trail_canonical_contract.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_audit_operating_unit;
DROP INDEX IF EXISTS idx_audit_tenant;
DROP INDEX IF EXISTS idx_audit_correlation;
ALTER TABLE audit_logs DROP COLUMN correlation_id;
ALTER TABLE audit_logs DROP COLUMN status;
ALTER TABLE audit_logs DROP COLUMN tenant_id;
ALTER TABLE audit_logs DROP COLUMN operating_unit_id;
