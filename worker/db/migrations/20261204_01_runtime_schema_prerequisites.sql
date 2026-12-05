-- Additive runtime prerequisites only. No SKU, supplier, cost or recipe changes.
-- One-shot column additions require refreshed schema checks; --resume-existing
-- validates this pinned file before emitting only absent, compatible DDL.

ALTER TABLE reservations ADD COLUMN customer_id TEXT;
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

-- The legacy insert trigger updates the audit row, conflicting with immutability.
DROP TRIGGER IF EXISTS trg_audit_logs_sync;
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only and cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only and cannot be deleted');
END;
CREATE TRIGGER IF NOT EXISTS trg_saas_audit_logs_no_update
BEFORE UPDATE ON saas_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'saas_audit_logs is append-only and cannot be updated');
END;
CREATE TRIGGER IF NOT EXISTS trg_saas_audit_logs_no_delete
BEFORE DELETE ON saas_audit_logs
BEGIN
  SELECT RAISE(ABORT, 'saas_audit_logs is append-only and cannot be deleted');
END;

CREATE INDEX IF NOT EXISTS idx_subscriptions_next_billing ON subscriptions(next_billing_date);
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

ALTER TABLE stock_movements ADD COLUMN unit_cost REAL DEFAULT 0;
ALTER TABLE stock_movements ADD COLUMN receipt_key TEXT;
CREATE TABLE IF NOT EXISTS inventory_mutation_guards (
  stock_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_stock_cas_conflict CHECK (stock_ok = 1),
  po_state_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_po_state_conflict CHECK (po_state_ok = 1)
);

-- Colliding existing business keys abort the transaction; never rename live data.
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_order_dedup
  ON stock_movements(COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'), reference_type, reference_id, ingredient_id, type)
  WHERE reference_type = 'order' AND reference_id IS NOT NULL AND type = 'consumption';
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_receipt_key_uniq
  ON stock_movements(COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'), receipt_key)
  WHERE receipt_key IS NOT NULL AND receipt_key != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_tenant_sku ON ingredients(tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_tenant_sku ON inventory_items(tenant_id, sku);
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_tenant_number ON purchase_orders(tenant_id, po_number);

CREATE TABLE IF NOT EXISTS customer_favorites (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  customer_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, customer_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_customer_favorites_lookup
  ON customer_favorites(tenant_id, customer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS review_helpful_votes (
  tenant_id TEXT NOT NULL DEFAULT 'default',
  review_id TEXT NOT NULL,
  voter_key TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, review_id, voter_key)
);
CREATE INDEX IF NOT EXISTS idx_review_helpful_votes_review ON review_helpful_votes(tenant_id, review_id);
ALTER TABLE reviews ADD COLUMN helpful_count INTEGER NOT NULL DEFAULT 0;
