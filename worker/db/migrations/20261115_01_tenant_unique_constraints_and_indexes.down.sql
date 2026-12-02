-- =============================================================================
-- Rollback: 20261115_01_tenant_unique_constraints_and_indexes.down.sql
-- Purpose: Reverse additive tables, columns, and indexes from 20261115_01.
-- =============================================================================

DROP INDEX IF EXISTS idx_orders_tenant_session;
DROP INDEX IF EXISTS idx_table_sessions_tenant_status;
DROP INDEX IF EXISTS idx_users_phone;
DROP INDEX IF EXISTS idx_shifts_staff;
DROP INDEX IF EXISTS idx_shifts_open;
DROP INDEX IF EXISTS idx_promo_tenant;
DROP INDEX IF EXISTS idx_promo_active;
DROP INDEX IF EXISTS idx_payments_transaction_id;
DROP INDEX IF EXISTS idx_payments_order;
DROP INDEX IF EXISTS idx_orders_table;
DROP INDEX IF EXISTS idx_orders_created;
DROP INDEX IF EXISTS idx_cafe_tables_zone;
DROP INDEX IF EXISTS idx_cafe_tables_status;
DROP INDEX IF EXISTS idx_waste_log_tenant_order;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_order;
DROP INDEX IF EXISTS idx_consents_tenant_cust_channel;
DROP INDEX IF EXISTS idx_loyalty_logs_tenant_cust;
DROP INDEX IF EXISTS idx_loyalty_tx_tenant_cust;
DROP INDEX IF EXISTS idx_stock_movements_tenant_ing;
DROP INDEX IF EXISTS idx_inv_tx_tenant_ref;
DROP INDEX IF EXISTS idx_payments_tenant_order_status;
DROP INDEX IF EXISTS idx_otp_challenges_tenant_phone;
DROP INDEX IF EXISTS idx_staff_devices_tenant_staff;
DROP INDEX IF EXISTS idx_reservations_active_v1_slot;
DROP INDEX IF EXISTS idx_reservations_active_slot;
DROP INDEX IF EXISTS idx_inv_tx_order_item_dedup;
DROP INDEX IF EXISTS idx_loyalty_tx_idempotency_uniq;
DROP INDEX IF EXISTS idx_promotion_usages_idempotency_uniq;
DROP INDEX IF EXISTS idx_payments_provider_ref_uniq;

DROP INDEX IF EXISTS idx_table_sessions_tenant_id;
ALTER TABLE table_sessions DROP COLUMN tenant_id;
ALTER TABLE sessions DROP COLUMN revoked_at;
DROP INDEX IF EXISTS idx_sessions_tenant_id;
ALTER TABLE sessions DROP COLUMN tenant_id;
ALTER TABLE orders DROP COLUMN session_id;
ALTER TABLE orders DROP COLUMN guest_token_hash;
ALTER TABLE customers DROP COLUMN anonymized_at;
ALTER TABLE customers DROP COLUMN auth_version;
ALTER TABLE consents DROP COLUMN channel;
DROP INDEX IF EXISTS idx_consents_tenant_id;
ALTER TABLE consents DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_id;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_local;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_erpnext;
DROP TABLE IF EXISTS _rb_erpnext_mappings;
CREATE TABLE IF NOT EXISTS _rb_erpnext_mappings (
  id TEXT PRIMARY KEY,
  local_type TEXT NOT NULL,
  local_id TEXT NOT NULL,
  erpnext_id TEXT,
  erpnext_model TEXT,
  sync_status TEXT DEFAULT 'pending',
  attempts INTEGER DEFAULT 0,
  last_synced_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  error_message TEXT,
  updated_at TEXT,
  aura_order_id TEXT,
  erpnext_invoice_id TEXT
);
INSERT OR IGNORE INTO _rb_erpnext_mappings (id, local_type, local_id, erpnext_id, erpnext_model, sync_status, attempts, last_synced_at, created_at, error_message, updated_at, aura_order_id, erpnext_invoice_id)
SELECT id, local_type, local_id, erpnext_id, erpnext_model, sync_status, attempts, last_synced_at, created_at, error_message, updated_at, aura_order_id, erpnext_invoice_id
FROM erpnext_mappings;
DROP TABLE IF EXISTS erpnext_mappings;
ALTER TABLE _rb_erpnext_mappings RENAME TO erpnext_mappings;
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_local ON erpnext_mappings(local_type, local_id);
ALTER TABLE waste_log DROP COLUMN item_id;
ALTER TABLE waste_log DROP COLUMN order_id;
ALTER TABLE waste_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_stock_movements_tenant_id;
DROP INDEX IF EXISTS idx_stock_movements_order_consumption_dedup;
DROP INDEX IF EXISTS idx_stock_movements_order_dedup;
DROP INDEX IF EXISTS idx_stock_movements_receipt_key_uniq;
ALTER TABLE stock_movements DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_inventory_transactions_tenant_id;
ALTER TABLE inventory_transactions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_loyalty_point_logs_tenant_id;
ALTER TABLE loyalty_point_logs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_loyalty_transactions_tenant_id;
ALTER TABLE loyalty_transactions DROP COLUMN tenant_id;
ALTER TABLE payments DROP COLUMN provider_reference;
DROP INDEX IF EXISTS idx_staff_devices_tenant_id;
ALTER TABLE staff_devices DROP COLUMN tenant_id;

DROP TABLE IF EXISTS otp_challenges;
DROP TABLE IF EXISTS schema_migrations;
