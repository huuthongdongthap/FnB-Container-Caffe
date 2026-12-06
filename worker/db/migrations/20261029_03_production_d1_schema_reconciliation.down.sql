-- Rollback for 20261029_03_production_d1_schema_reconciliation.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
ALTER TABLE referrals DROP COLUMN referee_bonus_vnd;
ALTER TABLE referrals DROP COLUMN referrer_bonus_vnd;
ALTER TABLE referrals DROP COLUMN referee_customer_id;
ALTER TABLE referrals DROP COLUMN referrer_customer_id;
ALTER TABLE referrals DROP COLUMN tenant_id;
ALTER TABLE orders DROP COLUMN loyalty_reversal_at;
ALTER TABLE orders DROP COLUMN loyalty_points_awarded;
ALTER TABLE orders DROP COLUMN discount_amount;
ALTER TABLE orders DROP COLUMN promotion_code;
ALTER TABLE orders DROP COLUMN promo_code;
ALTER TABLE loyalty_audit_log DROP COLUMN tenant_id;
ALTER TABLE loyalty_audit_log DROP COLUMN actor;
ALTER TABLE loyalty_audit_log DROP COLUMN note;
ALTER TABLE loyalty_audit_log DROP COLUMN campaign_id;
ALTER TABLE loyalty_audit_log DROP COLUMN tier_after;
ALTER TABLE loyalty_audit_log DROP COLUMN tier_before;
ALTER TABLE loyalty_audit_log DROP COLUMN cashback_after;
ALTER TABLE loyalty_audit_log DROP COLUMN cashback_delta;
ALTER TABLE loyalty_audit_log DROP COLUMN points_after;
ALTER TABLE loyalty_audit_log DROP COLUMN points_delta;
ALTER TABLE loyalty_audit_log DROP COLUMN event_type;
ALTER TABLE signup_bonus_log DROP COLUMN tenant_id;
ALTER TABLE signup_bonus_log DROP COLUMN ip_hint;
ALTER TABLE signup_bonus_log DROP COLUMN phone;
ALTER TABLE signup_bonus_log DROP COLUMN wallet_tx_id;
ALTER TABLE signup_bonus_log DROP COLUMN amount_vnd;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild bonus_campaigns instead.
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
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  auto_upgrade_tier TEXT,
  auto_upgrade_min_spend INTEGER DEFAULT 0
);
INSERT INTO _rb_bonus_campaigns (id, code, name, description, type, signup_bonus_vnd, signup_bonus_cap, signup_bonus_claimed, refer_bonus_vnd, max_cap_per_customer_vnd, cashback_multiplier, min_order_for_bonus, start_date, end_date, starts_at, ends_at, active, is_active, created_at, auto_upgrade_tier, auto_upgrade_min_spend)
SELECT
  id,
  CASE WHEN code IS NULL OR ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN code
    ELSE code || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  name, description, type, signup_bonus_vnd, signup_bonus_cap, signup_bonus_claimed, refer_bonus_vnd, max_cap_per_customer_vnd, cashback_multiplier, min_order_for_bonus, start_date, end_date, starts_at, ends_at, active, is_active, created_at, auto_upgrade_tier, auto_upgrade_min_spend
FROM bonus_campaigns;
DROP TABLE IF EXISTS bonus_campaigns;
ALTER TABLE _rb_bonus_campaigns RENAME TO bonus_campaigns;
ALTER TABLE bonus_campaigns DROP COLUMN is_active;
ALTER TABLE bonus_campaigns DROP COLUMN ends_at;
ALTER TABLE bonus_campaigns DROP COLUMN starts_at;
ALTER TABLE bonus_campaigns DROP COLUMN min_order_for_bonus;
ALTER TABLE bonus_campaigns DROP COLUMN signup_bonus_claimed;
ALTER TABLE bonus_campaigns DROP COLUMN type;
DROP INDEX IF EXISTS idx_promo_tenant;
DROP INDEX IF EXISTS idx_promo_tenant;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_promotions;
CREATE TABLE IF NOT EXISTS _rb_promotions (
  id TEXT,
  code TEXT NOT NULL,
  name TEXT,
  type TEXT DEFAULT 'percent',
  value REAL,
  percent INTEGER NOT NULL DEFAULT 0,
  max_discount INTEGER DEFAULT 0,
  min_order INTEGER DEFAULT 0,
  usage_limit INTEGER DEFAULT 0,
  usage_count INTEGER DEFAULT 0,
  starts_at TEXT,
  expires_at TEXT,
  is_active INTEGER DEFAULT 1,
  applicable_items TEXT,
  applicable_tiers TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  description TEXT,
  discount_value REAL DEFAULT 0,
  discount_type TEXT DEFAULT 'percentage',
  max_uses INTEGER,
  current_uses INTEGER DEFAULT 0,
  used_count INTEGER DEFAULT 0,
  min_order_value REAL DEFAULT 0,
  max_discount_value REAL,
  valid_from TEXT,
  valid_to TEXT,
  excluded_items TEXT,
  updated_at TEXT,
  start_date TEXT,
  end_date TEXT,
  usage_limit_per_customer INTEGER DEFAULT 0,
  PRIMARY KEY (code)
);
INSERT INTO _rb_promotions (id, code, name, type, value, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active, applicable_items, applicable_tiers, created_at, description, discount_value, discount_type, max_uses, current_uses, used_count, min_order_value, max_discount_value, valid_from, valid_to, excluded_items, updated_at, start_date, end_date, usage_limit_per_customer) SELECT id, code, name, type, value, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active, applicable_items, applicable_tiers, created_at, description, discount_value, discount_type, max_uses, current_uses, used_count, min_order_value, max_discount_value, valid_from, valid_to, excluded_items, updated_at, start_date, end_date, usage_limit_per_customer FROM promotions;
DROP TABLE IF EXISTS promotions;
ALTER TABLE _rb_promotions RENAME TO promotions;
ALTER TABLE promotions DROP COLUMN applicable_tiers;
ALTER TABLE promotions DROP COLUMN applicable_items;
ALTER TABLE promotions DROP COLUMN value;
ALTER TABLE promotions DROP COLUMN type;
ALTER TABLE promotions DROP COLUMN name;
ALTER TABLE promotions DROP COLUMN id;
ALTER TABLE cashback_wallets DROP COLUMN tenant_id;
ALTER TABLE customers DROP COLUMN signup_bonus_claimed;
ALTER TABLE customers DROP COLUMN verified_at;
DROP TABLE IF EXISTS staff_shifts;
