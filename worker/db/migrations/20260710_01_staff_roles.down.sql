-- Rollback for 20260710_01_staff_roles.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_staff_devices_staff;
DROP INDEX IF EXISTS idx_staff_devices_token;
DROP TABLE IF EXISTS staff_devices;
