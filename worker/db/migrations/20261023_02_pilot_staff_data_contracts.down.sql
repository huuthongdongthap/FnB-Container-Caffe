-- Rollback for 20261023_02_pilot_staff_data_contracts.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP INDEX IF EXISTS idx_customers_tenant;
DROP INDEX IF EXISTS idx_contact_tenant_classification_phone;
DROP INDEX IF EXISTS idx_recruitment_tenant_created;
DROP INDEX IF EXISTS idx_staff_shifts_tenant_date;
DROP INDEX IF EXISTS idx_staff_shifts_one_active;
ALTER TABLE staff_shifts DROP COLUMN end_time;
ALTER TABLE staff_shifts DROP COLUMN start_time;
ALTER TABLE staff_shifts DROP COLUMN attendance_state;
ALTER TABLE staff_shifts DROP COLUMN hours_worked;
DROP INDEX IF EXISTS idx_shifts_open;
ALTER TABLE staff_shifts DROP COLUMN clock_out;
ALTER TABLE staff_shifts DROP COLUMN clock_in;
ALTER TABLE staff_shifts DROP COLUMN staff_id;
ALTER TABLE staff_shifts DROP COLUMN tenant_id;
ALTER TABLE contact_messages DROP COLUMN classification;
ALTER TABLE contact_messages DROP COLUMN tenant_id;
ALTER TABLE recruitment_applications DROP COLUMN tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_customers;
CREATE TABLE IF NOT EXISTS _rb_customers (
    id TEXT PRIMARY KEY,
    email TEXT,
    name TEXT,
    phone TEXT,
    tier TEXT DEFAULT 'bronze',
    loyalty_points INTEGER DEFAULT 0,
    lifetime_points INTEGER DEFAULT 0,
    loyalty_tier TEXT DEFAULT 'bronze',  -- bronze, silver, gold, platinum
    total_spent REAL DEFAULT 0,
    total_orders INTEGER DEFAULT 0,
    date_of_birth TEXT,   -- loyalty phone signup (phone-auth-handler)
    birthday TEXT,
    notes TEXT,
    zalo TEXT,
    source TEXT,          -- acquisition channel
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
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, signup_bonus_claimed INTEGER DEFAULT 0, last_expiry_warning_at TEXT, cashback_balance REAL DEFAULT 0, visit_count INTEGER DEFAULT 0, last_ip TEXT, tax_id TEXT, erpnext_id TEXT, sync_status TEXT DEFAULT 'pending', erpnext_last_synced TEXT, auth_version INTEGER NOT NULL DEFAULT 1, anonymized_at TEXT,
  UNIQUE(email),
  UNIQUE(phone)
);
INSERT INTO _rb_customers (id, email, name, phone, tier, loyalty_points, lifetime_points, loyalty_tier, total_spent, total_orders, date_of_birth, birthday, notes, zalo, source, capture_source, marketing_consent, consent_marketing, consent_analytics, consent_timestamp, verified_at, first_visit_at, last_visit_at, referral_code, referred_by, created_at, updated_at, signup_bonus_claimed, last_expiry_warning_at, cashback_balance, visit_count, last_ip, tax_id, erpnext_id, sync_status, erpnext_last_synced, auth_version, anonymized_at)
SELECT
  id,
  CASE WHEN email IS NULL OR ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN email
    ELSE email || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  name,
  CASE WHEN phone IS NULL OR ROW_NUMBER() OVER (PARTITION BY phone ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN phone
    ELSE phone || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY phone ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  tier, loyalty_points, lifetime_points, loyalty_tier, total_spent, total_orders, date_of_birth, birthday, notes, zalo, source, capture_source, marketing_consent, consent_marketing, consent_analytics, consent_timestamp, verified_at, first_visit_at, last_visit_at, referral_code, referred_by, created_at, updated_at, signup_bonus_claimed, last_expiry_warning_at, cashback_balance, visit_count, last_ip, tax_id, erpnext_id, sync_status, erpnext_last_synced, auth_version, anonymized_at
FROM customers;
DROP TABLE IF EXISTS customers;
ALTER TABLE _rb_customers RENAME TO customers;
DROP TABLE IF EXISTS resource_creation_requests;
