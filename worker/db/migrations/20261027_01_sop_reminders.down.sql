-- Rollback for 20261027_01_sop_reminders.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_sop_reminders_open;
DROP INDEX IF EXISTS idx_sop_reminders_run;
DROP INDEX IF EXISTS idx_sop_reminders_dedup;
DROP TABLE IF EXISTS sop_reminders;
