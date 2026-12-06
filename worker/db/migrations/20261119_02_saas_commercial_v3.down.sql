-- Down Migration: 20261119_02_saas_commercial_v3.down.sql

DROP INDEX IF EXISTS idx_saas_audit_logs_created;
DROP INDEX IF EXISTS idx_saas_audit_logs_tenant;
DROP TABLE IF EXISTS saas_audit_logs;

DROP INDEX IF EXISTS idx_saas_billing_txn_status;
DROP INDEX IF EXISTS idx_saas_billing_txn_tenant;
DROP TABLE IF EXISTS saas_billing_transactions;

DROP INDEX IF EXISTS idx_tenant_invoices_payos_order_code;
DROP INDEX IF EXISTS idx_tenant_invoices_status;
DROP INDEX IF EXISTS idx_tenant_invoices_tenant_id;
DROP TABLE IF EXISTS tenant_invoices;

DROP TABLE IF EXISTS tenant_payment_configs;

DROP INDEX IF EXISTS idx_tenant_domains_status;
DROP INDEX IF EXISTS idx_tenant_domains_tenant_id;
DROP TABLE IF EXISTS tenant_domains;

DROP TABLE IF EXISTS tenant_branding;

DROP INDEX IF EXISTS idx_tenant_subscriptions_status;
DROP INDEX IF EXISTS idx_tenant_subscriptions_tenant_id;
DROP TABLE IF EXISTS tenant_subscriptions;

DROP INDEX IF EXISTS idx_saas_tenants_subdomain;
ALTER TABLE saas_tenants DROP COLUMN config_json;
ALTER TABLE saas_tenants DROP COLUMN owner_phone;
ALTER TABLE saas_tenants DROP COLUMN owner_name;
ALTER TABLE saas_tenants DROP COLUMN owner_email;
ALTER TABLE saas_tenants DROP COLUMN subdomain;
ALTER TABLE saas_tenants DROP COLUMN template_id;

DROP INDEX IF EXISTS idx_wifi_sessions_tenant_id;
ALTER TABLE wifi_sessions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_visits_tenant_id;
ALTER TABLE visits DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_user_rewards_tenant_id;
ALTER TABLE user_rewards DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_trusted_devices_tenant_id;
ALTER TABLE trusted_devices DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_tier_configs_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_tier_configs;
CREATE TABLE IF NOT EXISTS _rb_tier_configs (
  tier TEXT NOT NULL,
  tier_name TEXT,
  min_points INTEGER NOT NULL DEFAULT 0,
  cashback_rate REAL NOT NULL DEFAULT 0.02,
  multiplier REAL NOT NULL DEFAULT 1.0,
  point_multiplier REAL NOT NULL DEFAULT 1.0,
  points_multiplier REAL NOT NULL DEFAULT 1.0,
  birthday_discount INTEGER DEFAULT 0,
  benefits TEXT DEFAULT '[]',
  perks TEXT DEFAULT '[]',
  color TEXT DEFAULT '#CD7F32',
  display_name_vi TEXT,
  min_spent_vnd INTEGER NOT NULL DEFAULT 0,
  max_spent_vnd INTEGER,
  expiry_days INTEGER DEFAULT 90,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tier)
);
INSERT INTO _rb_tier_configs (tier, tier_name, min_points, cashback_rate, multiplier, point_multiplier, points_multiplier, birthday_discount, benefits, perks, color, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, updated_at)
SELECT
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY tier ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id) = 1
    THEN tier
    ELSE tier || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY tier ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id)
  END,
  tier_name, min_points, cashback_rate, multiplier, point_multiplier, points_multiplier, birthday_discount, benefits, perks, color, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, updated_at
FROM tier_configs;
DROP TABLE IF EXISTS tier_configs;
ALTER TABLE _rb_tier_configs RENAME TO tier_configs;
DROP INDEX IF EXISTS idx_ti_menu_cache_tenant_id;
DROP INDEX IF EXISTS idx_ti_menu_cache_tenant_cached_at;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_ti_menu_cache;
CREATE TABLE IF NOT EXISTS _rb_ti_menu_cache (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT,
  price REAL DEFAULT 0,
  active INTEGER DEFAULT 1,
  cached_at TEXT DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO _rb_ti_menu_cache (id, name, sku, price, active, cached_at)
SELECT id, name, sku, price, active, cached_at FROM ti_menu_cache;
DROP TABLE IF EXISTS ti_menu_cache;
ALTER TABLE _rb_ti_menu_cache RENAME TO ti_menu_cache;
CREATE INDEX IF NOT EXISTS idx_ti_menu_sku ON ti_menu_cache(sku);
CREATE INDEX IF NOT EXISTS idx_ti_menu_active ON ti_menu_cache(active);
DROP INDEX IF EXISTS idx_table_sessions_tenant_id;
DROP INDEX IF EXISTS idx_table_qr_codes_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_table_qr_codes;
CREATE TABLE IF NOT EXISTS _rb_table_qr_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_table_qr_codes (id, table_id, slug, created_at, updated_at)
SELECT
  id,
  table_id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN slug
    ELSE slug || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  created_at,
  updated_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY table_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS tbl_rn
  FROM table_qr_codes
) WHERE tbl_rn = 1;
DROP TABLE IF EXISTS table_qr_codes;
ALTER TABLE _rb_table_qr_codes RENAME TO table_qr_codes;
DROP INDEX IF EXISTS idx_suppliers_tenant_id;
ALTER TABLE suppliers DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_subscriptions_tenant_id;
ALTER TABLE subscriptions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_subscription_plans_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_subscription_plans;
CREATE TABLE IF NOT EXISTS _rb_subscription_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT DEFAULT '',
  container_size TEXT NOT NULL DEFAULT 'standard',
  monthly_price_vnd INTEGER NOT NULL,
  deposit_vnd INTEGER DEFAULT 0,
  features TEXT DEFAULT '[]',
  max_occupants INTEGER DEFAULT 1,
  is_popular INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(slug)
);
INSERT INTO _rb_subscription_plans (id, name, slug, description, container_size, monthly_price_vnd, deposit_vnd, features, max_occupants, is_popular, is_active, sort_order, created_at, updated_at)
SELECT
  id,
  name,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN slug
    ELSE slug || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  description, container_size, monthly_price_vnd, deposit_vnd, features, max_occupants, is_popular, is_active, sort_order, created_at, updated_at
FROM subscription_plans;
DROP TABLE IF EXISTS subscription_plans;
ALTER TABLE _rb_subscription_plans RENAME TO subscription_plans;
DROP INDEX IF EXISTS idx_subscription_invoices_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_subscription_invoices;
CREATE TABLE IF NOT EXISTS _rb_subscription_invoices (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
  amount_vnd INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'VND',
  status TEXT NOT NULL DEFAULT 'pending',
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  invoice_number TEXT,
  paid_at TEXT,
  payment_method TEXT,
  payment_ref TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(invoice_number)
);
INSERT INTO _rb_subscription_invoices (id, subscription_id, amount_vnd, currency, status, period_start, period_end, invoice_number, paid_at, payment_method, payment_ref, created_at, updated_at)
SELECT
  id,
  subscription_id,
  amount_vnd,
  currency,
  status,
  period_start,
  period_end,
  CASE WHEN invoice_number IS NULL OR ROW_NUMBER() OVER (PARTITION BY invoice_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN invoice_number
    ELSE invoice_number || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY invoice_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  paid_at, payment_method, payment_ref, created_at, updated_at
FROM subscription_invoices;
DROP TABLE IF EXISTS subscription_invoices;
ALTER TABLE _rb_subscription_invoices RENAME TO subscription_invoices;
DROP INDEX IF EXISTS idx_stock_movements_tenant_id;
DROP INDEX IF EXISTS idx_staff_login_identities_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_staff_login_identities;
CREATE TABLE IF NOT EXISTS _rb_staff_login_identities (
  email TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO _rb_staff_login_identities (email, staff_id, created_at, updated_at)
SELECT
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, staff_id) = 1
    THEN email
    ELSE email || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY email ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, staff_id)
  END,
  staff_id,
  created_at,
  updated_at
FROM staff_login_identities;
DROP TABLE IF EXISTS staff_login_identities;
ALTER TABLE _rb_staff_login_identities RENAME TO staff_login_identities;
DROP INDEX IF EXISTS idx_staff_devices_tenant_id;
DROP INDEX IF EXISTS idx_shift_reconciliations_tenant_id;
DROP INDEX IF EXISTS idx_reconciliation_tenant_shift_unique;
ALTER TABLE shift_reconciliations DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_sessions_tenant_id;
DROP INDEX IF EXISTS idx_rewards_tenant_id;
ALTER TABLE rewards DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_reviews_tenant_id;
ALTER TABLE reviews DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_recipes_tenant_id;
ALTER TABLE recipes DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_recipe_items_tenant_id;
ALTER TABLE recipe_items DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_recipe_ingredients_tenant_id;
ALTER TABLE recipe_ingredients DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_push_subscriptions_tenant_id;
ALTER TABLE push_subscriptions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_purchase_orders_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_purchase_orders;
CREATE TABLE IF NOT EXISTS _rb_purchase_orders (
  id TEXT PRIMARY KEY,
  po_number TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  order_date TEXT NOT NULL,
  expected_delivery_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  subtotal REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  shipping REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  notes TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  expected_date TEXT,
  total_amount REAL DEFAULT 0,
  received_date TEXT,
  total_cost REAL DEFAULT 0,
  expected_delivery TEXT,
  received_at TEXT,
  approved_by TEXT,
  received_by TEXT,
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT,
  UNIQUE(po_number)
);
INSERT INTO _rb_purchase_orders (id, po_number, supplier_id, order_date, expected_delivery_date, status, subtotal, tax, shipping, total, notes, created_by, created_at, updated_at, expected_date, total_amount, received_date, total_cost, expected_delivery, received_at, approved_by, received_by)
SELECT
  id,
  CASE WHEN po_number IS NULL OR ROW_NUMBER() OVER (PARTITION BY po_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN po_number
    ELSE po_number || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY po_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  supplier_id, order_date, expected_delivery_date, status, subtotal, tax, shipping, total, notes, created_by, created_at, updated_at, expected_date, total_amount, received_date, total_cost, expected_delivery, received_at, approved_by, received_by
FROM purchase_orders;
DROP TABLE IF EXISTS purchase_orders;
ALTER TABLE _rb_purchase_orders RENAME TO purchase_orders;
DROP INDEX IF EXISTS idx_purchase_order_items_tenant_id;
ALTER TABLE purchase_order_items DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_products_tenant_id;
ALTER TABLE products DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_product_modifier_groups_tenant_id;
ALTER TABLE product_modifier_groups DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_pretix_webhook_log_tenant_id;
ALTER TABLE pretix_webhook_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_payment_transactions_tenant_id;
ALTER TABLE payment_transactions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_order_items_tenant_id;
ALTER TABLE order_items DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_notifications_tenant_id;
ALTER TABLE notifications DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_notification_audit_log_tenant_id;
ALTER TABLE notification_audit_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_modifier_groups_tenant_id;
ALTER TABLE modifier_groups DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_modifier_choices_tenant_id;
ALTER TABLE modifier_choices DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_mixpost_templates_tenant_id;
ALTER TABLE mixpost_templates DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_mixpost_posts_tenant_id;
ALTER TABLE mixpost_posts DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_menu_modifiers_tenant_id;
ALTER TABLE menu_modifiers DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_menu_items_tenant_id;
ALTER TABLE menu_items DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_loyalty_transactions_tenant_id;
DROP INDEX IF EXISTS idx_loyalty_tiers_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_loyalty_tiers;
CREATE TABLE IF NOT EXISTS _rb_loyalty_tiers (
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
INSERT INTO _rb_loyalty_tiers (tier_name, min_points, cashback_rate, point_multiplier, birthday_discount, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, points_multiplier, perks, color, updated_at)
SELECT
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY tier_name ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id) = 1
      THEN tier_name
      ELSE tier_name || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY tier_name ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id)
    END,
    min_points, cashback_rate, point_multiplier, birthday_discount, display_name_vi, min_spent_vnd, max_spent_vnd, expiry_days, sort_order, created_at, points_multiplier, perks, color, updated_at
FROM loyalty_tiers;
DROP TABLE IF EXISTS loyalty_tiers;
ALTER TABLE _rb_loyalty_tiers RENAME TO loyalty_tiers;
DROP INDEX IF EXISTS idx_loyalty_tier_configs_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_loyalty_tier_configs;
CREATE TABLE IF NOT EXISTS _rb_loyalty_tier_configs (
  tier TEXT NOT NULL,
  name TEXT NOT NULL,
  min_points INTEGER NOT NULL DEFAULT 0,
  max_points INTEGER,
  point_multiplier REAL NOT NULL DEFAULT 1.0,
  points_multiplier REAL NOT NULL DEFAULT 1.0,
  discount_percent REAL DEFAULT 0,
  birthday_bonus INTEGER DEFAULT 500,
  free_shipping INTEGER DEFAULT 0,
  priority_support INTEGER DEFAULT 0,
  benefits TEXT DEFAULT '[]',
  color TEXT,
  icon TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tier)
);
INSERT INTO _rb_loyalty_tier_configs (tier, name, min_points, max_points, point_multiplier, points_multiplier, discount_percent, birthday_bonus, free_shipping, priority_support, benefits, color, icon, updated_at)
SELECT
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY tier ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id) = 1
    THEN tier
    ELSE tier || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY tier ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, tenant_id)
  END,
  name, min_points, max_points, point_multiplier, points_multiplier, discount_percent, birthday_bonus, free_shipping, priority_support, benefits, color, icon, updated_at
FROM loyalty_tier_configs;
DROP TABLE IF EXISTS loyalty_tier_configs;
ALTER TABLE _rb_loyalty_tier_configs RENAME TO loyalty_tier_configs;
DROP INDEX IF EXISTS idx_loyalty_rewards_tenant_id;
ALTER TABLE loyalty_rewards DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_loyalty_redemptions_tenant_id;
ALTER TABLE loyalty_redemptions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_loyalty_point_logs_tenant_id;
DROP INDEX IF EXISTS idx_loyalty_accounts_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_loyalty_accounts;
CREATE TABLE IF NOT EXISTS _rb_loyalty_accounts (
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
INSERT INTO _rb_loyalty_accounts (id, customer_id, current_points, points_balance, lifetime_points, tier, tier_expires_at, streak_days, last_checkin_date, order_count, total_spent, total_orders, referral_code, referred_by, last_activity_at, created_at, updated_at)
SELECT id, customer_id, current_points, points_balance, lifetime_points, tier, tier_expires_at, streak_days, last_checkin_date, order_count, total_spent, total_orders, referral_code, referred_by, last_activity_at, created_at, updated_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) AS cust_rn
  FROM loyalty_accounts
) WHERE cust_rn = 1;
DROP TABLE IF EXISTS loyalty_accounts;
ALTER TABLE _rb_loyalty_accounts RENAME TO loyalty_accounts;
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_customer ON loyalty_accounts(customer_id);
DROP INDEX IF EXISTS idx_kitchen_stations_tenant_id;
ALTER TABLE kitchen_stations DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_inventory_transactions_tenant_id;
DROP INDEX IF EXISTS idx_inventory_snapshots_tenant_id;
ALTER TABLE inventory_snapshots DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_ingredients_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_ingredients;
CREATE TABLE IF NOT EXISTS _rb_ingredients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT,
  category TEXT DEFAULT 'raw_materials',
  unit TEXT NOT NULL DEFAULT 'pcs',
  cost_per_unit REAL DEFAULT 0,
  current_stock REAL NOT NULL DEFAULT 0,
  min_stock REAL NOT NULL DEFAULT 0,
  max_stock REAL DEFAULT 1000,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  supplier_id TEXT,
  last_restocked_at TEXT,
  UNIQUE(sku)
);
INSERT INTO _rb_ingredients (id, name, sku, category, unit, cost_per_unit, current_stock, min_stock, max_stock, is_active, created_at, updated_at, supplier_id, last_restocked_at)
SELECT
  id,
  name,
  CASE WHEN sku IS NULL OR ROW_NUMBER() OVER (PARTITION BY sku ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN sku
    ELSE sku || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY sku ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  category, unit, cost_per_unit, current_stock, min_stock, max_stock, is_active, created_at, updated_at, supplier_id, last_restocked_at
FROM ingredients;
DROP TABLE IF EXISTS ingredients;
ALTER TABLE _rb_ingredients RENAME TO ingredients;
DROP INDEX IF EXISTS idx_ha_automation_log_tenant_id;
ALTER TABLE ha_automation_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_frigate_events_tenant_id;
ALTER TABLE frigate_events DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_expenses_tenant_id;
ALTER TABLE expenses DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_webhook_log_tenant_id;
ALTER TABLE erpnext_webhook_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_sync_queue_tenant_id;
ALTER TABLE erpnext_sync_queue DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_sync_logs_tenant_id;
ALTER TABLE erpnext_sync_logs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_sync_log_tenant_id;
ALTER TABLE erpnext_sync_log DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_erpnext_product_sync_tenant_id;
DROP INDEX IF EXISTS idx_erpnext_product_sync_tenant_item;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_erpnext_product_sync;
CREATE TABLE IF NOT EXISTS _rb_erpnext_product_sync (
  product_id TEXT PRIMARY KEY,
  erpnext_product_id INTEGER NOT NULL,
  last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  erpnext_write_date TEXT,
  cached_stock INTEGER,
  cached_price REAL,
  erpnext_item_code TEXT,
  erpnext_modified TEXT
);
INSERT OR IGNORE INTO _rb_erpnext_product_sync (product_id, erpnext_product_id, last_synced_at, erpnext_write_date, cached_stock, cached_price, erpnext_item_code, erpnext_modified)
SELECT product_id, erpnext_product_id, last_synced_at, erpnext_write_date, cached_stock, cached_price, erpnext_item_code, erpnext_modified FROM erpnext_product_sync;
DROP TABLE IF EXISTS erpnext_product_sync;
ALTER TABLE _rb_erpnext_product_sync RENAME TO erpnext_product_sync;
DROP INDEX IF EXISTS idx_erpnext_mappings_tenant_id;
DROP INDEX IF EXISTS idx_dindin_config_tenant_id;
ALTER TABLE dindin_config DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_dindin_cart_tenant_id;
ALTER TABLE dindin_cart DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_customer_identities_tenant_id;
ALTER TABLE customer_identities DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_customer_events_tenant_id;
ALTER TABLE customer_events DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_cron_runs_tenant_id;
ALTER TABLE cron_runs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_cron_jobs_tenant_id;
ALTER TABLE cron_jobs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_consents_tenant_id;
DROP INDEX IF EXISTS idx_category_stations_tenant_id;
ALTER TABLE category_stations DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_categories_tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_categories;
CREATE TABLE IF NOT EXISTS _rb_categories (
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
INSERT INTO _rb_categories (id, name, slug, description, sort_order, image_url, display_name_vi, display_name_en, is_active, location_id, created_at, updated_at)
SELECT
    id,
    name,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN slug
      ELSE slug || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY slug ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    description, sort_order, image_url, display_name_vi, display_name_en, is_active, location_id, created_at, updated_at
FROM categories;
DROP TABLE IF EXISTS categories;
ALTER TABLE _rb_categories RENAME TO categories;
CREATE INDEX IF NOT EXISTS idx_categories_slug ON categories(slug);
CREATE INDEX IF NOT EXISTS idx_categories_sort_order ON categories(sort_order);
DROP INDEX IF EXISTS idx_cash_payouts_tenant_id;
ALTER TABLE cash_payouts DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_campaign_logs_tenant_id;
ALTER TABLE campaign_logs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_campaign_enrollments_tenant_id;
ALTER TABLE campaign_enrollments DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_campaign_configs_tenant_id;
ALTER TABLE campaign_configs DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_birthday_redemptions_tenant_id;
ALTER TABLE birthday_redemptions DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx__metrics_tenant_id;
ALTER TABLE _metrics DROP COLUMN tenant_id;
