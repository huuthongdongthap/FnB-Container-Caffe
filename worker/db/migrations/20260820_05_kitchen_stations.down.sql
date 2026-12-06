-- Rollback for 20260820_05_kitchen_stations.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TRIGGER IF EXISTS update_kstations_ts;
DROP INDEX IF EXISTS idx_ois_station;
DROP INDEX IF EXISTS idx_cat_stations_station;
DROP TABLE IF EXISTS order_item_stations;
DROP TABLE IF EXISTS category_stations;
DROP TABLE IF EXISTS kitchen_stations;
