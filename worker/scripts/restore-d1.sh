#!/bin/bash
# D1 Restore Script for F&B Caffe Container
# Usage: bash scripts/restore-d1.sh <backup.sql> --local|--remote --target-db name

set -euo pipefail

WORKER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="$WORKER_DIR/wrangler.toml"
usage() { printf '%s\n' "Usage: bash scripts/restore-d1.sh <backup.sql> --local|--remote --target-db name"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
if [[ $# -eq 1 && ( "$1" == "--help" || "$1" == "-h" ) ]]; then usage; exit 0; fi
BACKUP_FILE="${1:-}"
[[ -n "$BACKUP_FILE" && -f "$BACKUP_FILE" && -s "$BACKUP_FILE" && -r "$BACKUP_FILE" ]] || {
  usage >&2; fail "A readable, non-empty SQL backup is required";
}
# Resolve before switching to the Worker directory to pin Wrangler state/config.
BACKUP_FILE="$(cd "$(dirname "$BACKUP_FILE")" && pwd)/$(basename "$BACKUP_FILE")"
shift
TARGET_DB=""
MODE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --local|--remote)
      [[ -z "$MODE" ]] || fail "Choose exactly one mode: --local or --remote"
      MODE="$1"; shift ;;
    --target-db)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || fail "--target-db requires a database name"
      [[ -z "$TARGET_DB" ]] || fail "--target-db must be specified once"
      TARGET_DB="$2"; shift 2 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || fail "Explicit --local or --remote mode is required"
[[ "$TARGET_DB" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]*$ ]] || fail "An explicit valid --target-db is required"
[[ -f "$CONFIG" ]] || fail "Worker configuration is missing"

echo "=== D1 Restore ==="
echo "Backup file: $BACKUP_FILE"
echo "Target DB: $TARGET_DB"
echo "Mode: $MODE"
echo ""

# Bind approval to the displayed destination, not a single keystroke or default.
CONFIRMATION=""
IFS= read -r -p "SQL import may destroy data. Type '$MODE $TARGET_DB' to continue: " CONFIRMATION || fail "Restore cancelled (no confirmation)"
[[ "$CONFIRMATION" == "$MODE $TARGET_DB" ]] || fail "Restore cancelled (confirmation does not match)"

cd "$WORKER_DIR"
npx --no-install wrangler d1 execute "$TARGET_DB" "$MODE" --config "$CONFIG" --file "$BACKUP_FILE" --yes

echo ""
echo "=== SQL Import Complete — Verify Integrity Before Use ==="
printf 'Verify by running: npx --no-install wrangler d1 execute %q %q --config %q --command %q\n' \
  "$TARGET_DB" "$MODE" "$CONFIG" 'SELECT COUNT(*) FROM orders'
