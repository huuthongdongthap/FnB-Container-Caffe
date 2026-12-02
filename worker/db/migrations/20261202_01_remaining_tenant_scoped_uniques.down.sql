-- Safe Rollback for 20261202_01_remaining_tenant_scoped_uniques.sql
-- Preserves all multi-tenant rows without re-introducing destructive global UNIQUE collisions.
PRAGMA foreign_keys = OFF;

DROP INDEX IF EXISTS idx_email_verifications_tenant_email;
DROP INDEX IF EXISTS idx_payments_txn_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_txn_unique
ON payments(tenant_id, transaction_id) WHERE transaction_id != '';

DROP INDEX IF EXISTS idx_checkins_customer_date;
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkins_customer_date
ON checkins(tenant_id, customer_id, checkin_date);

-- Safe staging rebuild for base-schema tables touched by forward migration
DROP TABLE IF EXISTS _rb_categories_staging;
CREATE TABLE IF NOT EXISTS _rb_categories_staging AS SELECT * FROM categories;
DROP TABLE IF EXISTS categories;
CREATE TABLE IF NOT EXISTS categories (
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
INSERT OR IGNORE INTO categories SELECT * FROM _rb_categories_staging;
DROP TABLE IF EXISTS _rb_categories_staging;

DROP TABLE IF EXISTS _rb_cafe_tables_staging;
CREATE TABLE IF NOT EXISTS _rb_cafe_tables_staging AS SELECT * FROM cafe_tables;
DROP TABLE IF EXISTS cafe_tables;
CREATE TABLE IF NOT EXISTS cafe_tables (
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
    seats              INTEGER DEFAULT 4,
    notes              TEXT,
    current_order_id   TEXT,
    UNIQUE(tenant_id, table_number)
);
INSERT OR IGNORE INTO cafe_tables SELECT * FROM _rb_cafe_tables_staging;
DROP TABLE IF EXISTS _rb_cafe_tables_staging;

DROP TABLE IF EXISTS _rb_referral_codes_staging;
CREATE TABLE IF NOT EXISTS _rb_referral_codes_staging AS SELECT * FROM referral_codes;
DROP TABLE IF EXISTS referral_codes;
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
INSERT OR IGNORE INTO referral_codes SELECT * FROM _rb_referral_codes_staging;
DROP TABLE IF EXISTS _rb_referral_codes_staging;

-- Clean up any leftover staging tables from an interrupted forward run
DROP TABLE IF EXISTS _mig_categories;
DROP TABLE IF EXISTS _mig_cafe_tables;
DROP TABLE IF EXISTS _mig_loyalty_tiers;
DROP TABLE IF EXISTS _mig_bonus_campaigns;
DROP TABLE IF EXISTS _mig_checkins;
DROP TABLE IF EXISTS _mig_loyalty_accounts;
DROP TABLE IF EXISTS _mig_table_qr_codes;
DROP TABLE IF EXISTS _mig_ha_device_states;
DROP TABLE IF EXISTS _mig_referral_codes;
DROP TABLE IF EXISTS _mig_email_verifications;
DROP TABLE IF EXISTS _mig_staff_login_identities;

PRAGMA foreign_keys = ON;
