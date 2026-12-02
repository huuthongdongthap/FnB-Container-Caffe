#!/usr/bin/env bash
set -euo pipefail

# Build and deploy only the compiled static bundle in dist/.
# Never rsync or upload the repository root to Cloudflare Pages.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="$ROOT_DIR/dist"

cd "$ROOT_DIR"
npm run build

if [[ ! -d "$DIST_DIR" ]]; then
  echo "ERROR: Build output directory not found at $DIST_DIR" >&2
  exit 1
fi

wrangler pages deploy "$DIST_DIR" --project-name=fnb-caffe-container --branch=main --commit-dirty=true
