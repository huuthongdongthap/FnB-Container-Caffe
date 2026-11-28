-- Rollback for 20261009_03_integration_boundary_contract.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_integration_sync_status;
DROP INDEX IF EXISTS idx_integration_sync_provider_entity;
DROP TABLE IF EXISTS integration_sync_logs;
