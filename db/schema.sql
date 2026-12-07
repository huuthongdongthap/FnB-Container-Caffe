-- F&B Caffe Container - Cloudflare D1 Schema
-- Creates 4 core tables: orders, customers, menu_items, payments

-- NOTE: the previous DROP TABLE block was removed — it silently destroyed
-- data whenever this file was re-run against a populated database.
-- For a clean rebuild, drop tables explicitly in a scratch database instead.

-- =====================================================
-- CATEGORIES TABLE
-- =====================================================
CREATE TABLE categories (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT,
    sort_order INTEGER DEFAULT 0,
    image_url TEXT,
    display_name_vi TEXT,
    display_name_en TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    location_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, slug)
);

CREATE INDEX idx_categories_slug ON categories(slug);
CREATE INDEX idx_categories_sort_order ON categories(sort_order);

-- =====================================================
-- PRODUCTS TABLE (canonical Product master for POS/KDS/Inventory/ERPNext)
-- =====================================================
CREATE TABLE products (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    category_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT DEFAULT '',
    price INTEGER NOT NULL,
    compare_at_price INTEGER,
    description TEXT,
    image_url TEXT,
    tags TEXT,          -- JSON array
    badge TEXT,
    available BOOLEAN DEFAULT 1,
    is_available BOOLEAN DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_available ON products(is_available);
CREATE INDEX idx_products_slug ON products(slug);
CREATE INDEX idx_products_sort_order ON products(sort_order);

-- =====================================================
-- CAFE_TABLES TABLE
-- =====================================================
CREATE TABLE cafe_tables (
    id                 TEXT PRIMARY KEY,
    table_number       TEXT NOT NULL,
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
    UNIQUE(tenant_id, table_number)
);

CREATE INDEX idx_tables_zone ON cafe_tables(zone);
CREATE INDEX idx_tables_status ON cafe_tables(status);
CREATE INDEX idx_cafe_tables_zone_id ON cafe_tables(zone_id);
CREATE INDEX idx_cafe_tables_code_location ON cafe_tables(code, location_id);

-- =====================================================
-- MENU_ITEMS TABLE
-- =====================================================
CREATE TABLE menu_items (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    price INTEGER NOT NULL,
    description TEXT,
    image_url TEXT,
    tags TEXT,  -- JSON array: ["Hot/Cold", "300ml"]
    badge TEXT,
    available BOOLEAN DEFAULT 1,
    is_local_specialty INTEGER DEFAULT 0,
    ingredient_source TEXT,  -- 'local', 'imported', 'mixed'
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Index for category filtering
CREATE INDEX idx_menu_items_category ON menu_items(category);
CREATE INDEX idx_menu_items_available ON menu_items(available);

-- =====================================================
-- CUSTOMERS TABLE
-- =====================================================
CREATE TABLE customers (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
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
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(tenant_id, email),
    UNIQUE(tenant_id, phone)
);

-- Index for email lookup
CREATE INDEX idx_customers_email ON customers(email);
CREATE INDEX idx_customers_loyalty_tier ON customers(loyalty_tier);

-- =====================================================
-- ORDERS TABLE
-- =====================================================
CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    order_number TEXT,
    items TEXT NOT NULL,  -- JSON array of order items
    total INTEGER NOT NULL,
    total_cents INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending, confirmed, preparing, ready, delivered, cancelled
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    customer_address TEXT,
    payment_method TEXT NOT NULL,  -- new orders: cod, payos; legacy values remain readable
    payment_status TEXT DEFAULT 'unpaid',  -- unpaid, paid, refunded
    shipping_fee INTEGER DEFAULT 0,
    discount INTEGER DEFAULT 0,
    notes TEXT,
    delivery_time TEXT,  -- 'now' or scheduled time
    table_id TEXT,       -- FK to cafe_tables (nullable, for dine-in)
    subtotal INTEGER,
    tax INTEGER DEFAULT 0,
    tax_amount REAL DEFAULT 0,
    happy_hour_applied INTEGER DEFAULT 0,
    total_amount INTEGER,
    cashback_used INTEGER DEFAULT 0,
    cashback_earned INTEGER DEFAULT 0,
    points_earned INTEGER DEFAULT 0,
    loyalty_points_redeemed INTEGER DEFAULT 0,
    locale TEXT DEFAULT 'vi-VN',
    location_id TEXT DEFAULT 'sa-dec-main',
    order_type TEXT DEFAULT 'dine_in',
    channel TEXT DEFAULT 'dine_in',
    source TEXT DEFAULT 'pos',
    tip_amount INTEGER DEFAULT 0,
    service_fee INTEGER DEFAULT 0,
    updated_by TEXT,
    customer_id TEXT,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    cod_paid_at TEXT,
    assigned_shipper_id TEXT,
    shipper_name TEXT,
    failure_reason TEXT,
    placed_at TEXT,
    started_at TEXT,
    ready_at TEXT,
    served_at TEXT,
    completed_at TEXT,
    cancelled_at TEXT,
    previous_status TEXT,
    cancel_alert INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (table_id) REFERENCES cafe_tables(id)
);

-- Index for status filtering and customer lookup
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_customer_phone ON orders(customer_phone);
CREATE INDEX idx_orders_created_at ON orders(created_at);
CREATE INDEX idx_orders_payment_status ON orders(payment_status);
CREATE INDEX idx_orders_order_number ON orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_shipper_status ON orders(tenant_id, assigned_shipper_id, status);

-- Same additive contract as 20261020_01_order_creation_requests.sql.
CREATE TABLE IF NOT EXISTS order_creation_requests (
    scope_key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    order_id TEXT NOT NULL,
    response_body TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- =====================================================
-- PAYMENTS TABLE
-- =====================================================
CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    method TEXT NOT NULL,  -- new payments: cod, payos; legacy values remain readable
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending, completed, failed, refunded
    transaction_id TEXT,  -- External payment gateway transaction ID
    payment_url TEXT,  -- Payment redirect URL
    refund_status TEXT,
    refund_amount INTEGER DEFAULT 0,
    refund_reason TEXT,
    refunded_at TEXT,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

-- Index for order lookup
CREATE INDEX idx_payments_order_id ON payments(order_id);
CREATE INDEX idx_payments_tenant_order ON payments(tenant_id, order_id);
CREATE INDEX idx_payments_status ON payments(status);
CREATE INDEX idx_payments_created_at ON payments(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_txn_unique
ON payments(tenant_id, transaction_id) WHERE transaction_id != '';

-- =====================================================
-- RESERVATIONS TABLE
-- =====================================================
CREATE TABLE reservations (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL,
    customer_id TEXT,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    guest_count INTEGER NOT NULL DEFAULT 2,
    date TEXT NOT NULL,           -- YYYY-MM-DD
    time TEXT NOT NULL,           -- HH:MM
    zone TEXT NOT NULL,           -- Indoor, Outdoor, VIP
    status TEXT DEFAULT 'confirmed',  -- confirmed, cancelled, completed
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (table_id) REFERENCES cafe_tables(id)
);

CREATE INDEX idx_reservations_date ON reservations(date);
CREATE INDEX idx_reservations_table ON reservations(table_id);
CREATE INDEX idx_reservations_status ON reservations(status);
CREATE INDEX IF NOT EXISTS idx_reservations_customer_id ON reservations(customer_id);

CREATE TABLE IF NOT EXISTS waitlist (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  table_id TEXT,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  party_size INTEGER NOT NULL DEFAULT 2,
  zone TEXT DEFAULT 'indoor',
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'waiting',
  notified_at TEXT,
  seated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_waitlist_tenant_status ON waitlist(tenant_id, status, created_at);

CREATE TRIGGER update_reservations_timestamp
AFTER UPDATE ON reservations
BEGIN
    UPDATE reservations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- =====================================================
-- ORDER_ITEMS TABLE (normalised line items for KDS)
-- =====================================================
CREATE TABLE order_items (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    subtotal INTEGER NOT NULL,
    modifiers TEXT,      -- JSON: {"size":"L","ice":"less"}
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);

-- =====================================================
-- TRIGGERS FOR updated_at
-- =====================================================
CREATE TRIGGER update_menu_items_timestamp
AFTER UPDATE ON menu_items
BEGIN
    UPDATE menu_items SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER update_customers_timestamp
AFTER UPDATE ON customers
BEGIN
    UPDATE customers SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER update_orders_timestamp
AFTER UPDATE ON orders
BEGIN
    UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TRIGGER update_payments_timestamp
AFTER UPDATE ON payments
BEGIN
    UPDATE payments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- =====================================================
-- CONTACT MESSAGES TABLE
-- =====================================================
CREATE TABLE contact_messages (
    id TEXT PRIMARY KEY,
    tenant_id TEXT,
    classification TEXT CHECK (classification IN ('contact', 'chat')),
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    category TEXT,
    content TEXT NOT NULL,
    status TEXT DEFAULT 'unread',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================
-- REVIEWS TABLE
-- =====================================================
CREATE TABLE reviews (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    order_id TEXT,
    customer_id TEXT,
    customer_name TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    tags TEXT DEFAULT '[]',
    status TEXT DEFAULT 'published',
    is_approved INTEGER DEFAULT 1,
    is_visible INTEGER DEFAULT 1,
    helpful_count INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS customer_favorites (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    customer_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, customer_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_favorites_lookup
    ON customer_favorites (tenant_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS review_helpful_votes (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    review_id TEXT NOT NULL,
    voter_key TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (tenant_id, review_id, voter_key)
);

CREATE INDEX IF NOT EXISTS idx_review_helpful_votes_review
    ON review_helpful_votes (tenant_id, review_id);

-- =====================================================
-- LOYALTY TABLES — Full tiered loyalty + cashback system
-- =====================================================

-- Replace legacy loyalty tables with current schema
DROP TABLE IF EXISTS loyalty_members;
DROP TABLE IF EXISTS loyalty_transactions;
DROP TABLE IF EXISTS loyalty_tiers;
DROP TABLE IF EXISTS loyalty_rewards;

-- Cashback wallet per customer
CREATE TABLE IF NOT EXISTS cashback_wallets (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL UNIQUE,
    balance INTEGER DEFAULT 0,
    total_earned INTEGER DEFAULT 0,
    total_spent INTEGER DEFAULT 0,
    lifetime_earned INTEGER DEFAULT 0,
    lifetime_spent INTEGER DEFAULT 0,
    tier TEXT DEFAULT 'Member',
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
);

-- Cashback transaction log
CREATE TABLE IF NOT EXISTS cashback_transactions (
    id TEXT PRIMARY KEY,
    wallet_id TEXT NOT NULL,
    customer_id TEXT,
    order_id TEXT,
    type TEXT NOT NULL,  -- earn, spend, expire, refund, bonus, referral
    amount INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    multiplier_applied REAL DEFAULT 1.0,
    description TEXT,
    campaign_id TEXT,
    expires_at TEXT,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (wallet_id) REFERENCES cashback_wallets(id)
);

-- Loyalty tier definitions
CREATE TABLE IF NOT EXISTS loyalty_tiers (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    tier_name TEXT NOT NULL,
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
    PRIMARY KEY (tenant_id, tier_name)
);

-- Loyalty points transaction log
CREATE TABLE IF NOT EXISTS loyalty_point_logs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    order_id TEXT,
    points_change INTEGER NOT NULL,
    points INTEGER DEFAULT 0,
    reason TEXT,
    balance_after INTEGER NOT NULL,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
);

-- Reward catalog
CREATE TABLE IF NOT EXISTS rewards (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    point_cost INTEGER NOT NULL,
    discount_type TEXT DEFAULT 'percent',  -- percent, fixed
    discount_value INTEGER NOT NULL,
  min_order INTEGER DEFAULT 0,
    image_url TEXT,
    stock INTEGER DEFAULT -1,  -- -1 = unlimited
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- User's redeemed rewards
CREATE TABLE IF NOT EXISTS user_rewards (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    reward_id TEXT NOT NULL,
    code TEXT NOT NULL,
    status TEXT DEFAULT 'active',  -- active, used, expired
    expires_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id),
    FOREIGN KEY (reward_id) REFERENCES rewards(id)
);

-- =====================================================
-- PROMOTIONS TABLE
-- =====================================================
CREATE TABLE IF NOT EXISTS promotions (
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
  tenant_id TEXT NOT NULL DEFAULT 'default',
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS promotion_usages (
  id TEXT PRIMARY KEY,
  promotion_id TEXT NOT NULL,
  customer_id TEXT,
  order_id TEXT UNIQUE,
  discount_amount REAL NOT NULL DEFAULT 0,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS promotion_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  promotion_id TEXT,
  code TEXT NOT NULL,
  order_id TEXT UNIQUE NOT NULL,
  customer_id TEXT,
  customer_phone TEXT,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  order_total INTEGER NOT NULL DEFAULT 0,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  redeemed_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_order ON promotion_redemptions(order_id);
CREATE INDEX IF NOT EXISTS idx_promotion_redemptions_code ON promotion_redemptions(code, tenant_id);

INSERT OR IGNORE INTO promotions (id, code, name, type, value, percent, max_discount, min_order, usage_limit, usage_count, starts_at, expires_at, is_active, tenant_id)
VALUES ('promo_welcome', 'WELCOME', 'Ưu đãi khách hàng mới (-10%, tối đa 30.000đ)', 'percent', 10, 10, 30000, 0, 0, 0, NULL, NULL, 1, 'default');

CREATE TABLE IF NOT EXISTS bonus_campaigns (
  id TEXT PRIMARY KEY,
  code TEXT,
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
  UNIQUE(tenant_id, code)
);

CREATE TABLE IF NOT EXISTS signup_bonus_log (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  bonus_vnd INTEGER NOT NULL DEFAULT 0,
  amount_vnd INTEGER NOT NULL DEFAULT 0,
  wallet_tx_id TEXT,
  phone TEXT,
  ip_hint TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(customer_id, campaign_id)
);

CREATE TABLE IF NOT EXISTS loyalty_audit_log (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  staff_id TEXT,
  action TEXT,
  event_type TEXT NOT NULL DEFAULT 'audit',
  amount_vnd INTEGER NOT NULL DEFAULT 0,
  metadata TEXT,
  points_delta INTEGER NOT NULL DEFAULT 0,
  points_after INTEGER NOT NULL DEFAULT 0,
  cashback_delta INTEGER NOT NULL DEFAULT 0,
  cashback_after INTEGER NOT NULL DEFAULT 0,
  tier_before TEXT,
  tier_after TEXT,
  order_id TEXT,
  campaign_id TEXT,
  note TEXT,
  actor TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- =====================================================
-- REFERRALS SYSTEM — "Giới thiệu bạn nhận 200 points"
-- =====================================================

-- Referral codes: one unique code per customer
CREATE TABLE IF NOT EXISTS referral_codes (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL,
    code TEXT NOT NULL,
    times_used INTEGER DEFAULT 0,
    uses_count INTEGER DEFAULT 0,
    max_uses INTEGER DEFAULT 50,
    total_points_earned INTEGER DEFAULT 0,
    total_cashback_earned_vnd INTEGER DEFAULT 0,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id),
    UNIQUE(tenant_id, customer_id),
    UNIQUE(tenant_id, code)
);

CREATE INDEX idx_referral_codes_customer ON referral_codes(customer_id);
CREATE INDEX idx_referral_codes_code ON referral_codes(code);

-- Tenant-scoped key/value settings (per-store feature opt-outs read at runtime)
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_tenant_key ON settings(tenant_id, key);

-- Referral tracking: records each successful referral
CREATE TABLE IF NOT EXISTS referrals (
    id TEXT PRIMARY KEY,
    referrer_id TEXT NOT NULL,
    referred_customer_id TEXT,
    referee_id TEXT,
    referral_code TEXT NOT NULL,
    points_awarded INTEGER DEFAULT 200,
    cashback_awarded_vnd INTEGER DEFAULT 0,
    referrer_reward INTEGER DEFAULT 10000,
    referee_reward INTEGER DEFAULT 5000,
    first_order_id TEXT,
    first_order_amount REAL,
    bonus_type TEXT DEFAULT 'cashback',
    reward_paid_at TEXT,
    rewarded_at TEXT,
    status TEXT DEFAULT 'pending',
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (referrer_id) REFERENCES customers(id),
    FOREIGN KEY (referred_customer_id) REFERENCES customers(id)
);

CREATE INDEX idx_referrals_referrer ON referrals(referrer_id);
CREATE INDEX idx_referrals_referred ON referrals(referred_customer_id);

-- =====================================================
-- STAFF_SHIFTS TABLE
-- =====================================================
CREATE TABLE IF NOT EXISTS staff_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT,
  staff_id TEXT,
  operating_unit_id TEXT DEFAULT 'main_store',
  clock_in TEXT,
  clock_out TEXT,
  hours_worked REAL,
  attendance_state TEXT,
  start_time TEXT,
  end_time TEXT,
  staff_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',
  date TEXT NOT NULL,
  shift TEXT NOT NULL,
  status TEXT DEFAULT 'open',
  opening_cash REAL DEFAULT 0,
  expected_cash REAL,
  actual_cash REAL,
  cash_variance REAL,
  total_sales REAL DEFAULT 0,
  cash_sales REAL DEFAULT 0,
  online_sales REAL DEFAULT 0,
  order_count INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX idx_staff_shifts_one_active ON staff_shifts(tenant_id, staff_id)
  WHERE tenant_id IS NOT NULL AND staff_id IS NOT NULL AND clock_in IS NOT NULL AND clock_out IS NULL;
CREATE INDEX idx_staff_shifts_tenant_date ON staff_shifts(tenant_id, date);

-- =====================================================
-- STAFF SOP CHECKLISTS (templates → runs → run items)
-- Mirrors worker/db/migrations/20261024_01_sop_checklists.sql so a fresh
-- bootstrap carries the same executable form as the live database.
-- =====================================================
CREATE TABLE IF NOT EXISTS sop_templates (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    source TEXT NOT NULL DEFAULT 'SOP01',
    shift_type TEXT NOT NULL DEFAULT 'any',
    applicable_roles TEXT NOT NULL DEFAULT 'owner,manager,staff',
    version INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sop_templates_tenant_code ON sop_templates(tenant_id, code);
CREATE INDEX IF NOT EXISTS idx_sop_templates_shift ON sop_templates(tenant_id, shift_type, is_active);

CREATE TABLE IF NOT EXISTS sop_template_items (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    template_id TEXT NOT NULL,
    label TEXT NOT NULL,
    description TEXT,
    order_index INTEGER NOT NULL DEFAULT 0,
    is_critical INTEGER NOT NULL DEFAULT 0,
    requires_note INTEGER NOT NULL DEFAULT 0,
    requires_value INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_template_items_order ON sop_template_items(tenant_id, template_id, order_index);

CREATE TABLE IF NOT EXISTS sop_runs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    template_id TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    shift_id TEXT,
    staff_id TEXT NOT NULL,
    staff_name TEXT,
    shift_type TEXT NOT NULL DEFAULT 'any',
    status TEXT NOT NULL DEFAULT 'in_progress',
    scheduled_date TEXT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    abandoned_reason TEXT,
    reminder_sent_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_runs_tenant_day ON sop_runs(tenant_id, scheduled_date, status);
CREATE INDEX IF NOT EXISTS idx_sop_runs_staff ON sop_runs(tenant_id, staff_id, started_at);
CREATE INDEX IF NOT EXISTS idx_sop_runs_shift ON sop_runs(tenant_id, shift_id);
CREATE INDEX IF NOT EXISTS idx_sop_runs_template ON sop_runs(tenant_id, template_id);

CREATE TABLE IF NOT EXISTS sop_run_items (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    run_id TEXT NOT NULL,
    template_item_id TEXT NOT NULL,
    is_checked INTEGER NOT NULL DEFAULT 0,
    checked_at TEXT,
    checked_by TEXT,
    note TEXT,
    value REAL,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_run_items_run ON sop_run_items(tenant_id, run_id, is_checked);
CREATE INDEX IF NOT EXISTS idx_sop_run_items_tmpl ON sop_run_items(tenant_id, template_item_id);

CREATE TABLE IF NOT EXISTS sop_violations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    staff_id TEXT NOT NULL,
    staff_name TEXT,
    category TEXT NOT NULL,
    is_serious INTEGER NOT NULL DEFAULT 0,
    description TEXT,
    occurred_at TEXT,
    recorded_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'recorded',
    discipline_step TEXT,
    confirmed_by TEXT,
    confirmed_at TEXT,
    applied_by TEXT,
    applied_at TEXT,
    appeal_explanation TEXT,
    audit_log_id TEXT,
    closed_at TEXT,
    sanction_note TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sop_violations_tenant_staff ON sop_violations(tenant_id, staff_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_sop_violations_status ON sop_violations(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_sop_violations_month ON sop_violations(tenant_id, strftime('%Y-%m', occurred_at), staff_id);

-- Recurring-duty reminder ledger. Kept apart from sop_runs because a run is
-- checklist work with a fixed status set, while a reminder is an obligation
-- about a duty that need not have been started yet.
--
-- Deduplication is by (tenant_id, kind, day_key): the scheduled task runs every
-- five minutes, and each pass must not append a second copy of the same notice.
-- One row per duty per day is therefore the whole rule — a repeat pass finds the
-- existing row and writes nothing.
CREATE TABLE IF NOT EXISTS sop_reminders (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  template_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  day_key TEXT NOT NULL,
  run_id TEXT,
  staff_id TEXT,
  staff_name TEXT,
  sent_at TEXT NOT NULL,
  acknowledged_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sop_reminders_dedup ON sop_reminders(tenant_id, template_id, kind, day_key, COALESCE(run_id, ''));
CREATE INDEX IF NOT EXISTS idx_sop_reminders_run ON sop_reminders(tenant_id, run_id);
CREATE INDEX IF NOT EXISTS idx_sop_reminders_open ON sop_reminders(tenant_id, acknowledged_at, sent_at);

-- Unmapped historical recruitment/contact/customer rows are never implicitly assigned to the pilot.
CREATE TABLE IF NOT EXISTS recruitment_applications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  birth_year TEXT,
  position TEXT NOT NULL DEFAULT 'barista',
  shifts TEXT NOT NULL DEFAULT '[]',
  experience TEXT DEFAULT 'none',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_recruitment_tenant_created ON recruitment_applications(tenant_id, created_at);
CREATE INDEX idx_contact_tenant_classification_phone ON contact_messages(tenant_id, classification, phone);
CREATE INDEX idx_customers_tenant ON customers(tenant_id);

-- Claims and their entity INSERT commit together; metadata contains no form payload.
CREATE TABLE resource_creation_requests (
  scope_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK(resource_type IN ('customer', 'recruitment')),
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- =====================================================
-- SUBSCRIPTION TABLES (Container Lease Billing)
-- =====================================================
CREATE TABLE IF NOT EXISTS subscription_plans (
    tenant_id TEXT NOT NULL DEFAULT 'default',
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
  UNIQUE(tenant_id, slug)
);
CREATE TABLE IF NOT EXISTS subscriptions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES subscription_plans(id),
  customer_id TEXT,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  container_number TEXT,
  zone TEXT NOT NULL DEFAULT 'indoor',
  status TEXT NOT NULL DEFAULT 'active',
  billing_cycle TEXT DEFAULT 'monthly',
  current_period_start TEXT NOT NULL,
  current_period_end TEXT NOT NULL,
  next_billing_date TEXT NOT NULL,
  amount_vnd INTEGER NOT NULL,
  deposit_paid INTEGER DEFAULT 0,
  deposit_vnd INTEGER DEFAULT 0,
  notes TEXT DEFAULT '',
  cancelled_at TEXT,
  cancellation_reason TEXT,
  paused_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS subscription_invoices (
    tenant_id TEXT NOT NULL DEFAULT 'default',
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
  UNIQUE(tenant_id, invoice_number)
);
CREATE TABLE IF NOT EXISTS mrr_snapshots (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  snapshot_date TEXT NOT NULL,
  mrr_vnd INTEGER NOT NULL DEFAULT 0,
  arr_vnd INTEGER NOT NULL DEFAULT 0,
  active_subscriptions INTEGER NOT NULL DEFAULT 0,
  new_subscriptions_month INTEGER NOT NULL DEFAULT 0,
  churned_subscriptions_month INTEGER NOT NULL DEFAULT 0,
  expansion_mrr_vnd INTEGER DEFAULT 0,
  contraction_mrr_vnd INTEGER DEFAULT 0,
  churn_rate_pct REAL DEFAULT 0,
  avg_contract_value_vnd INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tenant_id, snapshot_date)
);
CREATE TABLE IF NOT EXISTS erpnext_sync_logs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  method TEXT NOT NULL DEFAULT 'POST',
  endpoint TEXT NOT NULL,
  request_body TEXT,
  response_body TEXT,
  error TEXT,
  latency_ms INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  retry_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS erpnext_mappings (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT NOT NULL,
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
  erpnext_invoice_id TEXT,
  PRIMARY KEY (tenant_id, id)
);
CREATE TABLE IF NOT EXISTS notification_audit_log (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  order_id TEXT,
  customer_id TEXT,
  channel TEXT NOT NULL,
  recipient TEXT,
  phone TEXT,
  template TEXT,
  template_id TEXT,
  template_key TEXT,
  message_type TEXT,
  data TEXT,
  payload TEXT,
  response TEXT,
  provider_response TEXT,
  error TEXT,
  error_message TEXT,
  retry_count INTEGER DEFAULT 0,
  event_id TEXT,
  idempotency_key TEXT,
  correlation_id TEXT,
  provider TEXT,
  latency_ms INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subscription_plans_slug ON subscription_plans(slug);
CREATE INDEX IF NOT EXISTS idx_subscription_plans_active ON subscription_plans(is_active);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_zone ON subscriptions(zone);
CREATE INDEX IF NOT EXISTS idx_subscriptions_customer ON subscriptions(customer_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_next_billing ON subscriptions(next_billing_date);
CREATE INDEX IF NOT EXISTS idx_invoices_subscription ON subscription_invoices(subscription_id);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON subscription_invoices(status);
CREATE INDEX IF NOT EXISTS idx_mrr_snapshots_date ON mrr_snapshots(snapshot_date);
CREATE INDEX IF NOT EXISTS idx_mrr_snapshots_tenant_date ON mrr_snapshots(tenant_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_logs_status ON erpnext_sync_logs(status, retry_count);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_local ON erpnext_mappings(local_type, local_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_local ON erpnext_mappings(tenant_id, local_type, local_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_erpnext ON erpnext_mappings(tenant_id, erpnext_id);
CREATE INDEX IF NOT EXISTS idx_notification_audit_log_channel ON notification_audit_log(channel, created_at);

-- =====================================================
-- SUBSCRIPTION TRIGGERS
-- =====================================================
CREATE TRIGGER IF NOT EXISTS update_subscription_plans_timestamp
AFTER UPDATE ON subscription_plans
FOR EACH ROW
BEGIN
  UPDATE subscription_plans SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS update_subscriptions_timestamp
AFTER UPDATE ON subscriptions
FOR EACH ROW
BEGIN
  UPDATE subscriptions SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS set_next_billing_on_insert
AFTER INSERT ON subscriptions
FOR EACH ROW
BEGIN
  UPDATE subscriptions SET next_billing_date = NEW.current_period_end WHERE id = NEW.id;
END;
CREATE INDEX IF NOT EXISTS idx_invoices_period ON subscription_invoices(period_start, period_end);

-- =====================================================
-- PUSH SUBSCRIPTIONS TABLE (Web Push API)
-- =====================================================
CREATE TABLE IF NOT EXISTS push_subscriptions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT,
  endpoint TEXT NOT NULL UNIQUE,
  auth_key TEXT NOT NULL,
  p256dh_key TEXT NOT NULL,
  user_agent TEXT,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TRIGGER IF NOT EXISTS update_push_subscriptions_timestamp
AFTER UPDATE ON push_subscriptions
FOR EACH ROW
BEGIN
  UPDATE push_subscriptions SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_role ON push_subscriptions(role);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint ON push_subscriptions(endpoint);

-- =====================================================
-- CHECKINS TABLE (daily check-in rewards)
-- =====================================================
CREATE TABLE IF NOT EXISTS checkins (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  customer_id TEXT NOT NULL,
  customer_name TEXT,
  checkin_date TEXT NOT NULL,          -- YYYY-MM-DD
  checkin_time TEXT NOT NULL,
  reward_amount INTEGER NOT NULL DEFAULT 5000,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending, approved, rejected
  staff_id TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_customer_date ON checkins(tenant_id, customer_id, checkin_date);
CREATE INDEX IF NOT EXISTS idx_checkins_date ON checkins(checkin_date);

-- =====================================================
-- USERS TABLE (staff accounts, tip attribution via orders.updated_by)
-- =====================================================
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',  -- owner, manager, staff, waiter
  phone TEXT,
  tenant_id TEXT,
  is_active INTEGER DEFAULT 1,
  -- Staff session invalidation counter, kept in step with
  -- db/migrations/20261022_01_staff_auth_version.sql: the request-time session
  -- gate compares the account's value against the token's claim on every
  -- request, so a fresh database has to carry the same default that column
  -- gives existing rows.
  auth_version INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT, -- Staff credentials; verified legacy KV imports only
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS staff_login_identities (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  email TEXT NOT NULL,
  staff_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  PRIMARY KEY (tenant_id, email)
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);

-- =====================================================
-- CAMPAIGN ENGINE — logs + per-trigger configs
-- =====================================================
CREATE TABLE IF NOT EXISTS campaign_configs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  trigger TEXT PRIMARY KEY,
  is_active INTEGER NOT NULL DEFAULT 1,
  channels TEXT NOT NULL DEFAULT '["sms"]',  -- JSON array of channel slugs
  timing TEXT,  -- optional schedule hint (cron-ish or hours)
  updated_at DATETIME
);

CREATE TABLE IF NOT EXISTS campaign_logs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  trigger TEXT NOT NULL,
  trigger_type TEXT,
  channel TEXT NOT NULL,
  sent_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TEXT DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'sent',  -- sent, failed, skipped
  error TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_campaign_logs_customer ON campaign_logs(customer_id, trigger);
CREATE INDEX IF NOT EXISTS idx_campaign_logs_sent ON campaign_logs(sent_at);
CREATE INDEX IF NOT EXISTS idx_campaign_logs_trigger_type ON campaign_logs(customer_id, trigger_type, created_at);

-- =====================================================
-- CATALOG MODIFIER CONTRACT
-- Canonical hierarchy: modifier_groups -> modifier_choices -> product_modifier_groups
-- =====================================================
CREATE TABLE IF NOT EXISTS modifier_groups (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'single',
  required    INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS modifier_choices (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id           TEXT PRIMARY KEY,
  group_id     TEXT NOT NULL,
  name         TEXT NOT NULL,
  price_delta  INTEGER NOT NULL DEFAULT 0,
  is_default   INTEGER NOT NULL DEFAULT 0,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_available INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (group_id) REFERENCES modifier_groups(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS product_modifier_groups (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  product_id  TEXT NOT NULL,
  group_id    TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_mod_choices_group_avail ON modifier_choices(group_id, is_available);
CREATE INDEX IF NOT EXISTS idx_pm_groups_prod_grp ON product_modifier_groups(product_id, group_id);

-- Fresh bootstrap parity with additive operational migrations. Existing DBs use their migration ledger.
-- 20260913_01_customer_identity_consent_events_visits.sql
-- M1 Customer + Data foundation (v4 pivot): formalize identity, consent,
-- customer events, and visits on top of the existing zero-based
-- `customers` table + `customer_phone` order key.
--
-- Zero-based policy: these tables are ADDITIVE. No existing behavior
-- (guest checkout, loyalty signup, order creation) is altered. New
-- writes are optional enrichment gated by explicit consent.
--
-- All tables CREATE TABLE IF NOT EXISTS (re-run safe).

-- ─────────────────────────────────────────────────────────────────────
-- 1. customer_identities — one row per verified identifier a customer
--    presents (phone, email, zalo, ...). A customer may hold multiple
--    identifiers over time; the identifier that created the row is the
--    canonical one and stays marked is_primary.
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS customer_identities (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,            -- FK customers.id
  identifier_type TEXT NOT NULL,        -- phone | email | zalo | other
  identifier_value TEXT NOT NULL,       -- normalized value
  type TEXT,
  value TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,                     -- ISO timestamp of last verification
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE INDEX IF NOT EXISTS idx_customer_identities_customer
  ON customer_identities(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_identities_value
  ON customer_identities(identifier_type, identifier_value);
CREATE INDEX IF NOT EXISTS idx_customer_identities_type_value
  ON customer_identities(type, value);

-- ─────────────────────────────────────────────────────────────────────
-- 2. consents — granular opt-in records. A consent is only valid when
--    the customer explicitly granted it (source = checkout | signup |
--    setting). CRM writes (tier promotion, outreach, data export) MUST
--    check an active consent row before mutating state.
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS consents (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,            -- FK customers.id
  purpose TEXT NOT NULL,                -- crm | marketing | analytics | erpnext_sync
  granted INTEGER NOT NULL DEFAULT 1,   -- 1 = granted, 0 = revoked
  source TEXT NOT NULL,                 -- checkout | signup | setting | staff
  policy_version TEXT NOT NULL DEFAULT 'v1',
  granted_at TEXT NOT NULL,
  revoked_at TEXT,
  updated_at TEXT,
  created_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE INDEX IF NOT EXISTS idx_consents_customer
  ON consents(customer_id, purpose, granted);

-- ─────────────────────────────────────────────────────────────────────
-- 3. customer_events — append-only log of identity-lifecycle events.
--    The golden-loop spine (v2 §11) reads from here. Never update or
--    delete a row once written; corrections append a new compensating row.
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS customer_events (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,            -- FK customers.id (nullable only for anonymous)
  event_type TEXT NOT NULL,
    -- CustomerIdentified | ConsentGiven | ConsentRevoked |
    -- VisitRecorded | CustomerUpgraded | OrderLinked
  payload TEXT,                         -- JSON event detail
  recorded_at TEXT NOT NULL,            -- ISO event time
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE INDEX IF NOT EXISTS idx_customer_events_customer
  ON customer_events(customer_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_customer_events_type
  ON customer_events(event_type, recorded_at);

-- ─────────────────────────────────────────────────────────────────────
-- 4. visits — materialized store visits (order presential, check-in,
--    reservation completion). Each row is one visit; used by CRM
--    frequency/value queries (v2 §13 the 6 questions).
-- ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS visits (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,            -- FK customers.id
  visited_at TEXT NOT NULL,             -- ISO arrival time
  channel TEXT NOT NULL DEFAULT 'in_store',
    -- in_store | qr_table | online_pickup | online_delivery
  order_id TEXT,                        -- nullable (a visit may have no order)
  spent INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE INDEX IF NOT EXISTS idx_visits_customer
  ON visits(customer_id, visited_at);
CREATE INDEX IF NOT EXISTS idx_visits_date
  ON visits(visited_at);

-- 20260820_08_client_errors.sql
-- SPA uncaught-render reports from the per-route ErrorBoundary.

CREATE TABLE IF NOT EXISTS client_errors (
    id         TEXT PRIMARY KEY,
    route      TEXT,
    message    TEXT,
    stack      TEXT,
    href       TEXT,
    user_agent TEXT,
    ts         TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_client_errors_route ON client_errors(route);
CREATE INDEX IF NOT EXISTS idx_client_errors_ts ON client_errors(ts);
-- 1. Observability: _metrics
CREATE TABLE IF NOT EXISTS _metrics (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  value REAL NOT NULL DEFAULT 1,
  tags TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_metrics_name_created ON _metrics(name, created_at);

-- 2. Observability: _alerts
CREATE TABLE IF NOT EXISTS _alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_key TEXT NOT NULL,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  dispatched INTEGER NOT NULL DEFAULT 0,
  dispatched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_alerts_key_created ON _alerts(alert_key, created_at);


-- 4. Domain Inventory: inventory_items
CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  name_en TEXT,
  category TEXT NOT NULL DEFAULT 'raw_materials',
  unit TEXT NOT NULL DEFAULT 'pcs',
  current_stock REAL NOT NULL DEFAULT 0,
  min_stock REAL NOT NULL DEFAULT 0,
  max_stock REAL NOT NULL DEFAULT 1000,
  cost_per_unit REAL DEFAULT 0,
  supplier TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tenant_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_inventory_items_sku ON inventory_items(sku);
CREATE INDEX IF NOT EXISTS idx_inventory_items_category ON inventory_items(category);
CREATE INDEX IF NOT EXISTS idx_inventory_items_tenant_id ON inventory_items(tenant_id);

-- 5. Domain Inventory: inventory_transactions
CREATE TABLE IF NOT EXISTS inventory_transactions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('in', 'out', 'adjust', 'waste', 'reserve', 'release')),
  quantity REAL NOT NULL,
  reference_id TEXT,
  reference_type TEXT CHECK(reference_type IN ('order', 'purchase', 'adjustment', 'waste_report', 'sync')),
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (item_id) REFERENCES inventory_items(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_item ON inventory_transactions(item_id);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_created ON inventory_transactions(created_at);

-- 6. Domain Inventory: inventory_snapshots
CREATE TABLE IF NOT EXISTS inventory_snapshots (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT (date('now')),
  opening_stock REAL NOT NULL,
  closing_stock REAL NOT NULL,
  FOREIGN KEY (item_id) REFERENCES inventory_items(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_snapshots_item_date ON inventory_snapshots(item_id, date);

-- 7. OpenAPI Inventory: ingredients
CREATE TABLE IF NOT EXISTS ingredients (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'raw_materials',
  unit TEXT NOT NULL DEFAULT 'pcs',
  cost_per_unit REAL DEFAULT 0,
  current_stock REAL NOT NULL DEFAULT 0,
  min_stock REAL NOT NULL DEFAULT 0,
  max_stock REAL NOT NULL DEFAULT 1000,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tenant_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_ingredients_sku ON ingredients(sku);
CREATE INDEX IF NOT EXISTS idx_ingredients_category ON ingredients(category);

-- 8. OpenAPI Inventory: stock_movements
CREATE TABLE IF NOT EXISTS stock_movements (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  ingredient_id TEXT NOT NULL,
  type TEXT NOT NULL,
  quantity REAL NOT NULL,
  reference_id TEXT,
  reference_type TEXT,
  notes TEXT,
  created_by TEXT,
  unit_cost REAL DEFAULT 0,
  receipt_key TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ingredient ON stock_movements(ingredient_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);

-- 9. OpenAPI Inventory: suppliers
CREATE TABLE IF NOT EXISTS suppliers (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_person TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  tax_id TEXT,
  payment_terms TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);

-- 10. OpenAPI Inventory: purchase_orders
CREATE TABLE IF NOT EXISTS purchase_orders (
    tenant_id TEXT NOT NULL DEFAULT 'default',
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
  UNIQUE(tenant_id, po_number),
  FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders(supplier_id);
CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status);

-- 11. OpenAPI Inventory: purchase_order_items
CREATE TABLE IF NOT EXISTS purchase_order_items (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_price REAL NOT NULL,
  total_price REAL NOT NULL,
  received_quantity REAL DEFAULT 0,
  FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE,
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_po_items_po ON purchase_order_items(purchase_order_id);

-- 12. Recipe / BOM & Waste
CREATE TABLE IF NOT EXISTS recipes (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  item_id TEXT,
  ingredient_id TEXT,
  quantity REAL DEFAULT 0,
  name TEXT,
  instructions TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recipes_product ON recipes(product_id);

CREATE TABLE IF NOT EXISTS recipe_items (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL,
  ingredient_id TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT 'g',
  FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE,
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_recipe_items_recipe ON recipe_items(recipe_id);

CREATE TABLE IF NOT EXISTS waste_log (
  id TEXT PRIMARY KEY,
  ingredient_id TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL,
  reason TEXT NOT NULL,
  recorded_by TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_waste_log_ingredient ON waste_log(ingredient_id);

-- 13. Payment Reconciliation Jobs (durable lease & retry ledger for pending PayOS attempts)
CREATE TABLE IF NOT EXISTS payment_reconciliation_jobs (
  payment_id TEXT PRIMARY KEY,
  next_attempt_at TEXT NOT NULL,
  lease_until TEXT,
  lease_owner TEXT,
  last_checked_at TEXT,
  last_outcome TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_payment_reconcile_due
  ON payment_reconciliation_jobs(next_attempt_at, lease_until);

-- 14. OpenAPI Auth Sessions & Trusted Devices
CREATE TABLE IF NOT EXISTS sessions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL DEFAULT '',
  refresh_token_hash TEXT NOT NULL DEFAULT '',
  access_token TEXT,
  refresh_token TEXT,
  is_trusted_device INTEGER NOT NULL DEFAULT 0,
  device_fingerprint TEXT,
  device_name TEXT,
  device_info TEXT,
  ip_address TEXT,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  last_active_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_refresh_token ON sessions(refresh_token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_access_token ON sessions(access_token);
CREATE INDEX IF NOT EXISTS idx_sessions_refresh_token_value ON sessions(refresh_token);

CREATE TABLE IF NOT EXISTS trusted_devices (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  device_id TEXT,
  device_name TEXT,
  fingerprint TEXT,
  name TEXT,
  platform TEXT,
  browser TEXT,
  ip TEXT,
  is_trusted INTEGER NOT NULL DEFAULT 1,
  trusted_at TEXT DEFAULT (datetime('now')),
  last_used_at TEXT DEFAULT (datetime('now')),
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT,
  UNIQUE(user_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_user ON trusted_devices(user_id, device_id);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_user_fingerprint ON trusted_devices(user_id, fingerprint);

-- 15. OpenAPI Cron Jobs & Cron Runs
CREATE TABLE IF NOT EXISTS cron_jobs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  cron_expression TEXT NOT NULL,
  handler TEXT NOT NULL,
  payload TEXT,
  timeout_seconds INTEGER DEFAULT 300,
  max_retries INTEGER DEFAULT 3,
  retry_delay_seconds INTEGER DEFAULT 60,
  is_active INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  location_id TEXT,
  last_run_at TEXT,
  next_run_at TEXT,
  success_count INTEGER DEFAULT 0,
  failure_count INTEGER DEFAULT 0,
  last_status TEXT,
  last_error TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_active_status ON cron_jobs(is_active, status);

CREATE TABLE IF NOT EXISTS cron_runs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  payload TEXT,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  duration_ms INTEGER DEFAULT 0,
  attempt INTEGER DEFAULT 1,
  output TEXT,
  error TEXT,
  triggered_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cron_runs_job_started ON cron_runs(job_id, started_at);

-- 16. DinDin Kiosk, Mautic Enrollments, Shift Reconciliations, Expenses & Webhook Logs
CREATE TABLE IF NOT EXISTS dindin_config (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id INTEGER PRIMARY KEY,
  config TEXT NOT NULL DEFAULT '{"menu":{"sections":[]},"settings":{}}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS dindin_cart (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  session_id TEXT PRIMARY KEY,
  raw TEXT NOT NULL DEFAULT '{"items":[],"total":0}',
  cart TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dindin_cart_updated_at ON dindin_cart(updated_at);

CREATE TABLE IF NOT EXISTS campaign_enrollments (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  campaign_type TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  mautic_contact_id TEXT,
  status TEXT NOT NULL DEFAULT 'enrolled',
  enrolled_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_customer_type
  ON campaign_enrollments(customer_id, campaign_type, created_at);

CREATE TABLE IF NOT EXISTS shift_reconciliations (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL,
  staff_id TEXT NOT NULL DEFAULT '',
  opening_float REAL NOT NULL DEFAULT 0,
  opening_cash REAL NOT NULL DEFAULT 0,
  cash_sales REAL NOT NULL DEFAULT 0,
  cash_refunds REAL NOT NULL DEFAULT 0,
  paid_outs REAL NOT NULL DEFAULT 0,
  expected_cash REAL NOT NULL DEFAULT 0,
  actual_cash REAL NOT NULL DEFAULT 0,
  variance REAL NOT NULL DEFAULT 0,
  variance_amount REAL NOT NULL DEFAULT 0,
  variance_pct REAL NOT NULL DEFAULT 0,
  variance_status TEXT NOT NULL DEFAULT 'balanced',
  status TEXT NOT NULL DEFAULT 'balanced',
  denominations TEXT NOT NULL DEFAULT '{}',
  cash_payment_total REAL NOT NULL DEFAULT 0,
  cash_payout_total REAL NOT NULL DEFAULT 0,
  remitted_cash REAL DEFAULT 0,
  closing_float REAL DEFAULT 0,
  handover_to_staff_id TEXT,
  online_sales_total REAL DEFAULT 0,
  notes TEXT,
  reconciled_by TEXT DEFAULT '',
  approved_by TEXT,
  reconciled_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shift_reconciliations_shift_id
  ON shift_reconciliations(shift_id, created_at);

CREATE TABLE IF NOT EXISTS cash_payouts (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cash_payouts_shift_id
  ON cash_payouts(shift_id, status);

CREATE TABLE IF NOT EXISTS expenses (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  amount REAL NOT NULL DEFAULT 0,
  category TEXT NOT NULL,
  date TEXT NOT NULL,
  description TEXT,
  erpnext_id TEXT,
  sync_status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);

CREATE TABLE IF NOT EXISTS pretix_webhook_log (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER,
  organizer TEXT NOT NULL DEFAULT '',
  event TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL,
  action TEXT NOT NULL,
  payload TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pretix_webhook_log_code
  ON pretix_webhook_log(code, created_at);

-- 17. OpenAPI Table Zones & Audit Logs
CREATE TABLE IF NOT EXISTS table_zones (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  location_id TEXT DEFAULT 'default',
  tenant_id TEXT DEFAULT 'default',
  metadata TEXT DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_table_zones_slug_location
  ON table_zones(slug, location_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT,
  actor_id TEXT,
  actor_name TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  resource TEXT,
  resource_type TEXT,
  resource_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  details TEXT,
  metadata TEXT,
  ip TEXT,
  ip_address TEXT,
  operating_unit_id TEXT,
  tenant_id TEXT DEFAULT 'default',
  status TEXT DEFAULT 'success',
  correlation_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 18. Loyalty Accounts, Tier Configs, Redemptions, Recipe Ingredients, Forecasting, Payment Transactions & Auth Devices
CREATE TABLE IF NOT EXISTS loyalty_accounts (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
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
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tenant_id, customer_id)
);
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_customer
  ON loyalty_accounts(customer_id);

CREATE TABLE IF NOT EXISTS tier_configs (
    tenant_id TEXT NOT NULL DEFAULT 'default',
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
  PRIMARY KEY (tenant_id, tier)
);

CREATE TABLE IF NOT EXISTS loyalty_redemptions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  reward_id TEXT NOT NULL,
  code TEXT,
  points_spent INTEGER NOT NULL DEFAULT 0,
  order_id TEXT,
  status TEXT DEFAULT 'active',
  voucher_code TEXT,
  expires_at TEXT,
  redeemed_at TEXT DEFAULT (datetime('now')),
  used_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_customer
  ON loyalty_redemptions(customer_id, created_at);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL,
  product_id TEXT,
  ingredient_id TEXT NOT NULL,
  item_id TEXT,
  quantity REAL NOT NULL DEFAULT 0,
  unit TEXT DEFAULT 'g',
  waste_percentage REAL DEFAULT 0,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_ingredient
  ON recipe_ingredients(ingredient_id);

CREATE TABLE IF NOT EXISTS inventory_forecast_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  item_sku TEXT NOT NULL,
  item_name TEXT NOT NULL,
  daily_run_rate REAL NOT NULL DEFAULT 0,
  current_stock REAL NOT NULL DEFAULT 0,
  days_of_supply REAL NOT NULL DEFAULT 0,
  risk_level TEXT NOT NULL DEFAULT 'healthy',
  suggested_reorder_qty REAL NOT NULL DEFAULT 0,
  lead_time_days INTEGER NOT NULL DEFAULT 2,
  snapshot_date TEXT DEFAULT (date('now')),
  ai_summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_inventory_forecast_snapshots_tenant
  ON inventory_forecast_snapshots(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS payment_transactions (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  payment_id TEXT,
  order_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'cash',
  method TEXT DEFAULT 'payos',
  amount REAL NOT NULL DEFAULT 0,
  currency TEXT DEFAULT 'VND',
  status TEXT NOT NULL DEFAULT 'pending',
  transaction_id TEXT,
  transaction_ref TEXT,
  gateway_response TEXT,
  raw_payload TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_order_id
  ON payment_transactions(order_id);

CREATE TABLE IF NOT EXISTS email_verifications (
  id TEXT,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  user_id TEXT,
  email TEXT NOT NULL,
  code TEXT NOT NULL,
  token TEXT,
  type TEXT NOT NULL DEFAULT 'verify',
  expires_at TEXT NOT NULL,
  verified INTEGER DEFAULT 0,
  used INTEGER DEFAULT 0,
  verified_at TEXT,
  attempts INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, email, type)
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_id
  ON email_verifications(id);
CREATE INDEX IF NOT EXISTS idx_email_verifications_email
  ON email_verifications(email);
CREATE INDEX IF NOT EXISTS idx_email_verifications_code
  ON email_verifications(email, code);
CREATE INDEX IF NOT EXISTS idx_email_verifications_token
  ON email_verifications(token, type);

CREATE TABLE IF NOT EXISTS staff_devices (
    tenant_id TEXT NOT NULL DEFAULT 'default',
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL,
  device_name TEXT,
  device_token TEXT UNIQUE NOT NULL,
  pin_hash TEXT NOT NULL DEFAULT '',
  role TEXT DEFAULT 'staff',
  is_active INTEGER DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_staff_devices_token
  ON staff_devices(device_token);
CREATE INDEX IF NOT EXISTS idx_staff_devices_staff_id
  ON staff_devices(staff_id);

-- 19. Production D1 Canonical Parity Tables & Columns
CREATE TABLE IF NOT EXISTS ai_barista_interactions ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', customer_id TEXT, customer_phone TEXT, query_prompt TEXT, preferences_json TEXT, recommended_product_id TEXT NOT NULL, recommended_product_name TEXT NOT NULL, engine_used TEXT NOT NULL DEFAULT 'deterministic', feedback TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS ai_product_affinities ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', item_a TEXT NOT NULL, item_b TEXT NOT NULL, co_occurrence_count INTEGER NOT NULL DEFAULT 1, affinity_score REAL NOT NULL DEFAULT 0.0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS birthday_redemptions ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, discount_percent INTEGER NOT NULL DEFAULT 15, order_id TEXT, redeemed_at TEXT NOT NULL DEFAULT (datetime('now')), FOREIGN KEY (customer_id) REFERENCES customers(id) );
CREATE TABLE IF NOT EXISTS category_stations ( tenant_id TEXT NOT NULL DEFAULT 'default', category_id TEXT NOT NULL, station_id TEXT NOT NULL, PRIMARY KEY (category_id, station_id));
CREATE TABLE IF NOT EXISTS container_telemetry_logs ( id TEXT PRIMARY KEY, container_id TEXT NOT NULL, tenant_id TEXT NOT NULL DEFAULT 'default', power_source TEXT NOT NULL, battery_percentage REAL, ambient_temp_celsius REAL NOT NULL, kds_online INTEGER NOT NULL DEFAULT 1, network_ping_ms INTEGER DEFAULT 20, alert_status TEXT NOT NULL DEFAULT 'NORMAL', alert_message TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS customer_support_interactions ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', channel TEXT NOT NULL DEFAULT 'web', customer_phone TEXT, user_query TEXT NOT NULL, detected_intent TEXT NOT NULL, bot_response TEXT NOT NULL, engine_used TEXT NOT NULL DEFAULT 'deterministic', created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS dynamic_pricing_rules ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', name TEXT NOT NULL, rule_type TEXT NOT NULL, discount_percent REAL NOT NULL, target_category TEXT, target_product_id TEXT, min_margin_percent REAL NOT NULL DEFAULT 30.0, days_of_week TEXT NOT NULL DEFAULT '1,2,3,4,5', start_time TEXT NOT NULL, end_time TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS erpnext_product_sync ( tenant_id TEXT NOT NULL DEFAULT 'default', product_id TEXT NOT NULL, erpnext_product_id INTEGER NOT NULL, last_synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, erpnext_write_date TEXT, cached_stock INTEGER, cached_price REAL, erpnext_item_code TEXT, erpnext_modified TEXT, PRIMARY KEY (tenant_id, product_id));
CREATE TABLE IF NOT EXISTS erpnext_sync_log ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, method TEXT NOT NULL DEFAULT 'POST', endpoint TEXT NOT NULL, request_body TEXT, response_body TEXT, error TEXT, status TEXT NOT NULL DEFAULT 'pending', retry_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS erpnext_sync_queue ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, erpnext_id TEXT, action TEXT NOT NULL, payload TEXT NOT NULL, status TEXT DEFAULT 'pending', error_message TEXT, attempts INTEGER DEFAULT 0, next_retry_at TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS erpnext_webhook_log ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, doctype TEXT NOT NULL, docname TEXT NOT NULL, action TEXT NOT NULL, payload TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS franchise_locations ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', code TEXT NOT NULL, name TEXT NOT NULL, address TEXT, city TEXT DEFAULT 'Sa Đéc', phone TEXT, royalty_percentage REAL DEFAULT 5.0, status TEXT DEFAULT 'active', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), UNIQUE(tenant_id, code) );
CREATE INDEX IF NOT EXISTS idx_franchise_locations_tenant_id ON franchise_locations(tenant_id);
CREATE TABLE IF NOT EXISTS frigate_events ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, camera TEXT NOT NULL, label TEXT NOT NULL, start_time REAL NOT NULL, end_time REAL, score REAL, payload TEXT, received_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS ha_automation_log ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, automation_id TEXT NOT NULL, trigger_entity TEXT, payload TEXT, result TEXT, executed_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS ha_device_states ( id INTEGER PRIMARY KEY AUTOINCREMENT, entity_id TEXT NOT NULL, state TEXT NOT NULL, attributes TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', last_changed TEXT DEFAULT (datetime('now')), last_updated TEXT DEFAULT (datetime('now')), UNIQUE(tenant_id, entity_id) );
CREATE TABLE IF NOT EXISTS happy_hour_windows (id TEXT PRIMARY KEY, name TEXT NOT NULL, day_of_week INTEGER NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, discount_rate REAL NOT NULL DEFAULT 0, apply_to TEXT NOT NULL DEFAULT 'all', apply_ids TEXT, priority INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, tenant_id TEXT NOT NULL DEFAULT 'default', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS kds_stations (id TEXT PRIMARY KEY, name TEXT NOT NULL, categories TEXT NOT NULL DEFAULT '[]', is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS kitchen_stations ( tenant_id TEXT NOT NULL DEFAULT 'default', id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS loyalty_rewards ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, name TEXT NOT NULL, name_en TEXT, description TEXT, points_cost INTEGER NOT NULL DEFAULT 100, points_required INTEGER NOT NULL DEFAULT 100, type TEXT NOT NULL DEFAULT 'voucher', reward_type TEXT NOT NULL DEFAULT 'voucher', value REAL DEFAULT 0, reward_value TEXT DEFAULT '0', menu_item_id TEXT, min_tier TEXT DEFAULT 'bronze', max_redemptions INTEGER, stock INTEGER, current_redemptions INTEGER DEFAULT 0, redeemed_count INTEGER DEFAULT 0, valid_from TEXT, valid_to TEXT, valid_until TEXT, image_url TEXT, terms TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS loyalty_tier_configs ( tenant_id TEXT NOT NULL DEFAULT 'default',  tier TEXT NOT NULL, name TEXT NOT NULL, min_points INTEGER NOT NULL DEFAULT 0, max_points INTEGER, point_multiplier REAL NOT NULL DEFAULT 1.0, points_multiplier REAL NOT NULL DEFAULT 1.0, discount_percent REAL DEFAULT 0, birthday_bonus INTEGER DEFAULT 500, free_shipping INTEGER DEFAULT 0, priority_support INTEGER DEFAULT 0, benefits TEXT DEFAULT '[]', color TEXT, icon TEXT, updated_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (tenant_id, tier) );
CREATE TABLE IF NOT EXISTS loyalty_transactions ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, account_id TEXT, customer_id TEXT, type TEXT NOT NULL, points INTEGER NOT NULL DEFAULT 0, balance_after INTEGER NOT NULL DEFAULT 0, order_id TEXT, reward_id TEXT, description TEXT, reason TEXT, idempotency_key TEXT, created_by TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS menu_modifiers ( tenant_id TEXT NOT NULL DEFAULT 'default', id TEXT PRIMARY KEY, group_id TEXT NOT NULL, option_name TEXT NOT NULL, price_delta INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL DEFAULT 1, updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS mixpost_posts ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', platforms TEXT DEFAULT '[]', media_urls TEXT DEFAULT '[]', source TEXT DEFAULT 'manual', scheduled_at TEXT, published_at TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS mixpost_templates ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, content_template TEXT NOT NULL, accounts TEXT DEFAULT '[]', schedule_cron TEXT NOT NULL DEFAULT '* *', is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS notifications ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT DEFAULT 'info', title_vi TEXT NOT NULL, title_en TEXT NOT NULL, body_vi TEXT, body_en TEXT, data TEXT DEFAULT '{}', read_at TEXT, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS order_item_stations (order_item_id TEXT NOT NULL, station_id TEXT NOT NULL, started_at TEXT, ready_at TEXT, PRIMARY KEY (order_item_id, station_id));
CREATE TABLE IF NOT EXISTS saas_pricing ( id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name_vi TEXT NOT NULL, name_en TEXT NOT NULL, description_vi TEXT, description_en TEXT, price_vnd INTEGER NOT NULL, price_usd REAL, currency TEXT NOT NULL DEFAULT 'VND', billing_period TEXT NOT NULL DEFAULT 'monthly', sort_order INTEGER NOT NULL DEFAULT 0, is_recommended INTEGER NOT NULL DEFAULT 0, features_vi TEXT NOT NULL DEFAULT '[]', features_en TEXT NOT NULL DEFAULT '[]', cta_text_vi TEXT NOT NULL DEFAULT 'Bắt đầu', cta_text_en TEXT NOT NULL DEFAULT 'Get Started', cta_link TEXT NOT NULL DEFAULT '/register', active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS saas_tenants ( template_id TEXT, subdomain TEXT, owner_email TEXT, owner_name TEXT, owner_phone TEXT, config_json TEXT DEFAULT '{}',  id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT, tier TEXT NOT NULL DEFAULT 'BASIC', status TEXT NOT NULL DEFAULT 'trial', owner_user_id TEXT, trial_ends_at TEXT, current_period_end TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sessions ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL DEFAULT '', refresh_token_hash TEXT NOT NULL DEFAULT '', access_token TEXT, refresh_token TEXT, is_trusted_device INTEGER NOT NULL DEFAULT 0, device_fingerprint TEXT, device_name TEXT, device_info TEXT, ip_address TEXT, expires_at TEXT NOT NULL, last_used_at TEXT, last_active_at TEXT DEFAULT (datetime('now')), created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS shift_reconciliations ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, staff_id TEXT NOT NULL DEFAULT '', opening_float REAL NOT NULL DEFAULT 0, opening_cash REAL NOT NULL DEFAULT 0, cash_sales REAL NOT NULL DEFAULT 0, cash_refunds REAL NOT NULL DEFAULT 0, paid_outs REAL NOT NULL DEFAULT 0, expected_cash REAL NOT NULL DEFAULT 0, actual_cash REAL NOT NULL DEFAULT 0, variance REAL NOT NULL DEFAULT 0, variance_amount REAL NOT NULL DEFAULT 0, variance_pct REAL NOT NULL DEFAULT 0, variance_status TEXT NOT NULL DEFAULT 'balanced', status TEXT NOT NULL DEFAULT 'balanced', denominations TEXT NOT NULL DEFAULT '{}', cash_payment_total REAL NOT NULL DEFAULT 0, cash_payout_total REAL NOT NULL DEFAULT 0, notes TEXT, reconciled_by TEXT DEFAULT '', approved_by TEXT, reconciled_at TEXT NOT NULL DEFAULT (datetime('now')), created_at TEXT NOT NULL DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS signup_bonus_log ( id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, campaign_id TEXT NOT NULL, bonus_vnd INTEGER NOT NULL DEFAULT 0, amount_vnd INTEGER NOT NULL DEFAULT 0, wallet_tx_id TEXT, phone TEXT, ip_hint TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', granted_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(customer_id, campaign_id) );
CREATE TABLE IF NOT EXISTS sop_reminders ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', template_id TEXT NOT NULL, kind TEXT NOT NULL, day_key TEXT NOT NULL, run_id TEXT, staff_id TEXT, staff_name TEXT, sent_at TEXT NOT NULL, acknowledged_at TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sop_run_items ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', run_id TEXT NOT NULL, template_item_id TEXT NOT NULL, is_checked INTEGER NOT NULL DEFAULT 0, checked_at TEXT, checked_by TEXT, note TEXT, value REAL, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sop_runs ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', template_id TEXT NOT NULL, template_version INTEGER NOT NULL, shift_id TEXT, staff_id TEXT NOT NULL, staff_name TEXT, shift_type TEXT NOT NULL DEFAULT 'any', status TEXT NOT NULL DEFAULT 'in_progress', scheduled_date TEXT, started_at TEXT NOT NULL, completed_at TEXT, abandoned_reason TEXT, reminder_sent_at TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sop_template_items ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', template_id TEXT NOT NULL, label TEXT NOT NULL, description TEXT, order_index INTEGER NOT NULL DEFAULT 0, is_critical INTEGER NOT NULL DEFAULT 0, requires_note INTEGER NOT NULL DEFAULT 0, requires_value INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sop_templates ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', code TEXT NOT NULL, title TEXT NOT NULL, description TEXT, source TEXT NOT NULL DEFAULT 'SOP01', shift_type TEXT NOT NULL DEFAULT 'any', applicable_roles TEXT NOT NULL DEFAULT 'owner,manager,staff', version INTEGER NOT NULL DEFAULT 1, is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS sop_violations ( id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL DEFAULT 'default', staff_id TEXT NOT NULL, staff_name TEXT, category TEXT NOT NULL, is_serious INTEGER NOT NULL DEFAULT 0, description TEXT, occurred_at TEXT, recorded_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'recorded', discipline_step TEXT, confirmed_by TEXT, confirmed_at TEXT, applied_by TEXT, applied_at TEXT, appeal_explanation TEXT, audit_log_id TEXT, closed_at TEXT, sanction_note TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS stock_movements ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, ingredient_id TEXT NOT NULL, type TEXT NOT NULL, quantity REAL NOT NULL, reference_id TEXT, reference_type TEXT, notes TEXT, created_by TEXT, created_at TEXT DEFAULT (datetime('now')), unit_cost REAL DEFAULT 0, receipt_key TEXT, FOREIGN KEY (ingredient_id) REFERENCES ingredients(id) ON DELETE CASCADE );
CREATE TABLE IF NOT EXISTS subscription_invoices ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL REFERENCES subscriptions(id), amount_vnd INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'VND', status TEXT NOT NULL DEFAULT 'pending', period_start TEXT NOT NULL, period_end TEXT NOT NULL, invoice_number TEXT UNIQUE, paid_at TEXT, payment_method TEXT, payment_ref TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS subscription_plans ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, description TEXT DEFAULT '', container_size TEXT NOT NULL DEFAULT 'standard', monthly_price_vnd INTEGER NOT NULL, deposit_vnd INTEGER DEFAULT 0, features TEXT DEFAULT '[]', max_occupants INTEGER DEFAULT 1, is_popular INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS subscriptions ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES subscription_plans(id), customer_id TEXT, customer_name TEXT NOT NULL, customer_email TEXT NOT NULL, customer_phone TEXT NOT NULL, container_number TEXT, zone TEXT NOT NULL DEFAULT 'indoor', status TEXT NOT NULL DEFAULT 'active', billing_cycle TEXT DEFAULT 'monthly', current_period_start TEXT NOT NULL, current_period_end TEXT NOT NULL, next_billing_date TEXT NOT NULL, amount_vnd INTEGER NOT NULL, deposit_paid INTEGER DEFAULT 0, deposit_vnd INTEGER DEFAULT 0, notes TEXT DEFAULT '', cancelled_at TEXT, cancellation_reason TEXT, paused_at TEXT, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS suppliers ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, name TEXT NOT NULL, contact_person TEXT, email TEXT, phone TEXT, address TEXT, tax_id TEXT, payment_terms TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) , notes TEXT);
CREATE TABLE IF NOT EXISTS table_qr_codes ( tenant_id TEXT NOT NULL DEFAULT 'default',  id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS table_sessions ( tenant_id TEXT NOT NULL DEFAULT 'default', id TEXT PRIMARY KEY, table_id TEXT NOT NULL, customer_id TEXT, customer_name TEXT, customer_phone TEXT, status TEXT NOT NULL DEFAULT 'active', opened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at DATETIME, order_count INTEGER NOT NULL DEFAULT 0, total_amount INTEGER NOT NULL DEFAULT 0, notes TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP, order_id TEXT, current_order_id TEXT, started_at TEXT, ended_at TEXT);
CREATE TABLE IF NOT EXISTS ti_menu_cache ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT NOT NULL, name TEXT NOT NULL, sku TEXT, price REAL DEFAULT 0, active INTEGER DEFAULT 1, cached_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (tenant_id, id) );
CREATE TABLE IF NOT EXISTS ti_order_bridge ( id TEXT PRIMARY KEY, local_order_id TEXT NOT NULL, ti_order_id TEXT, status TEXT NOT NULL, error TEXT, synced_at TEXT, tenant_id TEXT NOT NULL DEFAULT 'default', created_at TEXT DEFAULT (datetime('now')) );
CREATE TABLE IF NOT EXISTS wifi_sessions ( tenant_id TEXT NOT NULL DEFAULT 'default',  id TEXT PRIMARY KEY, client_mac TEXT NOT NULL, ip_address TEXT, phone TEXT, customer_id TEXT, status TEXT NOT NULL, session_timeout INTEGER DEFAULT 3600, authorized_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')) );
ALTER TABLE _alerts ADD COLUMN value REAL;
ALTER TABLE _alerts ADD COLUMN threshold REAL;
ALTER TABLE _alerts ADD COLUMN resolved_at TEXT;
ALTER TABLE bonus_campaigns ADD COLUMN auto_upgrade_tier TEXT;
ALTER TABLE bonus_campaigns ADD COLUMN auto_upgrade_min_spend INTEGER DEFAULT 0;
ALTER TABLE cafe_tables ADD COLUMN seats INTEGER DEFAULT 4;
ALTER TABLE cafe_tables ADD COLUMN notes TEXT;
ALTER TABLE cafe_tables ADD COLUMN current_order_id TEXT;
ALTER TABLE checkins ADD COLUMN streak INTEGER DEFAULT 1;
ALTER TABLE checkins ADD COLUMN points_earned INTEGER DEFAULT 10;
ALTER TABLE customers ADD COLUMN signup_bonus_claimed INTEGER DEFAULT 0;
ALTER TABLE customers ADD COLUMN last_expiry_warning_at TEXT;
ALTER TABLE customers ADD COLUMN cashback_balance REAL DEFAULT 0;
ALTER TABLE customers ADD COLUMN visit_count INTEGER DEFAULT 0;
ALTER TABLE customers ADD COLUMN last_ip TEXT;
ALTER TABLE customers ADD COLUMN tax_id TEXT;
ALTER TABLE customers ADD COLUMN erpnext_id TEXT;
ALTER TABLE customers ADD COLUMN sync_status TEXT DEFAULT 'pending';
ALTER TABLE customers ADD COLUMN erpnext_last_synced TEXT;
ALTER TABLE erpnext_sync_logs ADD COLUMN mapping_id INTEGER;
ALTER TABLE erpnext_sync_logs ADD COLUMN attempt INTEGER;
ALTER TABLE erpnext_sync_logs ADD COLUMN error_message TEXT;
ALTER TABLE ingredients ADD COLUMN supplier_id TEXT;
ALTER TABLE ingredients ADD COLUMN last_restocked_at TEXT;
ALTER TABLE inventory_items ADD COLUMN reorder_point REAL DEFAULT 10;
ALTER TABLE inventory_items ADD COLUMN location TEXT DEFAULT 'main';
ALTER TABLE inventory_items ADD COLUMN expiry_date TEXT;
ALTER TABLE inventory_items ADD COLUMN supplier_id TEXT;
ALTER TABLE inventory_items ADD COLUMN unit_cost REAL DEFAULT 0;
ALTER TABLE inventory_items ADD COLUMN is_active INTEGER DEFAULT 1;
ALTER TABLE inventory_items ADD COLUMN last_restocked_at TEXT;
ALTER TABLE inventory_snapshots ADD COLUMN created_at TEXT;
ALTER TABLE inventory_transactions ADD COLUMN previous_stock REAL DEFAULT 0;
ALTER TABLE inventory_transactions ADD COLUMN new_stock REAL DEFAULT 0;
ALTER TABLE inventory_transactions ADD COLUMN unit_cost REAL DEFAULT 0;
ALTER TABLE inventory_transactions ADD COLUMN reason TEXT;
ALTER TABLE inventory_transactions ADD COLUMN performed_by TEXT;
ALTER TABLE inventory_transactions ADD COLUMN inventory_item_id TEXT;
ALTER TABLE inventory_transactions ADD COLUMN staff_id TEXT;
ALTER TABLE loyalty_audit_log ADD COLUMN ip_address TEXT;
ALTER TABLE loyalty_audit_log ADD COLUMN user_agent TEXT;
ALTER TABLE loyalty_tiers ADD COLUMN points_multiplier REAL DEFAULT 1.0;
ALTER TABLE loyalty_tiers ADD COLUMN perks TEXT DEFAULT '[]';
ALTER TABLE loyalty_tiers ADD COLUMN color TEXT DEFAULT '#CD7F32';
ALTER TABLE loyalty_tiers ADD COLUMN updated_at TEXT;
ALTER TABLE menu_items ADD COLUMN name_en TEXT;
ALTER TABLE menu_items ADD COLUMN sort_order INTEGER DEFAULT 0;
ALTER TABLE mrr_snapshots ADD COLUMN by_zone TEXT DEFAULT '{}';
ALTER TABLE mrr_snapshots ADD COLUMN by_plan TEXT DEFAULT '{}';
ALTER TABLE orders ADD COLUMN reward_code_used TEXT;
ALTER TABLE orders ADD COLUMN staff_id TEXT;
ALTER TABLE orders ADD COLUMN table_number INTEGER;
ALTER TABLE orders ADD COLUMN is_cod INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN fulfillment_type TEXT DEFAULT 'dine_in';
ALTER TABLE orders ADD COLUMN delivery_address TEXT;
ALTER TABLE orders ADD COLUMN promo_code TEXT;
ALTER TABLE orders ADD COLUMN promotion_code TEXT;
ALTER TABLE orders ADD COLUMN discount_amount INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN loyalty_points_awarded INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN loyalty_reversal_at TEXT;
ALTER TABLE payments ADD COLUMN payment_method TEXT;
ALTER TABLE products ADD COLUMN category TEXT;
ALTER TABLE promotion_usages ADD COLUMN idempotency_key TEXT;
ALTER TABLE promotion_usages ADD COLUMN used_at TEXT;
ALTER TABLE promotions ADD COLUMN description TEXT;
ALTER TABLE promotions ADD COLUMN discount_value REAL DEFAULT 0;
ALTER TABLE promotions ADD COLUMN discount_type TEXT DEFAULT 'percentage';
ALTER TABLE promotions ADD COLUMN max_uses INTEGER;
ALTER TABLE promotions ADD COLUMN current_uses INTEGER DEFAULT 0;
ALTER TABLE promotions ADD COLUMN used_count INTEGER DEFAULT 0;
ALTER TABLE promotions ADD COLUMN min_order_value REAL DEFAULT 0;
ALTER TABLE promotions ADD COLUMN max_discount_value REAL;
ALTER TABLE promotions ADD COLUMN valid_from TEXT;
ALTER TABLE promotions ADD COLUMN valid_to TEXT;
ALTER TABLE promotions ADD COLUMN excluded_items TEXT;
ALTER TABLE promotions ADD COLUMN updated_at TEXT;
ALTER TABLE promotions ADD COLUMN start_date TEXT;
ALTER TABLE promotions ADD COLUMN end_date TEXT;
ALTER TABLE promotions ADD COLUMN usage_limit_per_customer INTEGER DEFAULT 0;
ALTER TABLE purchase_order_items ADD COLUMN unit TEXT DEFAULT 'g';
ALTER TABLE purchase_order_items ADD COLUMN po_id TEXT;
ALTER TABLE purchase_order_items ADD COLUMN unit_cost REAL DEFAULT 0;
ALTER TABLE purchase_order_items ADD COLUMN created_at TEXT;
ALTER TABLE purchase_orders ADD COLUMN expected_date TEXT;
ALTER TABLE purchase_orders ADD COLUMN total_amount REAL DEFAULT 0;
ALTER TABLE purchase_orders ADD COLUMN received_date TEXT;
ALTER TABLE purchase_orders ADD COLUMN total_cost REAL DEFAULT 0;
ALTER TABLE purchase_orders ADD COLUMN expected_delivery TEXT;
ALTER TABLE purchase_orders ADD COLUMN received_at TEXT;
ALTER TABLE purchase_orders ADD COLUMN approved_by TEXT;
ALTER TABLE purchase_orders ADD COLUMN received_by TEXT;
ALTER TABLE push_subscriptions ADD COLUMN last_used_at TEXT;
ALTER TABLE push_subscriptions ADD COLUMN device_id TEXT;
ALTER TABLE push_subscriptions ADD COLUMN user_id TEXT;
ALTER TABLE recipes ADD COLUMN is_active INTEGER DEFAULT 1;
ALTER TABLE referrals ADD COLUMN referrer_customer_id TEXT;
ALTER TABLE referrals ADD COLUMN referee_customer_id TEXT;
ALTER TABLE referrals ADD COLUMN referrer_bonus_vnd INTEGER DEFAULT 0;
ALTER TABLE referrals ADD COLUMN referee_bonus_vnd INTEGER DEFAULT 0;
ALTER TABLE reservations ADD COLUMN tenant_id TEXT DEFAULT 'default';
ALTER TABLE reservations ADD COLUMN cal_booking_uid TEXT;
ALTER TABLE reservations ADD COLUMN customer_email TEXT;
ALTER TABLE reservations ADD COLUMN reservation_time TEXT;
ALTER TABLE reservations ADD COLUMN special_requests TEXT;
ALTER TABLE reservations ADD COLUMN phone TEXT;
ALTER TABLE reservations ADD COLUMN pax INTEGER DEFAULT 2;
ALTER TABLE reservations ADD COLUMN reservation_date TEXT;
ALTER TABLE rewards ADD COLUMN name TEXT;
ALTER TABLE rewards ADD COLUMN points_cost INTEGER DEFAULT 100;
ALTER TABLE rewards ADD COLUMN type TEXT DEFAULT 'fixed';
ALTER TABLE rewards ADD COLUMN value REAL DEFAULT 0;
ALTER TABLE rewards ADD COLUMN reward_type TEXT DEFAULT 'fixed';
ALTER TABLE rewards ADD COLUMN reward_value REAL DEFAULT 0;
ALTER TABLE rewards ADD COLUMN min_tier TEXT DEFAULT 'bronze';
ALTER TABLE rewards ADD COLUMN updated_at TEXT;
ALTER TABLE suppliers ADD COLUMN notes TEXT;
ALTER TABLE user_rewards ADD COLUMN redeemed_at TEXT;
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN locale TEXT DEFAULT 'vi';
ALTER TABLE users ADD COLUMN loyalty_tier TEXT DEFAULT 'bronze';
ALTER TABLE users ADD COLUMN loyalty_points INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN avatar_url TEXT;
ALTER TABLE users ADD COLUMN hire_date TEXT;
ALTER TABLE visits ADD COLUMN table_id TEXT;
ALTER TABLE visits ADD COLUMN amount REAL DEFAULT 0;
ALTER TABLE visits ADD COLUMN points_earned INTEGER DEFAULT 0;
ALTER TABLE staff_login_identities ADD COLUMN created_at TEXT DEFAULT (datetime('now'));
ALTER TABLE staff_login_identities ADD COLUMN updated_at TEXT DEFAULT (datetime('now'));
ALTER TABLE staff_shifts ADD COLUMN staff_email TEXT;
ALTER TABLE staff_shifts ADD COLUMN shift_type TEXT;
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD COLUMN full_name TEXT;
ALTER TABLE users ADD COLUMN password_changed_at TEXT;
ALTER TABLE users ADD COLUMN tier TEXT DEFAULT 'Member';
ALTER TABLE users ADD COLUMN total_points INTEGER DEFAULT 0;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  challenge_key TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'default',
  phone TEXT NOT NULL,
  code TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE payments ADD COLUMN provider_reference TEXT;
ALTER TABLE waste_log ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE waste_log ADD COLUMN order_id TEXT;
ALTER TABLE waste_log ADD COLUMN item_id TEXT;
ALTER TABLE consents ADD COLUMN channel TEXT NOT NULL DEFAULT 'all';
ALTER TABLE customers ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN anonymized_at TEXT;
ALTER TABLE orders ADD COLUMN guest_token_hash TEXT;
ALTER TABLE sessions ADD COLUMN revoked_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_ref_uniq ON payments(tenant_id, provider_reference) WHERE provider_reference IS NOT NULL AND provider_reference != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_promotion_usages_idempotency_uniq ON promotion_usages(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_tx_idempotency_uniq ON loyalty_transactions(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_tx_order_item_dedup ON inventory_transactions(tenant_id, reference_type, reference_id, item_id, type) WHERE reference_type = 'order' AND reference_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_active_slot ON reservations(tenant_id, table_id, date, time) WHERE date IS NOT NULL AND time IS NOT NULL AND status IN ('pending', 'confirmed', 'approved', 'seated');
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_active_v1_slot ON reservations(tenant_id, table_id, reservation_date, reservation_time) WHERE reservation_date IS NOT NULL AND reservation_time IS NOT NULL AND status IN ('pending', 'confirmed', 'approved', 'seated');
CREATE INDEX IF NOT EXISTS idx_staff_devices_tenant_staff ON staff_devices(tenant_id, staff_id, is_active);
CREATE INDEX IF NOT EXISTS idx_otp_challenges_tenant_phone ON otp_challenges(tenant_id, phone, expires_at);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_order_status ON payments(tenant_id, order_id, status);
CREATE INDEX IF NOT EXISTS idx_inv_tx_tenant_ref ON inventory_transactions(tenant_id, reference_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_ing ON stock_movements(tenant_id, ingredient_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_order_consumption_dedup ON stock_movements(COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'), reference_id, ingredient_id) WHERE reference_type = 'order' AND type = 'consumption';
CREATE INDEX IF NOT EXISTS idx_loyalty_tx_tenant_cust ON loyalty_transactions(tenant_id, customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_loyalty_logs_tenant_cust ON loyalty_point_logs(tenant_id, customer_id, created_at);
CREATE INDEX IF NOT EXISTS idx_consents_tenant_cust_channel ON consents(tenant_id, customer_id, purpose, channel);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_order ON erpnext_mappings(tenant_id, aura_order_id, sync_status);
CREATE INDEX IF NOT EXISTS idx_waste_log_tenant_order ON waste_log(tenant_id, order_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_status ON cafe_tables(status);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_zone ON cafe_tables(zone);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_transaction_id ON payments(transaction_id);
CREATE INDEX IF NOT EXISTS idx_promo_active ON promotions(is_active);
CREATE INDEX IF NOT EXISTS idx_promo_tenant ON promotions(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_shifts_open ON staff_shifts(clock_out);
CREATE INDEX IF NOT EXISTS idx_shifts_staff ON staff_shifts(staff_email);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
ALTER TABLE orders ADD COLUMN session_id TEXT;
CREATE INDEX IF NOT EXISTS idx_table_sessions_tenant_status ON table_sessions(tenant_id, table_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_tenant_session ON orders(tenant_id, session_id);

-- =====================================================
-- SAAS COMMERCIAL V3 TABLES & TENANT_ID INDEXES
-- =====================================================
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_tenants_subdomain ON saas_tenants(subdomain) WHERE subdomain IS NOT NULL;
-- 3. Tenant Subscriptions (SaaS platform billing, separate from legacy container rentals)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL UNIQUE,
    tier TEXT NOT NULL DEFAULT 'starter',
    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
    status TEXT NOT NULL DEFAULT 'trial',
    trial_ends_at TEXT,
    grace_ends_at TEXT,
    current_period_start TEXT,
    current_period_end TEXT,
    price_vnd INTEGER NOT NULL DEFAULT 199000,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_tenant_id ON tenant_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_subscriptions_status ON tenant_subscriptions(status);

-- -----------------------------------------------------
-- 4. Tenant Branding (storefront, QR, KDS, thermal receipts)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_branding (
    tenant_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    tagline TEXT DEFAULT '',
    logo_url TEXT DEFAULT '',
    primary_color TEXT NOT NULL DEFAULT '#1F2937',
    accent_color TEXT NOT NULL DEFAULT '#D97706',
    address TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    wifi_ssid TEXT DEFAULT '',
    wifi_password TEXT DEFAULT '',
    receipt_footer TEXT DEFAULT 'Cảm ơn quý khách đã ghé thăm!',
    template_id TEXT DEFAULT 'traditional-cafe',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

-- -----------------------------------------------------
-- 5. Tenant Domains (verified custom domains and subdomains)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_domains (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    domain TEXT NOT NULL UNIQUE,
    domain_type TEXT NOT NULL DEFAULT 'custom',
    verification_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    verified_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenant_domains_tenant_id ON tenant_domains(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_domains_status ON tenant_domains(status);

-- -----------------------------------------------------
-- 6. Tenant Payment Configs (merchant PayOS AES-256-GCM encrypted or VietQR)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_payment_configs (
    tenant_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'vietqr',
    payos_client_id_enc TEXT,
    payos_api_key_enc TEXT,
    payos_checksum_key_enc TEXT,
    key_version INTEGER NOT NULL DEFAULT 1,
    bank_bin TEXT,
    bank_account_no TEXT,
    bank_account_name TEXT,
    bank_name TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);

-- -----------------------------------------------------
-- 7. Platform SaaS Billing Invoices & Ledger (separate from merchant beverage payments)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_invoices (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    tier TEXT NOT NULL DEFAULT 'pro',
    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
    amount_vnd INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payos_order_code TEXT UNIQUE,
    checkout_url TEXT,
    paid_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tenant_invoices_tenant_id ON tenant_invoices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_invoices_status ON tenant_invoices(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_invoices_payos_order_code ON tenant_invoices(payos_order_code);

CREATE TABLE IF NOT EXISTS saas_billing_transactions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    subscription_id TEXT,
    plan_id TEXT NOT NULL,
    billing_cycle TEXT NOT NULL DEFAULT 'monthly',
    amount_vnd INTEGER NOT NULL,
    order_code INTEGER NOT NULL UNIQUE,
    provider TEXT NOT NULL DEFAULT 'payos',
    provider_txn_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    checkout_url TEXT,
    raw_webhook_hash TEXT,
    paid_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_saas_billing_txn_tenant ON saas_billing_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_saas_billing_txn_status ON saas_billing_transactions(status);

-- -----------------------------------------------------
-- 8. Platform SaaS Audit Logs (HQ lifecycle actions & tenant changes)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS saas_audit_logs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    actor_user_id TEXT,
    actor_role TEXT,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    reason TEXT,
    created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_saas_audit_logs_tenant ON saas_audit_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_saas_audit_logs_created ON saas_audit_logs(created_at);


CREATE INDEX IF NOT EXISTS idx__metrics_tenant_id ON _metrics(tenant_id);
CREATE INDEX IF NOT EXISTS idx_birthday_redemptions_tenant_id ON birthday_redemptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_campaign_configs_tenant_id ON campaign_configs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_campaign_enrollments_tenant_id ON campaign_enrollments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_campaign_logs_tenant_id ON campaign_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cash_payouts_tenant_id ON cash_payouts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_categories_tenant_id ON categories(tenant_id);
CREATE INDEX IF NOT EXISTS idx_category_stations_tenant_id ON category_stations(tenant_id);
CREATE INDEX IF NOT EXISTS idx_consents_tenant_id ON consents(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_tenant_id ON cron_jobs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cron_runs_tenant_id ON cron_runs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customer_events_tenant_id ON customer_events(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customer_identities_tenant_id ON customer_identities(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dindin_cart_tenant_id ON dindin_cart(tenant_id);
CREATE INDEX IF NOT EXISTS idx_dindin_config_tenant_id ON dindin_config(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_mappings_tenant_id ON erpnext_mappings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_id ON erpnext_product_sync(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_product_sync_tenant_item ON erpnext_product_sync(tenant_id, erpnext_item_code);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_log_tenant_id ON erpnext_sync_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_logs_tenant_id ON erpnext_sync_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_sync_queue_tenant_id ON erpnext_sync_queue(tenant_id);
CREATE INDEX IF NOT EXISTS idx_erpnext_webhook_log_tenant_id ON erpnext_webhook_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_id ON expenses(tenant_id);
CREATE INDEX IF NOT EXISTS idx_frigate_events_tenant_id ON frigate_events(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ha_automation_log_tenant_id ON ha_automation_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ingredients_tenant_id ON ingredients(tenant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_snapshots_tenant_id ON inventory_snapshots(tenant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_transactions_tenant_id ON inventory_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_kitchen_stations_tenant_id ON kitchen_stations(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_accounts_tenant_id ON loyalty_accounts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_point_logs_tenant_id ON loyalty_point_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_tenant_id ON loyalty_redemptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_rewards_tenant_id ON loyalty_rewards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_tier_configs_tenant_id ON loyalty_tier_configs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_tiers_tenant_id ON loyalty_tiers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_tenant_id ON loyalty_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_menu_items_tenant_id ON menu_items(tenant_id);
CREATE INDEX IF NOT EXISTS idx_menu_modifiers_tenant_id ON menu_modifiers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_mixpost_posts_tenant_id ON mixpost_posts(tenant_id);
CREATE INDEX IF NOT EXISTS idx_mixpost_templates_tenant_id ON mixpost_templates(tenant_id);
CREATE INDEX IF NOT EXISTS idx_modifier_choices_tenant_id ON modifier_choices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_modifier_groups_tenant_id ON modifier_groups(tenant_id);
CREATE INDEX IF NOT EXISTS idx_notification_audit_log_tenant_id ON notification_audit_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_notifications_tenant_id ON notifications(tenant_id);
CREATE INDEX IF NOT EXISTS idx_order_items_tenant_id ON order_items(tenant_id);
CREATE INDEX IF NOT EXISTS idx_payment_transactions_tenant_id ON payment_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_pretix_webhook_log_tenant_id ON pretix_webhook_log(tenant_id);
CREATE INDEX IF NOT EXISTS idx_product_modifier_groups_tenant_id ON product_modifier_groups(tenant_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant_id ON products(tenant_id);
CREATE INDEX IF NOT EXISTS idx_purchase_order_items_tenant_id ON purchase_order_items(tenant_id);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_id ON purchase_orders(tenant_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_tenant_id ON push_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_tenant_id ON recipe_ingredients(tenant_id);
CREATE INDEX IF NOT EXISTS idx_recipe_items_tenant_id ON recipe_items(tenant_id);
CREATE INDEX IF NOT EXISTS idx_recipes_tenant_id ON recipes(tenant_id);
CREATE INDEX IF NOT EXISTS idx_reviews_tenant_id ON reviews(tenant_id);
CREATE INDEX IF NOT EXISTS idx_rewards_tenant_id ON rewards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_id ON sessions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_shift_reconciliations_tenant_id ON shift_reconciliations(tenant_id);
CREATE INDEX IF NOT EXISTS idx_staff_devices_tenant_id ON staff_devices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_staff_login_identities_tenant_id ON staff_login_identities(tenant_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_id ON stock_movements(tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscription_invoices_tenant_id ON subscription_invoices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscription_plans_tenant_id ON subscription_plans(tenant_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_id ON subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant_id ON suppliers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_table_qr_codes_tenant_id ON table_qr_codes(tenant_id);
CREATE INDEX IF NOT EXISTS idx_table_sessions_tenant_id ON table_sessions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_id ON ti_menu_cache(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ti_menu_cache_tenant_cached_at ON ti_menu_cache(tenant_id, cached_at);
CREATE INDEX IF NOT EXISTS idx_tier_configs_tenant_id ON tier_configs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_tenant_id ON trusted_devices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_user_rewards_tenant_id ON user_rewards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_visits_tenant_id ON visits(tenant_id);
CREATE INDEX IF NOT EXISTS idx_wifi_sessions_tenant_id ON wifi_sessions(tenant_id);

-- Quyền thu tiền theo ca / Immutable collecting-shift responsibility.
CREATE TABLE IF NOT EXISTS cash_payment_attributions (
  payment_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  shift_id TEXT NOT NULL,
  collected_by TEXT NOT NULL,
  settled_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reconciliation_tenant_shift_unique
  ON shift_reconciliations(tenant_id, shift_id);

-- Durable refund settlement and explicit tenant readiness.
-- Idempotent forward completion for installations that already applied refund ledger migration 01.
-- Deliberately leaves all tenants disabled until operator attestation after whole-tenant reconciliation.
CREATE TABLE IF NOT EXISTS refund_tenant_readiness (
  tenant_id TEXT PRIMARY KEY,
  reconciled_at TEXT NOT NULL,
  reconciled_by TEXT NOT NULL,
  evidence TEXT NOT NULL CHECK (length(trim(evidence)) > 0)
);
CREATE TABLE IF NOT EXISTS refund_loyalty_work (
  tenant_id TEXT NOT NULL,
  reversal_key TEXT NOT NULL,
  payment_id TEXT,
  order_id TEXT NOT NULL,
  customer_id TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  points_reversed INTEGER NOT NULL DEFAULT 0,
  cashback_reversed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  completed_at TEXT,
  PRIMARY KEY (tenant_id, reversal_key)
);
CREATE INDEX IF NOT EXISTS idx_refund_loyalty_order
  ON refund_loyalty_work(tenant_id, order_id, status);
-- CHECK constraints let D1 abort the financial batch when a required CAS updates zero rows.
CREATE TABLE IF NOT EXISTS refund_mutation_guards (
  settlement_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT refund_settlement_conflict CHECK (settlement_ok = 1),
  reversal_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT refund_reversal_contention CHECK (reversal_ok = 1)
);
CREATE TABLE IF NOT EXISTS payment_refund_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  manual_transfer_ref TEXT NOT NULL CHECK (length(trim(manual_transfer_ref)) BETWEEN 1 AND 200),
  payment_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, manual_transfer_ref)
);
CREATE INDEX IF NOT EXISTS idx_refund_transfers_payment ON payment_refund_transfers(payment_id);

-- After reconciliation is formally approved, an operator may attest explicitly, e.g.:
-- INSERT INTO refund_tenant_readiness (tenant_id, reconciled_at, reconciled_by, evidence)
-- VALUES ('<tenant>', datetime('now'), '<operator-id>', '<immutable evidence reference>');
-- Never seed readiness from application startup, migration, audit logs, or fixture logic.

-- Inventory guards and tenant-scoped idempotency indexes
CREATE TABLE IF NOT EXISTS inventory_mutation_guards (
  stock_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_stock_cas_conflict CHECK (stock_ok = 1),
  po_state_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_po_state_conflict CHECK (po_state_ok = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_order_dedup
  ON stock_movements(tenant_id, reference_type, reference_id, ingredient_id, type)
  WHERE reference_type = 'order' AND reference_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_receipt_key_uniq
  ON stock_movements(tenant_id, receipt_key)
  WHERE receipt_key IS NOT NULL AND receipt_key != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_tenant_sku
  ON ingredients(tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_tenant_sku
  ON inventory_items(tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_tenant_number
  ON purchase_orders(tenant_id, po_number);
