-- =============================================================================
-- Rollback: 20261202_01_remaining_tenant_scoped_uniques.down.sql
-- Purpose:
--   Reverse the 12 tenant-scoped unique/PK table rebuilds and index updates
--   from 20261202_01 safely under D1's transactional PRAGMA foreign_keys = ON,
--   disambiguating cross-tenant duplicate keys with ROW_NUMBER() suffixes so
--   no rows are lost and no FK references dangle.
-- =============================================================================

-- 12. staff_login_identities: revert to PRIMARY KEY (email)
DROP INDEX IF EXISTS idx_staff_login_identities_tenant_id;
DROP TABLE IF EXISTS _rb_staff_login_identities;
CREATE TABLE IF NOT EXISTS _rb_staff_login_identities (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  email TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_staff_login_identities (tenant_id, email, staff_id, created_at, updated_at)
SELECT
  tenant_id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, staff_id) = 1
    THEN email
    ELSE email || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, staff_id)
  END,
  staff_id,
  created_at,
  updated_at
FROM staff_login_identities;
DROP TABLE IF EXISTS staff_login_identities;
ALTER TABLE _rb_staff_login_identities RENAME TO staff_login_identities;
CREATE INDEX IF NOT EXISTS idx_staff_login_identities_tenant_id ON staff_login_identities(tenant_id);

-- 11. email_verifications: remove tenant_id and revert to email TEXT PRIMARY KEY
DROP INDEX IF EXISTS idx_email_verifications_tenant_email;
DROP TABLE IF EXISTS _rb_email_verifications;
CREATE TABLE IF NOT EXISTS _rb_email_verifications (
  id TEXT,
  user_id TEXT,
  email TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  token TEXT,
  type TEXT DEFAULT 'verify',
  expires_at TEXT NOT NULL,
  verified INTEGER DEFAULT 0,
  used INTEGER DEFAULT 0,
  verified_at TEXT,
  attempts INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_email_verifications (id, user_id, email, code, token, type, expires_at, verified, used, verified_at, attempts, created_at)
SELECT
  id,
  user_id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, created_at DESC, type) = 1
    THEN email
    ELSE email || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, created_at DESC, type)
  END,
  code,
  token,
  type,
  expires_at,
  verified,
  used,
  verified_at,
  attempts,
  created_at
FROM email_verifications;
DROP TABLE IF EXISTS email_verifications;
ALTER TABLE _rb_email_verifications RENAME TO email_verifications;
CREATE INDEX IF NOT EXISTS idx_email_verifications_id ON email_verifications(id);
CREATE INDEX IF NOT EXISTS idx_email_verifications_email ON email_verifications(email);
CREATE INDEX IF NOT EXISTS idx_email_verifications_code ON email_verifications(email, code);
CREATE INDEX IF NOT EXISTS idx_email_verifications_token ON email_verifications(token, type);

-- 10. payments: revert idx_payments_txn_unique to (transaction_id)
DROP INDEX IF EXISTS idx_payments_txn_unique;
UPDATE payments
SET transaction_id = transaction_id || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || id
WHERE transaction_id IS NOT NULL AND transaction_id != ''
  AND id IN (
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY transaction_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, created_at, id) AS rn
      FROM payments
      WHERE transaction_id IS NOT NULL AND transaction_id != ''
    ) WHERE rn > 1
  );
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_txn_unique
ON payments(transaction_id) WHERE transaction_id != '';

-- 9. referral_codes: revert to UNIQUE(customer_id) and UNIQUE(code)
DROP TABLE IF EXISTS _rb_referral_codes;
CREATE TABLE IF NOT EXISTS _rb_referral_codes (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL UNIQUE,
    code TEXT NOT NULL UNIQUE,
    times_used INTEGER DEFAULT 0,
    uses_count INTEGER DEFAULT 0,
    max_uses INTEGER DEFAULT 50,
    total_points_earned INTEGER DEFAULT 0,
    total_cashback_earned_vnd INTEGER DEFAULT 0,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
);
INSERT INTO _rb_referral_codes (id, customer_id, code, times_used, uses_count, max_uses, total_points_earned, total_cashback_earned_vnd, tenant_id, created_at)
SELECT
    id,
    customer_id,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN code
      ELSE code || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    times_used,
    uses_count,
    max_uses,
    total_points_earned,
    total_cashback_earned_vnd,
    tenant_id,
    created_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS cust_rn
  FROM referral_codes
) WHERE cust_rn = 1;
DROP TABLE IF EXISTS referral_codes;
ALTER TABLE _rb_referral_codes RENAME TO referral_codes;
CREATE INDEX IF NOT EXISTS idx_referral_codes_code ON referral_codes(code);
CREATE INDEX IF NOT EXISTS idx_referral_codes_customer ON referral_codes(customer_id);

-- 8. ha_device_states: revert to entity_id TEXT NOT NULL UNIQUE
DROP TABLE IF EXISTS _rb_ha_device_states;
CREATE TABLE IF NOT EXISTS _rb_ha_device_states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  attributes TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  last_changed TEXT DEFAULT (datetime('now')),
  last_updated TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_ha_device_states (id, entity_id, state, attributes, tenant_id, last_changed, last_updated)
SELECT
  id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN entity_id
    ELSE entity_id || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  state,
  attributes,
  tenant_id,
  last_changed,
  last_updated
FROM ha_device_states;
DROP TABLE IF EXISTS ha_device_states;
ALTER TABLE _rb_ha_device_states RENAME TO ha_device_states;

-- 7. table_qr_codes: revert to UNIQUE(table_id) and UNIQUE(slug)
DROP INDEX IF EXISTS idx_table_qr_codes_tenant_id;
DROP TABLE IF EXISTS _rb_table_qr_codes;
CREATE TABLE IF NOT EXISTS _rb_table_qr_codes (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_table_qr_codes (tenant_id, id, table_id, slug, created_at, updated_at)
SELECT
  tenant_id,
  id,
  table_id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN slug
    ELSE slug || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  created_at,
  updated_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY table_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS tbl_rn
  FROM table_qr_codes
) WHERE tbl_rn = 1;
DROP TABLE IF EXISTS table_qr_codes;
ALTER TABLE _rb_table_qr_codes RENAME TO table_qr_codes;
CREATE INDEX IF NOT EXISTS idx_table_qr_codes_tenant_id ON table_qr_codes(tenant_id);

-- 6. loyalty_accounts: revert to customer_id TEXT NOT NULL UNIQUE
DROP INDEX IF EXISTS idx_loyalty_accounts_tenant_id;
DROP TABLE IF EXISTS _rb_loyalty_accounts;
CREATE TABLE IF NOT EXISTS _rb_loyalty_accounts (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL UNIQUE,
  current_points INTEGER NOT NULL DEFAULT 0,
  points_balance INTEGER DEFAULT 0,
  lifetime_points INTEGER DEFAULT 0,
  tier TEXT DEFAULT 'bronze',
  tier_expires_at TEXT,
  streak_days INTEGER DEFAULT 0,
  last_checkin_date TEXT,
  order_count INTEGER DEFAULT 0,
  total_spent REAL DEFAULT 0,
  total_orders INTEGER DEFAULT 0,
  referral_code TEXT,
  referred_by TEXT,
  last_activity_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_loyalty_accounts (tenant_id, id, customer_id, current_points, points_balance, lifetime_points, tier, tier_expires_at, streak_days, last_checkin_date, order_count, total_spent, total_orders, referral_code, referred_by, last_activity_at, created_at, updated_at)
SELECT tenant_id, id, customer_id, current_points, points_balance, lifetime_points, tier, tier_expires_at, streak_days, last_checkin_date, order_count, total_spent, total_orders, referral_code, referred_by, last_activity_at, created_at, updated_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS cust_rn
  FROM loyalty_accounts
) WHERE cust_rn = 1;
DROP TABLE IF EXISTS loyalty_accounts;
ALTER TABLE _rb_loyalty_accounts RENAME TO loyalty_accounts;
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_customer ON loyalty_accounts(customer_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_tenant_id ON loyalty_accounts(tenant_id);

-- 5. checkins: revert idx_checkins_customer_date to (customer_id, checkin_date) while keeping tenant_id owned by 20261029_11
DROP INDEX IF EXISTS idx_checkins_customer_date;
UPDATE checkins
SET checkin_date = checkin_date || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || id
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY customer_id, checkin_date ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, created_at, id) AS rn
    FROM checkins
  ) WHERE rn > 1
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_customer_date ON checkins(customer_id, checkin_date);
CREATE INDEX IF NOT EXISTS idx_checkins_date ON checkins(checkin_date);

-- 4. bonus_campaigns: revert to UNIQUE(code)
DROP TABLE IF EXISTS _rb_bonus_campaigns;
CREATE TABLE IF NOT EXISTS _rb_bonus_campaigns (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  type TEXT NOT NULL DEFAULT 'grand_opening',
  signup_bonus_vnd INTEGER NOT NULL DEFAULT 50000,
  signup_bonus_cap INTEGER NOT NULL DEFAULT 100,
  signup_bonus_claimed INTEGER NOT NULL DEFAULT 0,
  refer_bonus_vnd INTEGER NOT NULL DEFAULT 10000,
  max_cap_per_customer_vnd INTEGER NOT NULL DEFAULT 50000,
  cashback_multiplier REAL NOT NULL DEFAULT 1,
  min_order_for_bonus INTEGER NOT NULL DEFAULT 0,
  start_date TEXT,
  end_date TEXT,
  starts_at TEXT,
  ends_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  auto_upgrade_tier TEXT,
  auto_upgrade_min_spend INTEGER DEFAULT 0
);
INSERT INTO _rb_bonus_campaigns (id, code, name, description, type, signup_bonus_vnd, signup_bonus_cap, signup_bonus_claimed, refer_bonus_vnd, max_cap_per_customer_vnd, cashback_multiplier, min_order_for_bonus, start_date, end_date, starts_at, ends_at, active, is_active, tenant_id, created_at, auto_upgrade_tier, auto_upgrade_min_spend)
SELECT
  id,
  CASE WHEN code IS NULL OR ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN code
    ELSE code || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  name, description, type, signup_bonus_vnd, signup_bonus_cap, signup_bonus_claimed, refer_bonus_vnd, max_cap_per_customer_vnd, cashback_multiplier, min_order_for_bonus, start_date, end_date, starts_at, ends_at, active, is_active, tenant_id, created_at, auto_upgrade_tier, auto_upgrade_min_spend
FROM bonus_campaigns;
DROP TABLE IF EXISTS bonus_campaigns;
ALTER TABLE _rb_bonus_campaigns RENAME TO bonus_campaigns;

-- 3. loyalty_tiers: revert to tier_name TEXT PRIMARY KEY
DROP INDEX IF EXISTS idx_loyalty_tiers_tenant_id;
DROP TABLE IF EXISTS _rb_loyalty_tiers;
CREATE TABLE IF NOT EXISTS _rb_loyalty_tiers (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    tier_name TEXT PRIMARY KEY,
    min_points INTEGER NOT NULL,
    cashback_rate REAL NOT NULL DEFAULT 0.02,
    point_multiplier REAL NOT NULL DEFAULT 1.0,
    birthday_discount INTEGER DEFAULT 0,
    display_name_vi TEXT,
    min_spent_vnd INTEGER DEFAULT 0,
    max_spent_vnd INTEGER,
    expiry_days INTEGER,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    points_multiplier REAL DEFAULT 1.0,
    perks TEXT DEFAULT '[]',
    color TEXT DEFAULT '#CD7F32',
    updated_at TEXT
);
INSERT INTO _rb_loyalty_tiers (tenant_id, tier_name, min_points, cashback_rate, point_multiplier, birthday_discount, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, points_multiplier, perks, color, updated_at)
SELECT
    tenant_id,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY tier_name ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id) = 1
      THEN tier_name
      ELSE tier_name || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY tier_name ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id)
    END,
    min_points, cashback_rate, point_multiplier, birthday_discount, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, points_multiplier, perks, color, updated_at
FROM loyalty_tiers;
DROP TABLE IF EXISTS loyalty_tiers;
ALTER TABLE _rb_loyalty_tiers RENAME TO loyalty_tiers;
CREATE INDEX IF NOT EXISTS idx_loyalty_tiers_tenant_id ON loyalty_tiers(tenant_id);

-- 1 & 2. Snapshot and empty FK children of categories & cafe_tables before swapping parents
DROP TABLE IF EXISTS _skip_payment_reconciliation_jobs_data;
CREATE TABLE IF NOT EXISTS _skip_payment_reconciliation_jobs_data AS SELECT * FROM payment_reconciliation_jobs;
DROP TABLE IF EXISTS _skip_payments_data;
CREATE TABLE IF NOT EXISTS _skip_payments_data AS SELECT * FROM payments;
DROP TABLE IF EXISTS _skip_order_items_data;
CREATE TABLE IF NOT EXISTS _skip_order_items_data AS SELECT * FROM order_items;
DROP TABLE IF EXISTS _skip_reservations_data;
CREATE TABLE IF NOT EXISTS _skip_reservations_data AS SELECT * FROM reservations;
DROP TABLE IF EXISTS _skip_orders_data;
CREATE TABLE IF NOT EXISTS _skip_orders_data AS SELECT * FROM orders;
DROP TABLE IF EXISTS _skip_products_data;
CREATE TABLE IF NOT EXISTS _skip_products_data AS SELECT * FROM products;

DELETE FROM payment_reconciliation_jobs;
DELETE FROM payments;
DELETE FROM order_items;
DELETE FROM reservations;
DELETE FROM orders;
DELETE FROM products;

-- 2. cafe_tables: revert to table_number TEXT UNIQUE NOT NULL
DROP TABLE IF EXISTS _rb_cafe_tables;
CREATE TABLE IF NOT EXISTS _rb_cafe_tables (
    id                 TEXT PRIMARY KEY,
    table_number       TEXT UNIQUE NOT NULL,
    code               TEXT,
    name               TEXT,
    capacity           INTEGER NOT NULL,
    min_capacity       INTEGER DEFAULT 1,
    zone               TEXT NOT NULL,
    zone_id            TEXT,
    shape              TEXT DEFAULT 'square',
    position_x         REAL DEFAULT 0,
    position_y         REAL DEFAULT 0,
    width              REAL DEFAULT 80,
    height             REAL DEFAULT 80,
    rotation           REAL DEFAULT 0,
    sort_order         INTEGER DEFAULT 0,
    is_active          INTEGER DEFAULT 1,
    location_id        TEXT DEFAULT 'default',
    current_session_id TEXT,
    qr_code            TEXT,
    metadata           TEXT DEFAULT '{}',
    status             TEXT DEFAULT 'Available',
    tenant_id          TEXT NOT NULL DEFAULT 'default',
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    seats              INTEGER DEFAULT 4,
    notes              TEXT,
    current_order_id   TEXT
);
INSERT INTO _rb_cafe_tables (id, table_number, code, name, capacity, min_capacity, zone, zone_id, shape, position_x, position_y, width, height, rotation, sort_order, is_active, location_id, current_session_id, qr_code, metadata, status, tenant_id, created_at, updated_at, seats, notes, current_order_id)
SELECT
    id,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY table_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN table_number
      ELSE table_number || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY table_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    code, name, capacity, min_capacity, zone, zone_id, shape, position_x, position_y, width, height, rotation, sort_order, is_active, location_id, current_session_id, qr_code, metadata, status, tenant_id, created_at, updated_at, seats, notes, current_order_id
FROM cafe_tables;
DROP TABLE IF EXISTS cafe_tables;
ALTER TABLE _rb_cafe_tables RENAME TO cafe_tables;
CREATE INDEX IF NOT EXISTS idx_cafe_tables_code_location ON cafe_tables(code, location_id);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_status ON cafe_tables(status);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_zone ON cafe_tables(zone);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_zone_id ON cafe_tables(zone_id);
CREATE INDEX IF NOT EXISTS idx_tables_status ON cafe_tables(status);
CREATE INDEX IF NOT EXISTS idx_tables_zone ON cafe_tables(zone);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_tenant_num ON cafe_tables(tenant_id, table_number);

-- 1. categories: revert to slug TEXT NOT NULL UNIQUE
DROP TABLE IF EXISTS _rb_categories;
CREATE TABLE IF NOT EXISTS _rb_categories (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT,
    sort_order INTEGER DEFAULT 0,
    image_url TEXT,
    display_name_vi TEXT,
    display_name_en TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    location_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO _rb_categories (tenant_id, id, name, slug, description, sort_order, image_url, display_name_vi, display_name_en, is_active, location_id, created_at, updated_at)
SELECT
    tenant_id,
    id,
    name,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN slug
      ELSE slug || '__' || tenant_id || '__' || ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    description, sort_order, image_url, display_name_vi, display_name_en, is_active, location_id, created_at, updated_at
FROM categories;
DROP TABLE IF EXISTS categories;
ALTER TABLE _rb_categories RENAME TO categories;
CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug);
CREATE INDEX IF NOT EXISTS idx_categories_sort_order ON categories(sort_order);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_id ON categories(tenant_id);

-- Restore FK children parent-first
INSERT INTO products SELECT * FROM _skip_products_data;
INSERT INTO orders SELECT * FROM _skip_orders_data;
INSERT INTO reservations SELECT * FROM _skip_reservations_data;
INSERT INTO order_items SELECT * FROM _skip_order_items_data;
INSERT INTO payments SELECT * FROM _skip_payments_data;
INSERT INTO payment_reconciliation_jobs SELECT * FROM _skip_payment_reconciliation_jobs_data;

DROP TABLE IF EXISTS _skip_payment_reconciliation_jobs_data;
DROP TABLE IF EXISTS _skip_payments_data;
DROP TABLE IF EXISTS _skip_order_items_data;
DROP TABLE IF EXISTS _skip_reservations_data;
DROP TABLE IF EXISTS _skip_orders_data;
DROP TABLE IF EXISTS _skip_products_data;
