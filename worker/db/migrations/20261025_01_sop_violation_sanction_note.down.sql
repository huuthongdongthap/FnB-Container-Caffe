-- Rollback for 20261025_01_sop_violation_sanction_note.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
ALTER TABLE sop_violations DROP COLUMN sanction_note;
