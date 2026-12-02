-- Multi-Tenant & Franchise Rollback Schema
DROP INDEX IF EXISTS idx_orders_tenant_created;
DROP INDEX IF EXISTS idx_orders_tenant_status;
DROP INDEX IF EXISTS idx_cafe_tables_tenant_num;
DROP INDEX IF EXISTS idx_inventory_items_tenant;
DROP INDEX IF EXISTS idx_reservations_tenant_date;
DROP INDEX IF EXISTS idx_franchise_tenant;
DROP INDEX IF EXISTS idx_franchise_code;
DROP INDEX IF EXISTS idx_franchise_status;
DROP INDEX IF EXISTS idx_reservations_active_slot;
DROP INDEX IF EXISTS idx_reservations_active_v1_slot;
ALTER TABLE reservations DROP COLUMN tenant_id;
DROP INDEX IF EXISTS idx_orders_tenant_shipper_status;
DROP INDEX IF EXISTS idx_orders_tenant_session;
ALTER TABLE orders DROP COLUMN tenant_id;
-- SQLite cannot drop a column that participates in a PRIMARY KEY or UNIQUE constraint,
-- and its implicit autoindexes cannot be dropped directly, so rebuild the table instead.
DROP TABLE IF EXISTS _rb_inventory_items;
CREATE TABLE IF NOT EXISTS _rb_inventory_items (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL,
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
  reorder_point REAL DEFAULT 10,
  location TEXT DEFAULT 'main',
  expiry_date TEXT,
  supplier_id TEXT,
  unit_cost REAL DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  last_restocked_at TEXT,
  UNIQUE(sku)
);
INSERT INTO _rb_inventory_items (id, sku, name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active, created_at, updated_at, reorder_point, location, expiry_date, supplier_id, unit_cost, is_active, last_restocked_at)
SELECT
  id,
  CASE WHEN ROW_NUMBER() OVER (PARTITION BY sku ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
    THEN sku
    ELSE sku || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY sku ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
  END,
  name, name_en, category, unit, current_stock, min_stock, max_stock, cost_per_unit, supplier, active, created_at, updated_at, reorder_point, location, expiry_date, supplier_id, unit_cost, is_active, last_restocked_at
FROM inventory_items;
DROP TABLE IF EXISTS inventory_items;
ALTER TABLE _rb_inventory_items RENAME TO inventory_items;

-- Rebuild cafe_tables without tenant_id safely under PRAGMA foreign_keys = ON by
-- staging and recreating its FK children (reservations, orders <- order_items, payments <- payment_reconciliation_jobs).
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

DROP TABLE IF EXISTS payment_reconciliation_jobs;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS orders;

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
    created_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at         DATETIME DEFAULT CURRENT_TIMESTAMP,
    seats              INTEGER DEFAULT 4,
    notes              TEXT,
    current_order_id   TEXT
);
INSERT INTO _rb_cafe_tables (id, table_number, code, name, capacity, min_capacity, zone, zone_id, shape, position_x, position_y, width, height, rotation, sort_order, is_active, location_id, current_session_id, qr_code, metadata, status, created_at, updated_at, seats, notes, current_order_id)
SELECT
    id,
    CASE WHEN ROW_NUMBER() OVER (PARTITION BY table_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id) = 1
      THEN table_number
      ELSE table_number || '__' || COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') || '__' || ROW_NUMBER() OVER (PARTITION BY table_number ORDER BY CASE WHEN tenant_id = 'default' THEN 0 ELSE 1 END, id)
    END,
    code, name, capacity, min_capacity, zone, zone_id, shape, position_x, position_y, width, height, rotation, sort_order, is_active, location_id, current_session_id, qr_code, metadata, status, created_at, updated_at, seats, notes, current_order_id
FROM cafe_tables;
DROP TABLE IF EXISTS cafe_tables;
ALTER TABLE _rb_cafe_tables RENAME TO cafe_tables;
CREATE INDEX IF NOT EXISTS idx_cafe_tables_code_location ON cafe_tables(code, location_id);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_status ON cafe_tables(status);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_zone ON cafe_tables(zone);
CREATE INDEX IF NOT EXISTS idx_cafe_tables_zone_id ON cafe_tables(zone_id);
CREATE INDEX IF NOT EXISTS idx_tables_status ON cafe_tables(status);
CREATE INDEX IF NOT EXISTS idx_tables_zone ON cafe_tables(zone);

CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    order_number TEXT,
    items TEXT NOT NULL,
    total INTEGER NOT NULL,
    total_cents INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    customer_address TEXT,
    payment_method TEXT NOT NULL,
    payment_status TEXT DEFAULT 'unpaid',
    shipping_fee INTEGER DEFAULT 0,
    discount INTEGER DEFAULT 0,
    notes TEXT,
    delivery_time TEXT,
    table_id TEXT,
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
    reward_code_used TEXT,
    staff_id TEXT,
    table_number INTEGER,
    is_cod INTEGER DEFAULT 0,
    fulfillment_type TEXT DEFAULT 'dine_in',
    delivery_address TEXT,
    promo_code TEXT,
    promotion_code TEXT,
    discount_amount INTEGER DEFAULT 0,
    loyalty_points_awarded INTEGER DEFAULT 0,
    loyalty_reversal_at TEXT,
    guest_token_hash TEXT,
    session_id TEXT,
    FOREIGN KEY (table_id) REFERENCES cafe_tables(id)
);
INSERT INTO orders SELECT * FROM _skip_orders_data;
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_customer_phone ON orders(customer_phone);
CREATE INDEX IF NOT EXISTS idx_orders_order_number ON orders(order_number);
CREATE INDEX IF NOT EXISTS idx_orders_payment_status ON orders(payment_status);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_table ON orders(table_id);
CREATE TRIGGER IF NOT EXISTS update_orders_timestamp
AFTER UPDATE ON orders
BEGIN
    UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS reservations (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL,
    customer_id TEXT,
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    guest_count INTEGER NOT NULL DEFAULT 2,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    zone TEXT NOT NULL,
    status TEXT DEFAULT 'confirmed',
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    cal_booking_uid TEXT,
    customer_email TEXT,
    reservation_time TEXT,
    special_requests TEXT,
    phone TEXT,
    pax INTEGER DEFAULT 2,
    reservation_date TEXT,
    FOREIGN KEY (table_id) REFERENCES cafe_tables(id)
);
INSERT INTO reservations SELECT * FROM _skip_reservations_data;
CREATE INDEX IF NOT EXISTS idx_reservations_customer_id ON reservations(customer_id);
CREATE INDEX IF NOT EXISTS idx_reservations_date ON reservations(date);
CREATE INDEX IF NOT EXISTS idx_reservations_status ON reservations(status);
CREATE INDEX IF NOT EXISTS idx_reservations_table ON reservations(table_id);
CREATE TRIGGER IF NOT EXISTS update_reservations_timestamp
AFTER UPDATE ON reservations
BEGIN
    UPDATE reservations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS order_items (
    tenant_id TEXT NOT NULL DEFAULT 'default',
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    subtotal INTEGER NOT NULL,
    modifiers TEXT,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);
INSERT INTO order_items SELECT * FROM _skip_order_items_data;
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_order_items_tenant_id ON order_items(tenant_id);

CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    method TEXT NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    transaction_id TEXT,
    payment_url TEXT,
    refund_status TEXT,
    refund_amount INTEGER DEFAULT 0,
    refund_reason TEXT,
    refunded_at TEXT,
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    payment_method TEXT,
    provider_reference TEXT,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);
INSERT INTO payments SELECT * FROM _skip_payments_data;
CREATE INDEX IF NOT EXISTS idx_payments_created_at ON payments(created_at);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_ref_uniq ON payments(tenant_id, provider_reference) WHERE provider_reference IS NOT NULL AND provider_reference != '';
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_order ON payments(tenant_id, order_id);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_order_status ON payments(tenant_id, order_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_transaction_id ON payments(transaction_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_txn_unique ON payments(tenant_id, transaction_id) WHERE transaction_id != '';
CREATE TRIGGER IF NOT EXISTS update_payments_timestamp
AFTER UPDATE ON payments
BEGIN
    UPDATE payments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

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
INSERT INTO payment_reconciliation_jobs SELECT * FROM _skip_payment_reconciliation_jobs_data;
CREATE INDEX IF NOT EXISTS idx_payment_reconcile_due ON payment_reconciliation_jobs(next_attempt_at, lease_until);

DROP TABLE IF EXISTS _skip_payment_reconciliation_jobs_data;
DROP TABLE IF EXISTS _skip_payments_data;
DROP TABLE IF EXISTS _skip_order_items_data;
DROP TABLE IF EXISTS _skip_reservations_data;
DROP TABLE IF EXISTS _skip_orders_data;

DROP TABLE IF EXISTS franchise_locations;
