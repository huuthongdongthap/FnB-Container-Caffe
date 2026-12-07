# Runbook — D1 Backup & Restore (Cloudflare Workers)

Applies to: AURA CAFE worker (Cloudflare Workers + D1 + KV).

## Backup Strategy

| Tier | Mechanism | Frequency | Retention | RPO |
|------|-----------|-----------|-----------|-----|
| Primary | D1 Time Travel (30-day PITR) | Continuous (auto) | 30 days | Near-zero |
| Secondary | `wrangler d1 export` (SQL dump) | Daily via cron / manual | 90 days | 24h |
| Tertiary | R2 artifact of export | Daily (script) | 1 year | 24h |

**RTO Target:** < 30 minutes for SQL restore + smoke test.

## Commands

Run from the Worker directory; the scripts pin `worker/wrangler.toml` and the local Wrangler state regardless of caller directory. Both require exactly one mode (`--local` or `--remote`) and an explicit `--target-db`; unknown, duplicate and contradictory arguments fail before Wrangler runs. There is no default remote mode or database target. Examples below are operator procedures, not authorization to access production.

### Create a Backup (Remote Production)
```bash
cd /Users/mac/mekong-cli/FnB-Container-Caffe/worker
bash scripts/backup-d1.sh --remote --target-db fnb-caffe-db
```
Outputs in a unique private directory (owner-only access):
- `backups/fnb-caffe-db-YYYYMMDD-HHMMSS.XXXXXX/fnb-caffe-db.sql` — Full schema + data; success requires a nonempty export.
- `backups/fnb-caffe-db-YYYYMMDD-HHMMSS.XXXXXX/fnb-caffe-db.bookmark` — Validated Time Travel bookmark, fetched after export. This is a separate recovery point, not a guarantee of the SQL snapshot's exact position.

Export/bookmark failures return nonzero and do not print completion. Partial SQL may remain for investigation; do not treat it as a verified backup.

### Create a Backup (Local Dev)
```bash
bash scripts/backup-d1.sh --local --target-db fnb-caffe-db
```
Local exports go under `backups/local/<unique-directory>/`. Local mode never calls remote Time Travel.

### List Backups
```bash
find backups/ -type f \( -name '*.sql' -o -name '*.bookmark' \)
```

### Restore from SQL Dump (Staging/DR Target)
```bash
# ⚠️ DESTRUCTIVE — only run against an authorized, isolated non-production target
bash scripts/restore-d1.sh backups/fnb-caffe-db-YYYYMMDD-HHMMSS.XXXXXX/fnb-caffe-db.sql --remote --target-db fnb-caffe-db-staging
# At the prompt, type exactly: --remote fnb-caffe-db-staging
```

For a local import, use `--local --target-db fnb-caffe-db` and confirm with `--local fnb-caffe-db`. Local targets must exist in `worker/wrangler.toml`; this uses that Worker's local development state, not a new database just because a different name is supplied. The backup must be a readable nonempty file; relative paths are resolved before changing directories. EOF, `y`, or a mismatched mode/target cancels without calling Wrangler; there is no `--yes` bypass.

This script imports SQL; it does not automatically empty or recreate an existing target. Use a fresh/verified-compatible isolated database and run the integrity checks against that same target before allowing traffic. Successful import alone does not verify recovery or prove rollback safety.

### Point-in-Time Restore (Time Travel)
```bash
# 1. Inspect current bookmark or resolve bookmark for a specific RFC3339 / Unix timestamp
npx wrangler d1 time-travel info fnb-caffe-db
npx wrangler d1 time-travel info fnb-caffe-db --timestamp="2026-10-15T00:00:00Z"

# 2. Restore using bookmark from backup or any valid bookmark/timestamp within 30 days
npx wrangler d1 time-travel restore fnb-caffe-db --bookmark=00000645-00000000-000050d2-48dcfd28eff342f20ea3c049d1f2f5f9
npx wrangler d1 time-travel restore fnb-caffe-db --timestamp="2026-10-15T00:00:00Z"
```

### Verify Restore Integrity
```bash
# Use the SAME target and mode as the drill import (staging example below).
# Compare critical row counts against the known source backup; counts alone are insufficient.
npx --no-install wrangler d1 execute fnb-caffe-db-staging --remote --config wrangler.toml --command "
  SELECT 'orders' AS table_name, COUNT(*) AS count FROM orders
  UNION ALL SELECT 'payments', COUNT(*) FROM payments
  UNION ALL SELECT 'products', COUNT(*) FROM products
  UNION ALL SELECT 'categories', COUNT(*) FROM categories
  UNION ALL SELECT 'customers', COUNT(*) FROM customers
  UNION ALL SELECT 'audit_logs', COUNT(*) FROM audit_logs
  UNION ALL SELECT 'staff_shifts', COUNT(*) FROM staff_shifts;
"

# Schema and referential integrity (foreign_key_check must return no violations).
npx --no-install wrangler d1 execute fnb-caffe-db-staging --remote --config wrangler.toml --command "
  SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;
  PRAGMA foreign_key_check;
"
```

## Automated Daily Backup (Not Implemented)

A Cloudflare scheduled Worker cannot execute this Bash/npx script. Daily export/upload automation requires a separately configured trusted external runner (with restricted credentials and encrypted storage), or a purpose-built API integration. This CLI change does not add a scheduler, R2 upload, encryption, or retention enforcement; the strategy table above describes operational targets, not verified automation.

## Restore Drill Procedure (Monthly)

1. **Create staging DB** (or reuse existing):
   ```bash
   npx wrangler d1 create fnb-caffe-db-drill-$(date +%Y%m)
   ```
2. **Run restore script** against staging.
3. **Run smoke tests** (see `scripts/smoke-saas.sh` adapted for staging URL).
4. **Record results** in incident log with timestamps.
5. **Clean up** staging DB after verification.

## Sensitive Data & Secrets Handling

- **CLASSIFICATION: SENSITIVE / RESTRICTED.** While Worker runtime secrets (`JWT_SECRET`, `PAYOS_*`, etc.) are managed via `wrangler secret put` and not stored in D1, D1 SQL exports (`backups/*.sql`) contain **sensitive authentication and personal data**, including `users.password_hash` (PBKDF2 Staff credential hashes), `staff_login_identities`, `staff_devices`, and customer PII (`customers.phone`, `customers.email`, `customers.date_of_birth`, wallet balances).
- Treat all SQL dumps and R2 backup artifacts with the same access control as production credentials: restrict read/export/restore permissions to authorized DB/Platform Admins with MFA, encrypt artifacts at rest, never commit `.sql` dumps to git, and audit every export/download/restore operation.
- KV namespaces (`AUTH_KV`) are **not backed up** — if `AUTH_KV` is lost or a D1 backup is restored after an incident, increment `users.auth_version` (and revoke compromised `staff_devices` rows) in D1 before reopening traffic so previously issued Staff tokens are invalidated at the D1 authority layer without relying on KV revocation entries.

## Migration Compatibility

- All canonical schema changes live in `worker/db/migrations/` (see `worker/db/migrations/README.md`).
- Bulk replay of all historical migrations is disabled (fail-closed) because re-running table-rebuild migrations (`20260710_02_notifications_fixed.sql`, `20261003_02_admin_metrics_and_inventory.sql`) overwrites live columns.
- Apply each pending forward migration explicitly: `bash worker/scripts/apply-migrations.sh --file <migration.sql>`
- Run integrity checks after any restore + migration apply.

### December 4 migration integrity boundaries

- Apply each `20261204_*` file atomically; a failed CHECK/schema guard must roll back the whole file, not leave earlier statements applied. Do not replay these rebuilds statement-by-statement or bulk-replay historical migrations.
- Runtime prerequisites require the inventory schema from `20261123_01`; inventory costs, receipt keys, mutation guards and tenant indexes remain owned by that migration. Runtime rollback preserves them, subscription timestamp/billing triggers and append-only audit enforcement. It refuses to drop populated reservation customer IDs or nonzero review helpful counts. Waitlist, favorites and helpful-vote tables remain populated and intact.
- `--resume-existing` supports the checksum-pinned runtime prerequisites plus the existing tenant/loyalty migrations. It validates whole trigger definitions and compatible columns/indexes locally before emitting residual SQL; schema drift is a blocker, not a reason to bypass checks.
- Catalog and integration rebuilds retain `_skip_catalog_schema` / `_skip_integration_schema` as exact post-forward DDL boundaries for rollback. Integration also retains `_skip_integration_legacy_mappings` (empty original table preserving CHECK/NOT NULL/UNIQUE constraints and allocator state) and `_skip_integration_sequences`. These are required rollback metadata, not disposable scratch tables; do not modify or delete them. Successful down migrations consume their metadata so forward/down/forward is supported.
- Rollback rejects unknown dependencies, changed constraints/indexes/triggers, cross-tenant legacy-key collisions and non-integer mapping IDs. Known populated product/order-item and mapping/log relationships are staged and restored with foreign keys enabled, not discarded. New mapping inserts that omit IDs receive unique text IDs; after such writes, restoring legacy integer keys requires reconciliation or a verified backup, not forced casts.
- Local release verification executes complete forward/down/forward SQL files against SQLite with retained rows, live constraints, trigger behavior, schema-drift cases and allocator high-water checks. This does not establish remote D1 staging verification; that remains a separate explicitly authorized operation.

## Contacts

- Primary: DevOps on-call (Telegram)
- Escalation: CTO

## Last Drill

- Date: 2026-08-25
- Status: Backup created, restore not yet tested against staging (no staging DB quota)
- Next drill: 2026-09-25
