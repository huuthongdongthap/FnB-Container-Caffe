-- Rollback runtime schema prerequisites introduced by 20261204_01.
-- Tables already owned by earlier migrations (waitlist, inventory_mutation_guards,
-- customer_favorites, review_helpful_votes) are preserved to prevent live data loss.
-- Audit immutability triggers belong to earlier migrations and must survive rollback.

-- Preflight guard: preserve pre-existing audit immutability triggers owned by earlier migrations.
-- If any immutability trigger is missing (removed by this or another migration), fail closed.
CREATE TABLE IF NOT EXISTS _audit_trigger_survival_guard (
  ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT audit_triggers_survive_rollback CHECK (ok = 1)
);
INSERT INTO _audit_trigger_survival_guard
SELECT CASE WHEN
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='trg_audit_logs_no_update') AND
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='trg_audit_logs_no_delete') AND
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='trg_saas_audit_logs_no_update') AND
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='trg_saas_audit_logs_no_delete')
THEN 1 ELSE 0 END;

-- Preflight guard: never drop subscription triggers owned by schema.sql or earlier migrations.
-- These triggers exist independently of this migration and must survive rollback.
CREATE TABLE IF NOT EXISTS _subscription_trigger_survival_guard (
  ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT subscription_triggers_survive_rollback CHECK (ok = 1)
);
INSERT INTO _subscription_trigger_survival_guard
SELECT CASE WHEN
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='update_subscriptions_timestamp') AND
  EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='set_next_billing_on_insert')
THEN 1 ELSE 0 END;

-- Audit immutability belongs to the earlier audit migration and must survive rollback.
-- Never drop trg_audit_logs_no_update, trg_audit_logs_no_delete, trg_saas_audit_logs_no_update,
-- or trg_saas_audit_logs_no_delete here — they are owned by migration 20261127_02.
-- Subscription triggers belong to schema.sql and are created independently; never drop them here.
DROP TRIGGER IF EXISTS trg_subscriptions_update;
DROP TRIGGER IF EXISTS trg_subscriptions_next_billing;
-- Audit immutability belongs to the earlier audit migration and must survive rollback.
-- Never drop trg_audit_logs_no_update, trg_audit_logs_no_delete, trg_saas_audit_logs_no_update,
-- or trg_saas_audit_logs_no_delete here — they are owned by migration 20261127_02.

DROP INDEX IF EXISTS idx_review_helpful_votes_review;
DROP INDEX IF EXISTS idx_customer_favorites_lookup;
DROP INDEX IF EXISTS idx_po_tenant_number;
DROP INDEX IF EXISTS idx_inventory_items_tenant_sku;
DROP INDEX IF EXISTS idx_ingredients_tenant_sku;
DROP INDEX IF EXISTS idx_stock_movements_receipt_key_uniq;
DROP INDEX IF EXISTS idx_stock_movements_order_dedup;
DROP INDEX IF EXISTS idx_subscriptions_next_billing;
DROP INDEX IF EXISTS idx_waitlist_tenant_status;
DROP INDEX IF EXISTS idx_reservations_customer_id;

ALTER TABLE reviews DROP COLUMN helpful_count;
ALTER TABLE stock_movements DROP COLUMN receipt_key;
ALTER TABLE stock_movements DROP COLUMN unit_cost;
ALTER TABLE reservations DROP COLUMN customer_id;
