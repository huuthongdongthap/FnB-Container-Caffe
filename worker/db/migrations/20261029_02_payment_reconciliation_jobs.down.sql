-- Rollback for 20261029_02_payment_reconciliation_jobs.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_payment_reconcile_due;
DROP TABLE IF EXISTS payment_reconciliation_jobs;
