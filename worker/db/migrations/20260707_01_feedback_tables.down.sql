-- Rollback for 20260707_01_feedback_tables.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_feedback_rating;
DROP INDEX IF EXISTS idx_feedback_table_id;
DROP INDEX IF EXISTS idx_feedback_customer_id;
DROP INDEX IF EXISTS idx_feedback_order_id;
DROP TABLE IF EXISTS feedback;
