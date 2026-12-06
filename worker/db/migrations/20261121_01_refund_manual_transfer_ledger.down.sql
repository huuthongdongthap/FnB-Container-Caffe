-- Rollback for 20261121_01_refund_manual_transfer_ledger.sql
-- Operators rolling back financial ledger tables in production should export rows or
-- capture a D1 Time Travel bookmark first.
DROP INDEX IF EXISTS idx_refund_loyalty_order;
DROP INDEX IF EXISTS idx_refund_transfers_payment;
DROP TABLE IF EXISTS refund_mutation_guards;
DROP TABLE IF EXISTS refund_loyalty_work;
DROP TABLE IF EXISTS refund_tenant_readiness;
DROP TABLE IF EXISTS payment_refund_transfers;
