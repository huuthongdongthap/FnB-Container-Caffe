-- Rollback for 20261020_01_order_creation_requests.sql
-- Reverses only the objects this migration introduced. Shared objects stay owned by the
-- migration that created them. Every drop is guarded, so a partial or repeated rollback
-- is safe.
DROP TABLE IF EXISTS order_creation_requests;
