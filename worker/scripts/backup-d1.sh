#!/bin/bash
# D1 Backup Script for F&B Caffe Container
# Usage: bash scripts/backup-d1.sh --local|--remote --target-db name

set -euo pipefail
umask 077

WORKER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG="$WORKER_DIR/wrangler.toml"
DB_NAME=""
MODE=""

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

echo "=== D1 Backup ==="
echo "Database: $DB_NAME"
echo "Mode: $MODE"
echo "Output: $OUTPUT_FILE"
echo ""

cd "$WORKER_DIR"
npx --no-install wrangler d1 export "$DB_NAME" "$MODE" --config "$CONFIG" --output "$OUTPUT_FILE"
[[ -s "$OUTPUT_FILE" ]] || fail "Export did not produce a non-empty SQL backup: $OUTPUT_FILE"

# Time Travel is remote-only. Capture JSON rather than scraping human output.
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

echo ""
echo "=== Backup Complete ==="
echo "File: $OUTPUT_FILE"
echo "Size: $(du -h "$OUTPUT_FILE" | cut -f1)"
