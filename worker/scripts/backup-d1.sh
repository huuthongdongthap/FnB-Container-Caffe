#!/usr/bin/env bash
# D1 Backup Script for F&B Caffe Container
# Usage: bash scripts/backup-d1.sh --local|--remote --target-db name
# Backups are encrypted with CBC/PBKDF2-600000 and authenticated with HMAC-SHA256.
# Plaintext local output is only allowed with --allow-plaintext-local (not exposed here).

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
INVOKED_DIR="$(pwd)"
CONFIG="$WORKER_DIR/wrangler.toml"
DB_NAME=""
MODE=""
ALLOW_PLAINTEXT_LOCAL="false"

if [[ -d "$WORKER_DIR/node_modules/.bin" ]]; then
  export PATH="${WORKER_DIR}/node_modules/.bin:${PATH}"
fi

usage() { printf '%s\n' "Usage: bash scripts/backup-d1.sh --local|--remote --target-db name"; }
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
if [[ $# -eq 1 && ( "$1" == "--help" || "$1" == "-h" ) ]]; then usage; exit 0; fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local|--remote)
      [[ -z "$MODE" ]] || fail "Choose exactly one mode: --local or --remote"
      MODE="$1"; shift ;;
    --target-db)
      [[ $# -ge 2 && -n "$2" && "$2" != --* ]] || fail "--target-db requires a database name"
      [[ -z "$DB_NAME" ]] || fail "--target-db must be specified once"
      DB_NAME="$2"; shift 2 ;;
    --allow-plaintext-local)
      ALLOW_PLAINTEXT_LOCAL="true"; shift ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
[[ -n "$MODE" ]] || { usage >&2; fail "Explicit --local or --remote mode is required"; }
[[ "$DB_NAME" =~ ^[A-Za-z0-9_][A-Za-z0-9_-]*$ ]] || fail "An explicit valid --target-db is required"
[[ -f "$CONFIG" ]] || fail "Worker configuration is missing"

OUTPUT_DIR="$WORKER_DIR/backups"
[[ "$MODE" != "--local" ]] || OUTPUT_DIR="$OUTPUT_DIR/local"
mkdir -p "$OUTPUT_DIR"

# A private unique directory prevents same-second collisions and partial-file overwrites.
BACKUP_DIR="$(mktemp -d "$OUTPUT_DIR/${DB_NAME}-$(date +%Y%m%d-%H%M%S).XXXXXX")"
OUTPUT_FILE="$BACKUP_DIR/$DB_NAME.sql"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
ENCRYPTED_FILE="${OUTPUT_FILE}.enc"
HMAC_FILE="${ENCRYPTED_FILE}.hmac"

PLAINTEXT_CLEANUP_REQUIRED="true"
FINAL_FILE="$ENCRYPTED_FILE"
if [[ -z "${D1_BACKUP_ENCRYPTION_KEY:-}" && "$MODE" == "--local" && "$ALLOW_PLAINTEXT_LOCAL" == "true" ]]; then
  PLAINTEXT_CLEANUP_REQUIRED="false"
  FINAL_FILE="$OUTPUT_FILE"
fi

cleanup_plaintext_backup() {
  local rc=$?
  if [[ "$PLAINTEXT_CLEANUP_REQUIRED" == "true" || "$rc" -ne 0 ]]; then
    if [[ -n "${OUTPUT_FILE:-}" && -f "$OUTPUT_FILE" ]]; then
      shred -u "$OUTPUT_FILE" 2>/dev/null || rm -f "$OUTPUT_FILE"
    fi
  fi
}
trap cleanup_plaintext_backup EXIT INT TERM

echo "=== D1 Backup ==="
echo "Database: $DB_NAME"
echo "Mode: $MODE"
echo "Output: $FINAL_FILE"
echo ""

cd "$WORKER_DIR"
npx --no-install wrangler d1 export "$DB_NAME" "$MODE" --config "$CONFIG" --output "$OUTPUT_FILE"
[[ -s "$OUTPUT_FILE" ]] || fail "Export did not produce a non-empty SQL backup: $OUTPUT_FILE"

# Time Travel is remote-only. Capture JSON rather than scraping human output.
BOOKMARK=""
if [[ "$MODE" == "--remote" ]]; then
  BOOKMARK_JSON="$(npx --no-install wrangler d1 time-travel info "$DB_NAME" --config "$CONFIG" --json)"
  BOOKMARK="$(printf '%s' "$BOOKMARK_JSON" | node -e '
    let input = "";
    process.stdin.on("data", chunk => input += chunk);
    process.stdin.on("end", () => {
      try {
        const value = JSON.parse(input).bookmark;
        if (typeof value !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{8}-[a-f0-9]{32}$/i.test(value)) throw new Error("Invalid bookmark");
        process.stdout.write(value);
      } catch { process.stderr.write("ERROR: Invalid Time Travel bookmark response\n"); process.exitCode = 1; }
    });
  ')"
  printf '%s\n' "$BOOKMARK" > "${OUTPUT_FILE%.sql}.bookmark"
  echo "Bookmark saved to ${OUTPUT_FILE%.sql}.bookmark"
fi

if [[ -n "${D1_BACKUP_ENCRYPTION_KEY:-}" ]]; then
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
    -in "$OUTPUT_FILE" \
    -out "$ENCRYPTED_FILE" \
    -pass env:D1_BACKUP_ENCRYPTION_KEY
  shred -u "$OUTPUT_FILE" 2>/dev/null || rm -f "$OUTPUT_FILE"
  test -s "$ENCRYPTED_FILE"
  ENCRYPTED_FILE="$ENCRYPTED_FILE" HMAC_FILE="$HMAC_FILE" node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const path = require("node:path");
    const key = process.env.D1_BACKUP_ENCRYPTION_KEY;
    if (!key) process.exit(1);
    const hmac = crypto.createHmac("sha256", key);
    const stream = fs.createReadStream(process.env.ENCRYPTED_FILE);
    stream.on("data", (chunk) => hmac.update(chunk));
    stream.on("end", () => {
      const digest = hmac.digest("hex");
      fs.writeFileSync(process.env.HMAC_FILE, `${digest}  ${path.basename(process.env.ENCRYPTED_FILE)}\n`, { mode: 0o600 });
    });
    stream.on("error", (err) => {
      console.error(err);
      process.exit(1);
    });
  '
  test -s "$HMAC_FILE"
  FINAL_FILE="$ENCRYPTED_FILE"
else
  FINAL_FILE="$OUTPUT_FILE"
fi

echo ""
echo "=== Backup Complete ==="
echo "File: $FINAL_FILE"
if [[ -f "$HMAC_FILE" ]]; then
  echo "HMAC: $HMAC_FILE"
fi
echo "Size: $(du -h "$FINAL_FILE" | cut -f1)"

if [[ -n "$BOOKMARK" ]]; then
  echo "Bookmark: $BOOKMARK (saved to .bookmark file)"
fi
