#!/usr/bin/env bash
# Deploy worker with local git SHA injected via --var GIT_COMMIT_SHA
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ -d "$SCRIPT_DIR/node_modules/.bin" ]]; then
  export PATH="${PATH}:${SCRIPT_DIR}/node_modules/.bin"
fi

FULL_SHA=$(git rev-parse HEAD)
LOCAL_SHA=$(printf '%s' "$FULL_SHA" | cut -c1-8)
WORKER_URL="${WORKER_URL:-${DEPLOY_WORKER_URL:-https://api.auraspace.cafe}}"

echo "Local SHA: $FULL_SHA"
echo "Deploying..."
npx --no-install wrangler deploy --config wrangler.toml --var "GIT_COMMIT_SHA:$FULL_SHA"

echo ""
echo "=== Verify deployment ==="
VERSION_BODY=$(curl -sf --max-time 10 "$WORKER_URL/api/version" 2>/dev/null || echo "{}")
LIVE_SHA=$(printf '%s' "$VERSION_BODY" | node -e "
  const fs = require('node:fs');
  try {
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    process.stdout.write(String(data.shortSha || '?'));
  } catch {
    process.stdout.write('N/A');
  }
")
echo "Local:  $LOCAL_SHA"
echo "Live:   $LIVE_SHA"

if [[ "$LOCAL_SHA" == "$LIVE_SHA" ]]; then
  echo "SHA match — deploy verified"
  exit 0
else
  echo "ERROR: SHA mismatch (local=$LOCAL_SHA live=$LIVE_SHA)" >&2
  exit 1
fi
