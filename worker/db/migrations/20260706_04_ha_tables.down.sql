-- Rollback for 20260706_04_ha_tables.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_ha_automation_time;
DROP INDEX IF EXISTS idx_ha_entity_id;
DROP TABLE IF EXISTS ha_automation_log;
DROP TABLE IF EXISTS ha_device_states;
