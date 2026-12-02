-- Rollback for 20261124_02_tenant_scoped_unique_keys.sql
-- Restores pre-20261124_02 global UNIQUE(email)/UNIQUE(phone) on customers without
-- losing rows or breaking foreign keys under D1's transactional PRAGMA foreign_keys = ON.

-- Snapshot and empty all 14 child tables referencing customers (leaf-first)
DROP TABLE IF EXISTS _skip_birthday_redemptions_data;
CREATE TABLE IF NOT EXISTS _skip_birthday_redemptions_data AS SELECT * FROM birthday_redemptions;
DROP TABLE IF EXISTS _skip_cashback_transactions_data;
CREATE TABLE IF NOT EXISTS _skip_cashback_transactions_data AS SELECT * FROM cashback_transactions;
DROP TABLE IF EXISTS _skip_cashback_wallets_data;
CREATE TABLE IF NOT EXISTS _skip_cashback_wallets_data AS SELECT * FROM cashback_wallets;
DROP TABLE IF EXISTS _skip_campaign_logs_data;
CREATE TABLE IF NOT EXISTS _skip_campaign_logs_data AS SELECT * FROM campaign_logs;
DROP TABLE IF EXISTS _skip_checkins_data;
CREATE TABLE IF NOT EXISTS _skip_checkins_data AS SELECT * FROM checkins;
DROP TABLE IF EXISTS _skip_consents_data;
CREATE TABLE IF NOT EXISTS _skip_consents_data AS SELECT * FROM consents;
DROP TABLE IF EXISTS _skip_customer_events_data;
CREATE TABLE IF NOT EXISTS _skip_customer_events_data AS SELECT * FROM customer_events;
DROP TABLE IF EXISTS _skip_customer_identities_data;
CREATE TABLE IF NOT EXISTS _skip_customer_identities_data AS SELECT * FROM customer_identities;
DROP TABLE IF EXISTS _skip_loyalty_point_logs_data;
CREATE TABLE IF NOT EXISTS _skip_loyalty_point_logs_data AS SELECT * FROM loyalty_point_logs;
DROP TABLE IF EXISTS _skip_notification_audit_log_data;
CREATE TABLE IF NOT EXISTS _skip_notification_audit_log_data AS SELECT * FROM notification_audit_log;
DROP TABLE IF EXISTS _skip_referral_codes_data;
CREATE TABLE IF NOT EXISTS _skip_referral_codes_data AS SELECT * FROM referral_codes;
DROP TABLE IF EXISTS _skip_referrals_data;
CREATE TABLE IF NOT EXISTS _skip_referrals_data AS SELECT * FROM referrals;
DROP TABLE IF EXISTS _skip_user_rewards_data;
CREATE TABLE IF NOT EXISTS _skip_user_rewards_data AS SELECT * FROM user_rewards;
DROP TABLE IF EXISTS _skip_visits_data;
CREATE TABLE IF NOT EXISTS _skip_visits_data AS SELECT * FROM visits;

DELETE FROM birthday_redemptions;
DELETE FROM campaign_logs;
DELETE FROM cashback_transactions;
DELETE FROM cashback_wallets;
DELETE FROM checkins;
DELETE FROM consents;
DELETE FROM customer_events;
DELETE FROM customer_identities;
DELETE FROM loyalty_point_logs;
DELETE FROM notification_audit_log;
DELETE FROM referral_codes;
DELETE FROM referrals;
DELETE FROM user_rewards;
DELETE FROM visits;

DROP TRIGGER IF EXISTS update_customers_timestamp;
DROP INDEX IF EXISTS idx_customers_phone;
DROP INDEX IF EXISTS idx_customers_tier;
DROP INDEX IF EXISTS idx_customers_loyalty_tier;
DROP INDEX IF EXISTS idx_customers_email;
DROP INDEX IF EXISTS idx_customers_tenant;
DROP INDEX IF EXISTS idx_customers_erpnext_id;
DROP INDEX IF EXISTS idx_customers_sync_status;

DROP TABLE IF EXISTS _rb_customers;
CREATE TABLE IF NOT EXISTS _rb_customers (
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
  UNIQUE(email),
  UNIQUE(phone)
);

INSERT INTO _rb_customers (
  id, tenant_id, email, name, phone, tier, loyalty_points, lifetime_points, loyalty_tier,
  total_spent, total_orders, date_of_birth, birthday, notes, zalo, source, capture_source,
  marketing_consent, consent_marketing, consent_analytics, consent_timestamp, verified_at,
  first_visit_at, last_visit_at, referral_code, referred_by, created_at, updated_at,
  signup_bonus_claimed, last_expiry_warning_at, cashback_balance, visit_count, last_ip,
  tax_id, erpnext_id, sync_status, erpnext_last_synced, auth_version, anonymized_at
)
SELECT
  id,
  tenant_id,
  CASE WHEN email IS NULL OR ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN email
    ELSE email || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  name,
  CASE WHEN phone IS NULL OR ROW_NUMBER() OVER (PARTITION BY phone ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN phone
    ELSE phone || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY phone ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  tier, loyalty_points, lifetime_points, loyalty_tier,
  total_spent, total_orders, date_of_birth, birthday, notes, zalo, source, capture_source,
  marketing_consent, consent_marketing, consent_analytics, consent_timestamp, verified_at,
  first_visit_at, last_visit_at, referral_code, referred_by, created_at, updated_at,
  signup_bonus_claimed, last_expiry_warning_at, cashback_balance, visit_count, last_ip,
  tax_id, erpnext_id, sync_status, erpnext_last_synced, auth_version, anonymized_at
FROM customers;

DROP TABLE IF EXISTS customers;
ALTER TABLE _rb_customers RENAME TO customers;

-- Restore all 14 child tables parent-first
INSERT INTO birthday_redemptions SELECT * FROM _skip_birthday_redemptions_data;
INSERT INTO campaign_logs SELECT * FROM _skip_campaign_logs_data;
INSERT INTO cashback_wallets SELECT * FROM _skip_cashback_wallets_data;
INSERT INTO cashback_transactions SELECT * FROM _skip_cashback_transactions_data;
INSERT INTO checkins SELECT * FROM _skip_checkins_data;
INSERT INTO consents SELECT * FROM _skip_consents_data;
INSERT INTO customer_events SELECT * FROM _skip_customer_events_data;
INSERT INTO customer_identities SELECT * FROM _skip_customer_identities_data;
INSERT INTO loyalty_point_logs SELECT * FROM _skip_loyalty_point_logs_data;
INSERT INTO notification_audit_log SELECT * FROM _skip_notification_audit_log_data;
INSERT INTO referral_codes SELECT * FROM _skip_referral_codes_data;
INSERT INTO referrals SELECT * FROM _skip_referrals_data;
INSERT INTO user_rewards SELECT * FROM _skip_user_rewards_data;
INSERT INTO visits SELECT * FROM _skip_visits_data;

DROP TABLE IF EXISTS _skip_birthday_redemptions_data;
DROP TABLE IF EXISTS _skip_campaign_logs_data;
DROP TABLE IF EXISTS _skip_cashback_transactions_data;
DROP TABLE IF EXISTS _skip_cashback_wallets_data;
DROP TABLE IF EXISTS _skip_checkins_data;
DROP TABLE IF EXISTS _skip_consents_data;
DROP TABLE IF EXISTS _skip_customer_events_data;
DROP TABLE IF EXISTS _skip_customer_identities_data;
DROP TABLE IF EXISTS _skip_loyalty_point_logs_data;
DROP TABLE IF EXISTS _skip_notification_audit_log_data;
DROP TABLE IF EXISTS _skip_referral_codes_data;
DROP TABLE IF EXISTS _skip_referrals_data;
DROP TABLE IF EXISTS _skip_user_rewards_data;
DROP TABLE IF EXISTS _skip_visits_data;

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
