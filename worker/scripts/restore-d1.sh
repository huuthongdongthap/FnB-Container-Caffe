#!/usr/bin/env bash
# D1 Restore Script for F&B Caffe Container
# Usage: bash scripts/restore-d1.sh <backup-file.sql|backup-file.sql.enc> --local|--remote --target-db name
# Encrypted (.sql.enc) backups require D1_BACKUP_ENCRYPTION_KEY and a matching .hmac sidecar.
# --yes/-y is internal-only after exact target-bound confirmation; never exposed as a bypass flag.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INVOKED_DIR="$(pwd)"
CONFIG="$WORKER_DIR/wrangler.toml"

if [[ -d "$WORKER_DIR/node_modules/.bin" ]]; then
  export PATH="${PATH}:${WORKER_DIR}/node_modules/.bin"
fi

BACKUP_FILE=""
TARGET_DB=""
MODE=""
AUTO_CONFIRM="false"

usage() {
  echo "Usage: bash scripts/restore-d1.sh <backup-file.sql|backup-file.sql.enc> --local|--remote --target-db name"
  echo ""
  echo "Available backups:"
  ls -la "$WORKER_DIR"/backups/*.sql* "$INVOKED_DIR"/backups/*.sql* 2>/dev/null | head -10 || true
}

fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

if [[ $# -eq 1 && ( "$1" == "--help" || "$1" == "-h" ) ]]; then usage; exit 0; fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local|--remote)
      [[ -z "$MODE" ]] || fail "Choose exactly one mode: --local or --remote"
      MODE="$1"; shift ;;
    --target-db)
      [[ $# -ge 2 && -n "${2:-}" && "${2:-}" != --* ]] || fail "--target-db requires a database name"
      [[ -z "$TARGET_DB" ]] || fail "--target-db must be specified once"
      TARGET_DB="$2"; shift 2 ;;
    --target-db=*)
      TARGET_DB="${1#*=}"
      [[ -n "$TARGET_DB" ]] || fail "--target-db requires a non-empty database name"
      shift ;;
    --yes|-y)
      AUTO_CONFIRM="true"; shift ;;
    --*) fail "Unknown argument: $1" ;;
    *)
      [[ -z "$BACKUP_FILE" ]] || fail "Backup file must be specified once"
      BACKUP_FILE="$1"; shift ;;
  esac
done

[[ -n "$MODE" ]] || fail "Explicit --local or --remote mode is required"
[[ "$TARGET_DB" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]*$ ]] || fail "An explicit valid --target-db is required"
[[ -f "$CONFIG" ]] || fail "Worker configuration is missing"

if [[ -z "$BACKUP_FILE" ]]; then
  usage >&2
  exit 1
fi

# Resolve before switching to the Worker directory to pin Wrangler state/config.
BACKUP_FILE="$(cd "$(dirname "$BACKUP_FILE")" && pwd)/$(basename "$BACKUP_FILE")"

if [[ ! -f "$BACKUP_FILE" || ! -s "$BACKUP_FILE" || ! -r "$BACKUP_FILE" ]]; then
  echo "Error: Backup file not found, empty, or unreadable: $BACKUP_FILE" >&2
  usage >&2
  exit 1
fi

TEMP_DECRYPTED_SQL=""
cleanup_temp_sql() {
  if [[ -n "${TEMP_DECRYPTED_SQL:-}" && -f "$TEMP_DECRYPTED_SQL" ]]; then
    shred -u "$TEMP_DECRYPTED_SQL" 2>/dev/null || rm -f "$TEMP_DECRYPTED_SQL"
  fi
}
trap cleanup_temp_sql EXIT INT TERM

RESTORE_SQL_FILE="$BACKUP_FILE"
if [[ "$BACKUP_FILE" == *.enc ]]; then
  if [[ -z "${D1_BACKUP_ENCRYPTION_KEY:-}" ]]; then
    echo "Error: D1_BACKUP_ENCRYPTION_KEY is required to decrypt '$BACKUP_FILE'." >&2
    exit 1
  fi
  HMAC_FILE="${BACKUP_FILE}.hmac"
  if [[ ! -f "$HMAC_FILE" ]]; then
    echo "Error: Missing HMAC signature file '$HMAC_FILE'. Refusing to decrypt unverified backup (fail-closed)." >&2
    exit 1
  fi
  ENCRYPTED_FILE="$BACKUP_FILE" HMAC_FILE="$HMAC_FILE" node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const key = process.env.D1_BACKUP_ENCRYPTION_KEY;
    const expectedHex = (fs.readFileSync(process.env.HMAC_FILE, "utf8").trim().split(/\s+/)[0] || "").toLowerCase();
    const actualHex = crypto.createHmac("sha256", key).update(fs.readFileSync(process.env.ENCRYPTED_FILE)).digest("hex").toLowerCase();
    const expectedBuf = Buffer.from(expectedHex, "hex");
    const actualBuf = Buffer.from(actualHex, "hex");
    if (expectedBuf.length === 0 || expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      console.error("Error: Backup HMAC integrity verification failed.");
      process.exit(1);
    }
  '
  TEMP_DECRYPTED_SQL="$(mktemp "${TMPDIR:-/tmp}/d1-restore-XXXXXX.sql")"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
    -in "$BACKUP_FILE" \
    -out "$TEMP_DECRYPTED_SQL" \
    -pass env:D1_BACKUP_ENCRYPTION_KEY
  test -s "$TEMP_DECRYPTED_SQL"
  RESTORE_SQL_FILE="$TEMP_DECRYPTED_SQL"
fi

echo "=== D1 Restore ==="
echo "Backup file: $BACKUP_FILE"
echo "Target DB: $TARGET_DB"
echo "Mode: $MODE"
echo ""

# Bind approval to the displayed destination, not a single keystroke or default.
if [[ "$AUTO_CONFIRM" != "true" ]]; then
  CONFIRMATION=""
  IFS= read -r -p "SQL import may destroy data. Type '$MODE $TARGET_DB' to continue: " CONFIRMATION || fail "Restore cancelled (no confirmation)"
  [[ "$CONFIRMATION" == "$MODE $TARGET_DB" ]] || fail "Restore cancelled (confirmation does not match)"
fi

cd "$WORKER_DIR"
# Wrangler 4.80.0 supports --file and --yes; --yes is internal-only after approval.
npx --no-install wrangler d1 execute "$TARGET_DB" "$MODE" --config "$CONFIG" --file "$RESTORE_SQL_FILE" --yes

echo ""
echo "=== SQL Import Complete — Verify Integrity Before Use ==="
printf 'Verify by running: npx --no-install wrangler d1 execute %q %q --config %q --command %q\n' \
  "$TARGET_DB" "$MODE" "$CONFIG" 'SELECT COUNT(*) FROM orders'
