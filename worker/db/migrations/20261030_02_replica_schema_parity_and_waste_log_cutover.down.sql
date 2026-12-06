-- =============================================================================
-- Rollback: 20261030_02_replica_schema_parity_and_waste_log_cutover.down.sql
-- Purpose: Reverse additive table, index, and column creations from 20261030_02.
-- =============================================================================

DROP INDEX IF EXISTS idx_waste_log_date;
DROP INDEX IF EXISTS idx_waste_log_item;

DELETE FROM saas_pricing WHERE id IN ('saas_starter', 'saas_growth', 'saas_enterprise');
DELETE FROM subscription_plans WHERE id IN ('plan_container_10ft', 'plan_container_20ft', 'plan_container_40ft');

ALTER TABLE purchase_order_items DROP COLUMN unit;
ALTER TABLE suppliers DROP COLUMN notes;
ALTER TABLE ingredients DROP COLUMN last_restocked_at;
ALTER TABLE ingredients DROP COLUMN supplier_id;
ALTER TABLE inventory_items DROP COLUMN supplier_id;
ALTER TABLE inventory_items DROP COLUMN expiry_date;
ALTER TABLE inventory_items DROP COLUMN location;
ALTER TABLE inventory_items DROP COLUMN reorder_point;

DROP TABLE IF EXISTS kds_stations;

ALTER TABLE ti_order_bridge DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_payments_tenant_order;
DROP INDEX IF EXISTS idx_payments_provider_ref_uniq;
DROP INDEX IF EXISTS idx_payments_tenant_order_status;
DROP INDEX IF EXISTS idx_payments_txn_unique;
ALTER TABLE payments DROP COLUMN tenant_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_txn_unique ON payments(transaction_id) WHERE transaction_id != '';
ALTER TABLE happy_hour_windows DROP COLUMN tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild ha_device_states instead.
DROP TABLE IF EXISTS _rb_ha_device_states;
CREATE TABLE IF NOT EXISTS _rb_ha_device_states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  attributes TEXT,
  last_changed TEXT DEFAULT (datetime('now')),
  last_updated TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_ha_device_states (id, entity_id, state, attributes, last_changed, last_updated)
SELECT
  id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN entity_id
    ELSE entity_id || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  state,
  attributes,
  last_changed,
  last_updated
FROM ha_device_states;
DROP TABLE IF EXISTS ha_device_states;
ALTER TABLE _rb_ha_device_states RENAME TO ha_device_states;

ALTER TABLE payment_transactions DROP COLUMN gateway_response;
ALTER TABLE payment_transactions DROP COLUMN transaction_ref;
ALTER TABLE payment_transactions DROP COLUMN currency;

ALTER TABLE recipe_ingredients DROP COLUMN notes;
ALTER TABLE recipe_ingredients DROP COLUMN waste_percentage;

ALTER TABLE loyalty_redemptions DROP COLUMN used_at;
ALTER TABLE loyalty_redemptions DROP COLUMN voucher_code;

ALTER TABLE tier_configs DROP COLUMN max_spent_vnd;
ALTER TABLE tier_configs DROP COLUMN min_spent_vnd;
ALTER TABLE tier_configs DROP COLUMN display_name_vi;
ALTER TABLE tier_configs DROP COLUMN benefits;
ALTER TABLE tier_configs DROP COLUMN birthday_discount;
ALTER TABLE tier_configs DROP COLUMN multiplier;

ALTER TABLE loyalty_accounts DROP COLUMN referred_by;
ALTER TABLE loyalty_accounts DROP COLUMN referral_code;
ALTER TABLE loyalty_accounts DROP COLUMN total_orders;
ALTER TABLE loyalty_accounts DROP COLUMN last_checkin_date;
ALTER TABLE loyalty_accounts DROP COLUMN streak_days;
ALTER TABLE loyalty_accounts DROP COLUMN tier_expires_at;
ALTER TABLE loyalty_accounts DROP COLUMN points_balance;

ALTER TABLE staff_login_identities DROP COLUMN updated_at;
ALTER TABLE staff_login_identities DROP COLUMN created_at;

ALTER TABLE users DROP COLUMN total_points;
ALTER TABLE users DROP COLUMN tier;
ALTER TABLE users DROP COLUMN password_changed_at;
ALTER TABLE users DROP COLUMN full_name;
ALTER TABLE users DROP COLUMN username;

ALTER TABLE notification_audit_log DROP COLUMN latency_ms;

ALTER TABLE staff_shifts DROP COLUMN shift_type;
DROP INDEX IF EXISTS idx_shifts_staff;
ALTER TABLE staff_shifts DROP COLUMN staff_email;
ALTER TABLE staff_shifts DROP COLUMN is_active;

ALTER TABLE referrals DROP COLUMN rewarded_at;
ALTER TABLE referrals DROP COLUMN referee_reward;
ALTER TABLE referrals DROP COLUMN referrer_reward;
ALTER TABLE referrals DROP COLUMN referee_id;

-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild referral_codes instead.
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
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
);
INSERT INTO _rb_referral_codes (id, customer_id, code, times_used, uses_count, max_uses, total_points_earned, total_cashback_earned_vnd, created_at)
SELECT
    id,
    customer_id,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN code
      ELSE code || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY code ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    times_used,
    uses_count,
    max_uses,
    total_points_earned,
    total_cashback_earned_vnd,
    created_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS cust_rn
  FROM referral_codes
) WHERE cust_rn = 1;
DROP TABLE IF EXISTS referral_codes;
ALTER TABLE _rb_referral_codes RENAME TO referral_codes;
CREATE INDEX IF NOT EXISTS idx_referral_codes_code ON referral_codes(code);
CREATE INDEX IF NOT EXISTS idx_referral_codes_customer ON referral_codes(customer_id);
ALTER TABLE referral_codes DROP COLUMN max_uses;

DROP INDEX IF EXISTS idx_promotion_usages_idempotency_uniq;
ALTER TABLE promotion_usages DROP COLUMN tenant_id;
ALTER TABLE rewards DROP COLUMN min_order;
ALTER TABLE cashback_transactions DROP COLUMN tenant_id;

ALTER TABLE cashback_wallets DROP COLUMN tier;
ALTER TABLE cashback_wallets DROP COLUMN lifetime_spent;
ALTER TABLE cashback_wallets DROP COLUMN lifetime_earned;

ALTER TABLE reviews DROP COLUMN updated_at;
ALTER TABLE reviews DROP COLUMN is_visible;
ALTER TABLE reviews DROP COLUMN is_approved;
ALTER TABLE reviews DROP COLUMN customer_id;

ALTER TABLE customers DROP COLUMN referred_by;
ALTER TABLE customers DROP COLUMN last_visit_at;
ALTER TABLE customers DROP COLUMN first_visit_at;
ALTER TABLE customers DROP COLUMN consent_timestamp;
ALTER TABLE customers DROP COLUMN consent_analytics;
ALTER TABLE customers DROP COLUMN consent_marketing;
ALTER TABLE customers DROP COLUMN marketing_consent;
ALTER TABLE customers DROP COLUMN capture_source;
ALTER TABLE customers DROP COLUMN notes;

ALTER TABLE menu_items DROP COLUMN ingredient_source;
ALTER TABLE menu_items DROP COLUMN is_local_specialty;

ALTER TABLE cafe_tables DROP COLUMN created_at;


