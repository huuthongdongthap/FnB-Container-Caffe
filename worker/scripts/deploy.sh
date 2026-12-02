#!/usr/bin/env bash
# F&B Caffe Container — Production Deploy Script
# Usage: bash scripts/deploy.sh [--skip-tests] [--skip-smoke]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$WORKER_DIR"

if [[ -d "$WORKER_DIR/node_modules/.bin" ]]; then
  export PATH="${PATH}:${WORKER_DIR}/node_modules/.bin"
fi

SKIP_TESTS=false
SKIP_SMOKE=false

for arg in "$@"; do
  case $arg in
    --skip-tests) SKIP_TESTS=true ;;
    --skip-smoke) SKIP_SMOKE=true ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

WORKER_URL="${DEPLOY_WORKER_URL:-https://aura-space-worker.sadec-marketing-hub.workers.dev}"
PAGES_URL="${DEPLOY_PAGES_URL:-https://auraspace.cafe}"

echo "========================================"
echo "  F&B Caffe Container — Deploy"
echo "========================================"
echo "Worker URL: $WORKER_URL"
echo "Pages URL:  $PAGES_URL"
echo ""

# ── 1. Preflight Checks ──────────────────────────────────────────────────────
echo "[1/6] Preflight Checks"

# Node + wrangler
command -v node >/dev/null || { echo "ERROR: node not found" >&2; exit 1; }
command -v npx >/dev/null || { echo "ERROR: npx not found" >&2; exit 1; }
npx --no-install wrangler --version >/dev/null || { echo "ERROR: wrangler not found" >&2; exit 1; }

# Git clean
if ! git diff --quiet 2>/dev/null || ! git diff --cached --quiet 2>/dev/null; then
  echo "WARN: Working tree has uncommitted changes"
  git status --short 2>/dev/null || true
fi

# Commit SHA for version endpoint
GIT_FULL_SHA=$(git rev-parse HEAD)
GIT_SHA=$(printf '%s' "$GIT_FULL_SHA" | cut -c1-8)
echo "  Git SHA: $GIT_SHA"

# Required secrets check (presence only, no values; supports JSON and table output)
echo "  Checking secret presence..."
SECRETS=("JWT_SECRET" "PAYOS_CLIENT_ID" "PAYOS_API_KEY" "PAYOS_CHECKSUM_KEY")
SECRET_LIST_OUTPUT=$(npx --no-install wrangler secret list 2>/dev/null || true)
for s in "${SECRETS[@]}"; do
  printf '%s\n' "$SECRET_LIST_OUTPUT" | grep -qE "\"name\"[[:space:]]*:[[:space:]]*\"${s}\"|^[[:space:]│|]*${s}([[:space:]│|]|$)" || {
    echo "ERROR: Secret $s not set" >&2
    exit 1
  }
  echo "    $s: ✓"
done

# Bindings check
echo "  Checking D1/KV/DO bindings..."
npx --no-install wrangler d1 list | grep -q "fnb-caffe-db" || { echo "ERROR: D1 fnb-caffe-db not found" >&2; exit 1; }
echo "    D1: ✓"

echo "  Preflight: PASSED"

# ── 2. TypeCheck + Build ─────────────────────────────────────────────────────
echo "[2/6] TypeCheck + Build"
npx --no-install tsc --noEmit || { echo "FAIL: TypeScript errors" >&2; exit 1; }
echo "  TypeCheck: PASSED"

# ── 3. Tests ─────────────────────────────────────────────────────────────────
if [[ "$SKIP_TESTS" == false ]]; then
  echo "[3/6] Unit/Integration Tests"
  npx --no-install vitest run || { echo "FAIL: Tests failed" >&2; exit 1; }
  echo "  Tests: PASSED"
else
  echo "[3/6] Skipping tests (--skip-tests)"
fi

# ── 4. Deploy Worker ─────────────────────────────────────────────────────────
echo "[4/6] Deploy Worker"
DEPLOY_OUTPUT=$(npx --no-install wrangler deploy --config wrangler.toml --minify --var "GIT_COMMIT_SHA:$GIT_FULL_SHA" 2>&1)
echo "$DEPLOY_OUTPUT"
DEPLOY_ID=$(printf '%s\n' "$DEPLOY_OUTPUT" | node -e "
  const fs = require('node:fs');
  const out = fs.readFileSync(0, 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
  const match =
    out.match(/^\s*(?:Worker\s+|Current\s+)?Version\s+ID:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/im) ||
    out.match(/\b(deployment-[a-z0-9-]+)\b/i);
  process.stdout.write(match ? match[1] : 'unknown');
")
echo "  Deployment ID: $DEPLOY_ID"

# ── 5. Health Check ──────────────────────────────────────────────────────────
echo "[5/6] Health Check"
MAX_RETRIES="${DEPLOY_VERIFY_RETRIES:-10}"
RETRY_DELAY="${DEPLOY_VERIFY_RETRY_DELAY:-3}"
HEALTH_OK=false

for i in $(seq 1 "$MAX_RETRIES"); do
  HEALTH_STATUS=$(curl -sS -o /dev/null -w "%{http_code}" "$WORKER_URL/api/health?db=1" 2>/dev/null || echo "000")
  if [[ "$HEALTH_STATUS" == "200" ]]; then
    HEALTH_BODY=$(curl -sS "$WORKER_URL/api/health?db=1" 2>/dev/null || echo "{}")
    if printf '%s' "$HEALTH_BODY" | node -e "
      const fs = require('node:fs');
      try {
        const body = JSON.parse(fs.readFileSync(0, 'utf8'));
        process.exit(body.status === 'healthy' || body.status === 'degraded' || body.ok === true ? 0 : 1);
      } catch {
        process.exit(1);
      }
    "; then
      echo "  Health: OK ($HEALTH_BODY)"
      HEALTH_OK=true
      break
    fi
  fi
  echo "  Health check $i/$MAX_RETRIES: HTTP $HEALTH_STATUS (retrying in ${RETRY_DELAY}s...)"
  sleep "$RETRY_DELAY"
done

if [[ "$HEALTH_OK" == false ]]; then
  echo "ERROR: Health check failed after $MAX_RETRIES attempts" >&2
  exit 1
fi

# ── 6. Smoke Tests ───────────────────────────────────────────────────────────
if [[ "$SKIP_SMOKE" == false ]]; then
  echo "[6/6] Post-Deploy Smoke Tests"
  bash "$SCRIPT_DIR/smoke-production.sh" "$WORKER_URL" || { echo "FAIL: Smoke tests failed" >&2; exit 1; }
  echo "  Smoke: PASSED"
else
  echo "[6/6] Skipping smoke tests (--skip-smoke)"
fi

echo ""
echo "========================================"
echo "  DEPLOY SUCCESS"
echo "========================================"
echo "Worker:      $WORKER_URL"
echo "Pages:       $PAGES_URL"
echo "Deployment:  $DEPLOY_ID"
echo "Git SHA:     $GIT_SHA"
echo ""
echo "Next Steps:"
echo "  1. Verify admin panel: $PAGES_URL/admin"
echo "  2. Monitor alerts (Telegram) for 10 minutes"
echo '  3. Rollback Worker if issues: npx wrangler rollback --config wrangler.toml --message "Emergency rollback"'
echo ""
