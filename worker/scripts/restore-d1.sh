#!/usr/bin/env bash
# D1 Restore Script for F&B Caffe Container
# Usage: bash scripts/restore-d1.sh <backup-file.sql|backup-file.sql.enc> [--remote|--local] [--target-db name] [--yes]

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INVOKED_DIR="$(pwd)"

if [[ -d "$WORKER_DIR/node_modules/.bin" ]]; then
  export PATH="${PATH}:${WORKER_DIR}/node_modules/.bin"
fi

BACKUP_FILE=""
TARGET_DB="fnb-caffe-db"
REMOTE_FLAG="--remote"
AUTO_CONFIRM="false"

usage() {
  echo "Usage: bash scripts/restore-d1.sh <backup-file.sql|backup-file.sql.enc> [--remote|--local] [--target-db name] [--yes]"
  echo ""
  echo "Available backups:"
  ls -la "$WORKER_DIR"/backups/*.sql* "$INVOKED_DIR"/backups/*.sql* 2>/dev/null | head -10 || true
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote)
      REMOTE_FLAG="--remote"
      shift
      ;;
    --local)
      REMOTE_FLAG="--local"
      shift
      ;;
    --target-db)
      if [[ $# -lt 2 || -z "${2:-}" || "${2:-}" == --* ]]; then
        echo "Error: --target-db requires a database name argument." >&2
        exit 1
      fi
      TARGET_DB="$2"
      shift 2
      ;;
    --target-db=*)
      TARGET_DB="${1#*=}"
      if [[ -z "$TARGET_DB" ]]; then
        echo "Error: --target-db requires a non-empty database name." >&2
        exit 1
      fi
      shift
      ;;
    --yes|-y)
      AUTO_CONFIRM="true"
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    --*)
      echo "Error: Unknown option '$1'." >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "$BACKUP_FILE" ]]; then
        echo "Error: Multiple backup files specified ('$BACKUP_FILE' and '$1')." >&2
        exit 1
      fi
      BACKUP_FILE="$1"
      shift
      ;;
  esac
done

if [[ -z "$BACKUP_FILE" ]]; then
  usage >&2
  exit 1
fi

if [[ "$BACKUP_FILE" != /* ]]; then
  if [[ -f "$INVOKED_DIR/$BACKUP_FILE" ]]; then
    BACKUP_FILE="$INVOKED_DIR/$BACKUP_FILE"
  elif [[ -f "$WORKER_DIR/$BACKUP_FILE" ]]; then
    BACKUP_FILE="$WORKER_DIR/$BACKUP_FILE"
  fi
fi

if [[ ! -f "$BACKUP_FILE" || ! -s "$BACKUP_FILE" ]]; then
  echo "Error: Backup file not found or empty: $BACKUP_FILE" >&2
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
echo "Mode: $REMOTE_FLAG"
echo ""

if [[ "$AUTO_CONFIRM" != "true" ]]; then
  read -r -p "This will OVERWRITE the target database. Continue? (y/N) " -n 1 REPLY
  echo
  if [[ ! "${REPLY:-}" =~ ^[Yy]$ ]]; then
    echo "Aborted."
    exit 1
  fi
fi

cd "$WORKER_DIR"
npx --no-install wrangler d1 execute "$TARGET_DB" "$REMOTE_FLAG" --file "$RESTORE_SQL_FILE" --config "$WORKER_DIR/wrangler.toml" --yes

echo ""
echo "=== Restore Complete ==="
echo "Verify by running: npx wrangler d1 execute $TARGET_DB $REMOTE_FLAG --command \"SELECT COUNT(*) FROM orders\""
