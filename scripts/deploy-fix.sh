#!/usr/bin/env bash
# deploy-fix.sh — Force custom domain to use latest deployment
#
# Fixes the "custom domain stuck on old deployment" problem by:
# 1. Deleting all but the last 3 Pages deployments (so Cloudflare serves fresh)
# 2. Rebuilding and deploying with cache-busting version.json
# 3. Verifying the custom domain serves the correct version
#
# Usage:
#   bash scripts/deploy-fix.sh [--skip-build] [--skip-cleanup]
#
# Options:
#   --skip-build    Skip vite build, deploy existing dist/ (use after a local build fix)
#   --skip-cleanup  Skip old deployment cleanup, just rebuild + deploy

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT_NAME="fnb-caffe-container"
DIST_DIR="$PROJECT_DIR/dist"
BRANCH="main"
CUSTOM_DOMAIN="${DEPLOY_PAGES_DOMAIN:-auraspace.cafe}"
CUSTOM_DOMAIN_URL="${DEPLOY_PAGES_URL:-https://$CUSTOM_DOMAIN}"
MAX_RETRIES="${DEPLOY_VERIFY_RETRIES:-5}"
RETRY_DELAY="${DEPLOY_VERIFY_RETRY_DELAY:-5}"
KEEP_LATEST="${DEPLOY_KEEP_LATEST:-3}"

if [[ -d "$PROJECT_DIR/worker/node_modules/.bin" ]]; then
  export PATH="${PATH}:${PROJECT_DIR}/worker/node_modules/.bin"
fi

if ! [[ "$KEEP_LATEST" =~ ^[0-9]+$ ]]; then
  echo "ERROR: DEPLOY_KEEP_LATEST must be a non-negative integer (got '$KEEP_LATEST')" >&2
  exit 1
fi

SKIP_BUILD=false
SKIP_CLEANUP=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build) SKIP_BUILD=true; shift ;;
    --skip-cleanup) SKIP_CLEANUP=true; shift ;;
    *) echo "ERROR: Unknown option: $1"; exit 1 ;;
  esac
done

echo ""
echo "============================================"
echo "  Deploy Fix — Force custom domain update"
echo "  Project:  $PROJECT_NAME"
echo "  Domain:   $CUSTOM_DOMAIN"
echo "  Branch:   $BRANCH"
echo "============================================"
echo ""

# ── Step 0: Prerequisites ─────────────────────────────────────────────────
if ! command -v wrangler &>/dev/null && ! npx --no-install wrangler --version &>/dev/null 2>&1; then
  echo "ERROR: wrangler not found. Install with: npm install -g wrangler"
  exit 1
fi

# ── Step 1: Clean up old deployments (keep only last N) ───────────────────
if [[ "$SKIP_CLEANUP" == "false" ]]; then
  echo "[1/3] Cleaning up old Cloudflare Pages deployments..."
  echo "  Keeping only the $KEEP_LATEST most recent deployments."

  # List deployments (Wrangler lists newest-first), retain the newest KEEP_LATEST, and delete older ones
  DEPLOYMENTS_JSON=$(npx --no-install wrangler pages deployment list \
    --project-name="$PROJECT_NAME" --branch="$BRANCH" 2>/dev/null || echo "[]")

  # wrangler outputs a table (plain or box-drawn with │ / |), not JSON. Parse the ID column.
  DEPLOY_IDS=$(printf '%s\n' "$DEPLOYMENTS_JSON" | awk -v keep="$KEEP_LATEST" '
    {
      line = $0
      gsub(/\033\[[0-9;]*m/, "", line)
      gsub(/│/, "|", line)
      sub(/^[[:space:]]*\|?[[:space:]]*/, "", line)
      if (match(line, /^[0-9a-fA-F-]+([[:space:]|]|$)/)) {
        id = substr(line, RSTART, RLENGTH)
        sub(/[[:space:]|]+$/, "", id)
        if (length(id) >= 8 && id ~ /^[0-9a-fA-F][0-9a-fA-F-]+[0-9a-fA-F]$/) {
          ids[++count] = id
        }
      }
    }
    END {
      # Wrangler lists deployments newest-first; keep the first KEEP_LATEST and delete older ones
      for (i = keep + 1; i <= count; i++) {
        print ids[i]
      }
    }
  ')

  DELETED_COUNT=0
  for DEPLOY_ID in $DEPLOY_IDS; do
    echo "  Deleting deployment $DEPLOY_ID..."
    npx --no-install wrangler pages deployment delete \
      --project-name="$PROJECT_NAME" --yes "$DEPLOY_ID" 2>/dev/null && \
      DELETED_COUNT=$((DELETED_COUNT + 1)) || \
      echo "    WARNING: Could not delete $DEPLOY_ID (may be active)"
  done

  if [[ "$DELETED_COUNT" -eq 0 ]]; then
    echo "  No old deployments to clean up."
  else
    echo "  Deleted $DELETED_COUNT old deployment(s)."
  fi
else
  echo "[1/3] Skipping deployment cleanup (--skip-cleanup)"
fi

# ── Step 2: Build + Deploy ───────────────────────────────────────────────
cd "$PROJECT_DIR"

if [[ "$SKIP_BUILD" == "false" ]]; then
  echo ""
  echo "[2/3] Building frontend with Vite..."
  npx vite build --mode production 2>&1 | tail -5
else
  echo ""
  echo "[2/3] Skipping build (--skip-build), using existing dist/"
fi

# Generate cache-busting version.json
echo ""
echo "  Copying static SEO and signage assets to dist..."
mkdir -p "$DIST_DIR"
cp "$PROJECT_DIR/robots.txt" "$PROJECT_DIR/sitemap.xml" "$DIST_DIR/" 2>/dev/null || true
mkdir -p "$DIST_DIR/signage" && cp -r "$PROJECT_DIR"/signage-widgets/*.html "$DIST_DIR/signage/" 2>/dev/null || true

echo "  Generating cache-busting version.json..."
GIT_COMMIT_SHA_FULL=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
GIT_COMMIT_SHORT=$(echo "$GIT_COMMIT_SHA_FULL" | cut -c1-8)
BUILD_TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
cat > "$DIST_DIR/version.json" << VERSIONEOF
{
  "sha": "$GIT_COMMIT_SHA_FULL",
  "shortSha": "$GIT_COMMIT_SHORT",
  "buildTime": "$BUILD_TIMESTAMP",
  "deployScript": "deploy-fix.sh"
}
VERSIONEOF
echo "  version.json: $GIT_COMMIT_SHORT @ $BUILD_TIMESTAMP"

echo ""
echo "  Deploying to Cloudflare Pages (branch=$BRANCH)..."
npx --no-install wrangler pages deploy "$DIST_DIR" \
  --project-name="$PROJECT_NAME" \
  --branch="$BRANCH" 2>&1 | tail -5

# ── Step 3: Verify custom domain ─────────────────────────────────────────
echo ""
echo "[3/3] Verifying custom domain $CUSTOM_DOMAIN..."
echo "  Expected SHA: $GIT_COMMIT_SHORT"

VERIFIED=false
for i in $(seq 1 $MAX_RETRIES); do
  echo "  [Attempt $i/$MAX_RETRIES] Checking $CUSTOM_DOMAIN_URL/version.json..."

  PAGES_VERSION_JSON=$(curl -s --max-time 5 "$CUSTOM_DOMAIN_URL/version.json" 2>/dev/null || echo '{}')
  PAGES_SHA=$(echo "$PAGES_VERSION_JSON" | grep -o '"shortSha"[^,]*' | cut -d'"' -f4 || echo "MISSING")
  PAGES_HTTP=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$CUSTOM_DOMAIN_URL/version.json" 2>/dev/null || echo "000")

  echo "    HTTP $PAGES_HTTP | SHA: $PAGES_SHA"

  if [[ "$PAGES_SHA" == "$GIT_COMMIT_SHORT" ]]; then
    echo "  SUCCESS: Custom domain is serving the correct version."
    VERIFIED=true
    break
  fi

  if [[ $i -lt $MAX_RETRIES ]]; then
    echo "  SHA mismatch or not propagated yet. Retrying in ${RETRY_DELAY}s..."
    sleep $RETRY_DELAY
  fi
done

echo ""
echo "============================================"
if [[ "$VERIFIED" == "true" ]]; then
  echo "  DEPLOY FIX COMPLETE — Custom domain updated."
else
  echo "  DEPLOY FIX FAILED — Build + deploy ran, but custom domain"
  echo "  still shows old content after $MAX_RETRIES attempts. Try one of:"
  echo ""
  echo "  1. Purge Cloudflare cache manually:"
  echo "     Dashboard -> auraspace.cafe -> Caching -> Purge Everything"
  echo ""
  echo "  2. Run again after a few minutes:"
  echo "     bash scripts/deploy-fix.sh --skip-build"
  echo ""
  echo "  3. Check Cloudflare Pages custom domain config:"
  echo "     Dashboard -> Workers & Pages -> $PROJECT_NAME -> Custom domains"
  echo ""
  echo "  Deployed SHA: $GIT_COMMIT_SHORT"
  echo "  Live Pages SHA: $PAGES_SHA"
  echo "============================================"
  echo ""
  echo "ERROR: Custom domain SHA DISCREPANCY after $MAX_RETRIES attempts: pages=$PAGES_SHA local=$GIT_COMMIT_SHORT (HTTP $PAGES_HTTP)" >&2
  exit 1
fi
echo "============================================"
echo ""
