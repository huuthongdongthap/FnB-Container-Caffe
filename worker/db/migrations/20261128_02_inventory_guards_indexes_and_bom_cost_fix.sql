-- =============================================================================
-- Migration: 20261128_02_inventory_guards_indexes_and_bom_cost_fix.sql
-- Purpose:
--   1. Add stock_movements.unit_cost and stock_movements.receipt_key columns
--      plus inventory_mutation_guards table for atomic D1 batch CAS aborts.
--   2. Add tenant-scoped composite & partial unique indexes for order/receipt
--      stock movement idempotency and tenant SKU/PO lookup parity.
--   3. Seed active primary coffee supplier Viva Star (sup_viva_star) and link
--      default seeded ingredients to suppliers where unlinked.
--   4. Normalize 1000x-deflated seeded ingredient unit costs to VND.
--   5. Align flagship beverage BOM recipes, recipe_items, and recipe_ingredients
--      with canonical catalog product IDs (removing orphan ot001/ot002 recipes).
-- =============================================================================

-- 1. Stock movement audit & idempotency columns
ALTER TABLE stock_movements ADD COLUMN unit_cost REAL DEFAULT 0;
ALTER TABLE stock_movements ADD COLUMN receipt_key TEXT;

-- 2. Atomic batch CAS guard table (CHECK failure aborts entire D1 db.batch)
CREATE TABLE IF NOT EXISTS inventory_mutation_guards (
  stock_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_stock_cas_conflict CHECK (stock_ok = 1),
  po_state_ok INTEGER NOT NULL DEFAULT 1 CONSTRAINT inv_po_state_conflict CHECK (po_state_ok = 1)
);

-- 3. Tenant-scoped idempotency & lookup indexes
-- Restrict order stock movement dedup to consumption rows only so returns/adjustments
-- and legacy consumption_duplicate rows do not collide.
DROP INDEX IF EXISTS idx_stock_movements_order_dedup;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_order_dedup
  ON stock_movements(COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'), reference_type, reference_id, ingredient_id, type)
  WHERE reference_type = 'order' AND reference_id IS NOT NULL AND type = 'consumption';

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_movements_receipt_key_uniq
  ON stock_movements(COALESCE(NULLIF(TRIM(tenant_id), ''), 'default'), receipt_key)
  WHERE receipt_key IS NOT NULL AND receipt_key != '';

-- Deduplicate pre-existing SKU/PO collisions within the same tenant before creating unique indexes
UPDATE ingredients
SET sku = sku || '-dup-' || rowid
WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid,
           ROW_NUMBER() OVER (PARTITION BY tenant_id, sku ORDER BY COALESCE(updated_at, created_at, '') DESC, id ASC) AS rn
    FROM ingredients
    WHERE sku IS NOT NULL AND TRIM(sku) != ''
  ) WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ingredients_tenant_sku
  ON ingredients(tenant_id, sku);

UPDATE inventory_items
SET sku = sku || '-dup-' || rowid
WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid,
           ROW_NUMBER() OVER (PARTITION BY tenant_id, sku ORDER BY COALESCE(updated_at, created_at, '') DESC, id ASC) AS rn
    FROM inventory_items
    WHERE sku IS NOT NULL AND TRIM(sku) != ''
  ) WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_tenant_sku
  ON inventory_items(tenant_id, sku);

UPDATE purchase_orders
SET po_number = po_number || '-dup-' || rowid
WHERE rowid IN (
  SELECT rowid FROM (
    SELECT rowid,
           ROW_NUMBER() OVER (PARTITION BY tenant_id, po_number ORDER BY COALESCE(updated_at, created_at, '') DESC, id ASC) AS rn
    FROM purchase_orders
    WHERE po_number IS NOT NULL AND TRIM(po_number) != ''
  ) WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_po_tenant_number
  ON purchase_orders(tenant_id, po_number);

-- 4. Seed Viva Star as active primary coffee supplier (multi-supplier model)
INSERT OR IGNORE INTO suppliers (
  id, tenant_id, name, contact_person, email, phone, address, tax_id, payment_terms, is_active, created_at, updated_at
) VALUES (
  'sup_viva_star',
  'default',
  'Viva Star Coffee Vietnam',
  'Bộ phận Cung Ứng Viva Star',
  'supply@vivastarcoffee.com',
  '19002079',
  'TP. Hồ Chí Minh, Việt Nam',
  '0312145678',
  'NET15',
  1,
  datetime('now'),
  datetime('now')
);

UPDATE ingredients
SET supplier_id = CASE id
  WHEN 'ing_coffee_bean'    THEN 'sup_viva_star'
  WHEN 'ing_condensed_milk' THEN 'sup_vinamilk_dt'
  WHEN 'ing_fresh_milk'     THEN 'sup_vinamilk_dt'
  WHEN 'ing_black_tea'      THEN 'sup_tra_loc_phat'
  WHEN 'ing_jasmine_tea'    THEN 'sup_tra_loc_phat'
  WHEN 'ing_matcha_powder'  THEN 'sup_uji_matcha'
  ELSE supplier_id
END,
updated_at = datetime('now')
WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = 'default'
  AND (supplier_id IS NULL OR TRIM(supplier_id) = '')
  AND id IN ('ing_coffee_bean', 'ing_condensed_milk', 'ing_fresh_milk', 'ing_black_tea', 'ing_jasmine_tea', 'ing_matcha_powder');

UPDATE inventory_items
SET supplier_id = CASE id
  WHEN 'ing_coffee_bean'    THEN 'sup_viva_star'
  WHEN 'ing_condensed_milk' THEN 'sup_vinamilk_dt'
  WHEN 'ing_fresh_milk'     THEN 'sup_vinamilk_dt'
  WHEN 'ing_black_tea'      THEN 'sup_tra_loc_phat'
  WHEN 'ing_jasmine_tea'    THEN 'sup_tra_loc_phat'
  WHEN 'ing_matcha_powder'  THEN 'sup_uji_matcha'
  ELSE supplier_id
END,
supplier = CASE id
  WHEN 'ing_coffee_bean' THEN 'Viva Star Coffee Vietnam'
  ELSE supplier
END,
updated_at = datetime('now')
WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = 'default'
  AND (supplier_id IS NULL OR TRIM(supplier_id) = '')
  AND id IN ('ing_coffee_bean', 'ing_condensed_milk', 'ing_fresh_milk', 'ing_black_tea', 'ing_jasmine_tea', 'ing_matcha_powder');

-- 5. Idempotently normalize 1000x-deflated seeded unit costs to VND
UPDATE ingredients
SET cost_per_unit = ROUND(cost_per_unit * 1000, 2),
    updated_at = datetime('now')
WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = 'default'
  AND cost_per_unit > 0
  AND cost_per_unit < 5
  AND id IN (
    'ing_coffee_bean', 'ing_condensed_milk', 'ing_fresh_milk', 'ing_sugar_syrup',
    'ing_salted_cream', 'ing_black_tea', 'ing_jasmine_tea', 'ing_peach_syrup',
    'ing_matcha_powder', 'ing_cocoa_powder', 'ing_yogurt_base'
  );

UPDATE inventory_items
SET cost_per_unit = ROUND(cost_per_unit * 1000, 2),
    unit_cost = ROUND(COALESCE(NULLIF(unit_cost, 0), cost_per_unit) * 1000, 2),
    updated_at = datetime('now')
WHERE COALESCE(NULLIF(TRIM(tenant_id), ''), 'default') = 'default'
  AND cost_per_unit > 0
  AND cost_per_unit < 5
  AND id IN (
    'ing_coffee_bean', 'ing_condensed_milk', 'ing_fresh_milk', 'ing_sugar_syrup',
    'ing_salted_cream', 'ing_black_tea', 'ing_jasmine_tea', 'ing_peach_syrup',
    'ing_matcha_powder', 'ing_cocoa_powder', 'ing_yogurt_base'
  );

-- 6. Repair flagship BOM recipes to match canonical catalog product IDs
DELETE FROM recipe_ingredients WHERE recipe_id IN (
  'rcp_tc003', 'rcp_tc004', 'rcp_tc005', 'rcp_tc006', 'rcp_tc007',
  'rcp_hc003', 'rcp_hc004', 'rcp_hc005', 'rcp_hc006',
  'rcp_te001', 'rcp_te002', 'rcp_te006',
  'rcp_ot001', 'rcp_ot002'
);

DELETE FROM recipe_items WHERE recipe_id IN (
  'rcp_tc003', 'rcp_tc004', 'rcp_tc005', 'rcp_tc006', 'rcp_tc007',
  'rcp_hc003', 'rcp_hc004', 'rcp_hc005', 'rcp_hc006',
  'rcp_te001', 'rcp_te002', 'rcp_te006',
  'rcp_ot001', 'rcp_ot002'
);

DELETE FROM recipes WHERE id IN ('rcp_ot001', 'rcp_ot002');

INSERT OR REPLACE INTO recipes (id, tenant_id, product_id, item_id, name, instructions, is_active, created_at, updated_at)
SELECT id, 'default', product_id, product_id, name, instructions, 1, datetime('now'), datetime('now')
FROM (
  SELECT 'rcp_tc003' AS id, 'tc003' AS product_id, 'BOM Cà phê Muối' AS name, '25g cà phê + 25ml sữa đặc + 35ml kem muối' AS instructions
  UNION ALL SELECT 'rcp_tc004', 'tc004', 'BOM Bạc Xỉu', '18g cà phê + 40ml sữa đặc + 80ml sữa tươi'
  UNION ALL SELECT 'rcp_tc005', 'tc005', 'BOM Ca Cao', '15g bột cacao nguyên chất + 25ml nước đường'
  UNION ALL SELECT 'rcp_tc006', 'tc006', 'BOM Ca Cao Sữa', '15g bột cacao nguyên chất + 35ml sữa đặc + 100ml sữa tươi'
  UNION ALL SELECT 'rcp_tc007', 'tc007', 'BOM Matcha Latte Đá', '8g bột matcha Nhật + 150ml sữa tươi + 20ml sữa đặc'
  UNION ALL SELECT 'rcp_hc003', 'hc003', 'BOM Cappuccino', '18g hạt cà phê Espresso + 130ml sữa tươi đánh bọt'
  UNION ALL SELECT 'rcp_hc004', 'hc004', 'BOM Mocha', '18g hạt cà phê Espresso + 10g bột cacao + 130ml sữa tươi'
  UNION ALL SELECT 'rcp_hc005', 'hc005', 'BOM Latte', '18g hạt cà phê Espresso + 150ml sữa tươi thanh trùng'
  UNION ALL SELECT 'rcp_hc006', 'hc006', 'BOM Matcha Latte Nóng', '8g bột matcha Nhật + 150ml sữa tươi + 20ml sữa đặc'
  UNION ALL SELECT 'rcp_te001', 'te001', 'BOM Trà Lipton Chanh', '150ml cốt hồng trà + 20ml nước đường'
  UNION ALL SELECT 'rcp_te002', 'te002', 'BOM Trà Lipton Sữa', '150ml cốt hồng trà + 35ml sữa đặc'
  UNION ALL SELECT 'rcp_te006', 'te006', 'BOM Trà Đào', '150ml cốt hồng trà + 30ml syrup đào + 15ml đường'
) seeded
WHERE EXISTS (SELECT 1 FROM ingredients WHERE id = 'ing_coffee_bean');

INSERT OR REPLACE INTO recipe_items (id, tenant_id, recipe_id, ingredient_id, quantity, unit)
SELECT s.id, 'default', s.recipe_id, s.ingredient_id, s.quantity, s.unit
FROM (
  SELECT 'ri_tc003_1' AS id, 'rcp_tc003' AS recipe_id, 'ing_coffee_bean' AS ingredient_id, 25 AS quantity, 'g' AS unit
  UNION ALL SELECT 'ri_tc003_2', 'rcp_tc003', 'ing_condensed_milk', 25, 'ml'
  UNION ALL SELECT 'ri_tc003_3', 'rcp_tc003', 'ing_salted_cream',   35, 'ml'
  UNION ALL SELECT 'ri_tc003_4', 'rcp_tc003', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_tc004_1', 'rcp_tc004', 'ing_coffee_bean',    18, 'g'
  UNION ALL SELECT 'ri_tc004_2', 'rcp_tc004', 'ing_condensed_milk', 40, 'ml'
  UNION ALL SELECT 'ri_tc004_3', 'rcp_tc004', 'ing_fresh_milk',     80, 'ml'
  UNION ALL SELECT 'ri_tc004_4', 'rcp_tc004', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_tc005_1', 'rcp_tc005', 'ing_cocoa_powder',   15, 'g'
  UNION ALL SELECT 'ri_tc005_2', 'rcp_tc005', 'ing_sugar_syrup',    25, 'ml'
  UNION ALL SELECT 'ri_tc005_3', 'rcp_tc005', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_tc006_1', 'rcp_tc006', 'ing_cocoa_powder',   15, 'g'
  UNION ALL SELECT 'ri_tc006_2', 'rcp_tc006', 'ing_condensed_milk', 35, 'ml'
  UNION ALL SELECT 'ri_tc006_3', 'rcp_tc006', 'ing_fresh_milk',    100, 'ml'
  UNION ALL SELECT 'ri_tc006_4', 'rcp_tc006', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_tc007_1', 'rcp_tc007', 'ing_matcha_powder',   8, 'g'
  UNION ALL SELECT 'ri_tc007_2', 'rcp_tc007', 'ing_fresh_milk',    150, 'ml'
  UNION ALL SELECT 'ri_tc007_3', 'rcp_tc007', 'ing_condensed_milk', 20, 'ml'
  UNION ALL SELECT 'ri_tc007_4', 'rcp_tc007', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_hc003_1', 'rcp_hc003', 'ing_coffee_bean',    18, 'g'
  UNION ALL SELECT 'ri_hc003_2', 'rcp_hc003', 'ing_fresh_milk',    130, 'ml'
  UNION ALL SELECT 'ri_hc003_3', 'rcp_hc003', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_hc004_1', 'rcp_hc004', 'ing_coffee_bean',    18, 'g'
  UNION ALL SELECT 'ri_hc004_2', 'rcp_hc004', 'ing_cocoa_powder',   10, 'g'
  UNION ALL SELECT 'ri_hc004_3', 'rcp_hc004', 'ing_fresh_milk',    130, 'ml'
  UNION ALL SELECT 'ri_hc004_4', 'rcp_hc004', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_hc005_1', 'rcp_hc005', 'ing_coffee_bean',    18, 'g'
  UNION ALL SELECT 'ri_hc005_2', 'rcp_hc005', 'ing_fresh_milk',    150, 'ml'
  UNION ALL SELECT 'ri_hc005_3', 'rcp_hc005', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_hc006_1', 'rcp_hc006', 'ing_matcha_powder',   8, 'g'
  UNION ALL SELECT 'ri_hc006_2', 'rcp_hc006', 'ing_fresh_milk',    150, 'ml'
  UNION ALL SELECT 'ri_hc006_3', 'rcp_hc006', 'ing_condensed_milk', 20, 'ml'
  UNION ALL SELECT 'ri_hc006_4', 'rcp_hc006', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_te001_1', 'rcp_te001', 'ing_black_tea',     150, 'ml'
  UNION ALL SELECT 'ri_te001_2', 'rcp_te001', 'ing_sugar_syrup',    20, 'ml'
  UNION ALL SELECT 'ri_te001_3', 'rcp_te001', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_te002_1', 'rcp_te002', 'ing_black_tea',     150, 'ml'
  UNION ALL SELECT 'ri_te002_2', 'rcp_te002', 'ing_condensed_milk', 35, 'ml'
  UNION ALL SELECT 'ri_te002_3', 'rcp_te002', 'ing_cup_lid_straw',   1, 'pcs'
  UNION ALL SELECT 'ri_te006_1', 'rcp_te006', 'ing_black_tea',     150, 'ml'
  UNION ALL SELECT 'ri_te006_2', 'rcp_te006', 'ing_peach_syrup',    30, 'ml'
  UNION ALL SELECT 'ri_te006_3', 'rcp_te006', 'ing_sugar_syrup',    15, 'ml'
  UNION ALL SELECT 'ri_te006_4', 'rcp_te006', 'ing_cup_lid_straw',   1, 'pcs'
) s
WHERE EXISTS (SELECT 1 FROM recipes r WHERE r.id = s.recipe_id)
  AND EXISTS (SELECT 1 FROM ingredients i WHERE i.id = s.ingredient_id);

-- Backfill recipe_ingredients mirror from repaired recipe_items
INSERT OR REPLACE INTO recipe_ingredients (
  id, tenant_id, recipe_id, product_id, ingredient_id, item_id, quantity, unit, waste_percentage, created_at
)
SELECT
  'rci_' || ri.id,
  COALESCE(NULLIF(TRIM(r.tenant_id), ''), 'default'),
  ri.recipe_id,
  r.product_id,
  ri.ingredient_id,
  ri.ingredient_id,
  ri.quantity,
  ri.unit,
  0,
  datetime('now')
FROM recipe_items ri
INNER JOIN recipes r ON r.id = ri.recipe_id
WHERE ri.recipe_id IN (
  'rcp_tc003', 'rcp_tc004', 'rcp_tc005', 'rcp_tc006', 'rcp_tc007',
  'rcp_hc003', 'rcp_hc004', 'rcp_hc005', 'rcp_hc006',
  'rcp_te001', 'rcp_te002', 'rcp_te006'
);
