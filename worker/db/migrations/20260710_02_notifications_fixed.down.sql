-- Rollback for 20260710_02_notifications_fixed.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_notifications_created;
DROP INDEX IF EXISTS idx_notifications_user;
DROP TABLE IF EXISTS push_subscriptions_new;
DROP TABLE IF EXISTS notifications;
