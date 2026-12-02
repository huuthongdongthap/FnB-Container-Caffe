-- Safe Rollback for 20261124_02_tenant_scoped_unique_keys.sql
-- Preserves all customer rows by staging data into a temporary table before swapping,
-- with PRAGMA foreign_keys handled cleanly around the table rebuild.
PRAGMA foreign_keys = OFF;

DROP TRIGGER IF EXISTS update_customers_timestamp;
DROP INDEX IF EXISTS idx_customers_phone;
DROP INDEX IF EXISTS idx_customers_tier;
DROP INDEX IF EXISTS idx_customers_loyalty_tier;
DROP INDEX IF EXISTS idx_customers_email;
DROP INDEX IF EXISTS idx_customers_tenant;
DROP INDEX IF EXISTS idx_customers_erpnext_id;
DROP INDEX IF EXISTS idx_customers_sync_status;

DROP TABLE IF EXISTS _rb_customers_staging;
CREATE TABLE IF NOT EXISTS _rb_customers_staging AS SELECT * FROM customers;

DROP TABLE IF EXISTS customers;
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  email TEXT,
  name TEXT,
  phone TEXT,
  tier TEXT DEFAULT 'bronze',
  loyalty_points INTEGER DEFAULT 0,
  lifetime_points INTEGER DEFAULT 0,
  loyalty_tier TEXT DEFAULT 'bronze',
  total_spent REAL DEFAULT 0,
  total_orders INTEGER DEFAULT 0,
  date_of_birth TEXT,
  birthday TEXT,
  notes TEXT,
  zalo TEXT,
  source TEXT,
  capture_source TEXT,
  marketing_consent INTEGER DEFAULT 0,
  consent_marketing INTEGER DEFAULT 0,
  consent_analytics INTEGER DEFAULT 0,
  consent_timestamp TEXT,
  verified_at TEXT,
  first_visit_at TEXT,
  last_visit_at TEXT,
  referral_code TEXT,
  referred_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  signup_bonus_claimed INTEGER DEFAULT 0,
  last_expiry_warning_at TEXT,
  cashback_balance REAL DEFAULT 0,
  visit_count INTEGER DEFAULT 0,
  last_ip TEXT,
  tax_id TEXT,
  erpnext_id TEXT,
  sync_status TEXT DEFAULT 'pending',
  erpnext_last_synced TEXT,
  auth_version INTEGER NOT NULL DEFAULT 1,
  anonymized_at TEXT,
  UNIQUE(tenant_id, email),
  UNIQUE(tenant_id, phone)
);

INSERT INTO customers SELECT * FROM _rb_customers_staging;
DROP TABLE IF EXISTS _rb_customers_staging;

CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);
CREATE INDEX IF NOT EXISTS idx_customers_loyalty_tier ON customers(loyalty_tier);
CREATE INDEX IF NOT EXISTS idx_customers_tenant ON customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customers_erpnext_id ON customers(erpnext_id);
CREATE INDEX IF NOT EXISTS idx_customers_sync_status ON customers(sync_status);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_tier ON customers(tier);

CREATE TRIGGER IF NOT EXISTS update_customers_timestamp
AFTER UPDATE ON customers
BEGIN
    UPDATE customers SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

PRAGMA foreign_keys = ON;
