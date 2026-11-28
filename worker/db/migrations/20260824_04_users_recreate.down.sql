-- Rollback for 20260824_04_users_recreate.sql
-- Restores the empty legacy table shell dropped by 20260824_04. The canonical `users`
-- table and `idx_users_role` remain owned by 20260824_02_users_table.sql.
CREATE TABLE IF NOT EXISTS "users_legacy" (
  id           TEXT PRIMARY KEY,
  phone        TEXT UNIQUE NOT NULL,
  full_name    TEXT,
  tier         TEXT DEFAULT 'Silver',
  total_points INTEGER DEFAULT 0,
  created_at   TEXT DEFAULT (datetime('now'))
);
