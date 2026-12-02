#!/usr/bin/env bash
set -euo pipefail

BASE="http://localhost:8787"
EXPECTED_SHA="${EXPECTED_SHA:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --expected-sha)
      EXPECTED_SHA="${2:-}"
      shift 2
      ;;
    *)
      BASE="$1"
      shift
      ;;
  esac
done

EMAIL="smoke+$(date +%s)@aura.test"
PASSWORD="Passw0rd!"
NAME="Smoke User"
PHONE="0900000000"

pass() { printf 'PASS %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*"; exit 1; }

echo "BASE=$BASE"

# 0 Health check (fail-closed JSON readiness)
HEALTH=$(curl -sS "$BASE/api/health") || fail "health-connect"
echo "$HEALTH" | jq -e '.status == "ok" or .status == "healthy"' >/dev/null 2>/dev/null && pass "health" || fail "health: $HEALTH"

# 1 Register
REG_BODY=$(cat <<EOF
{"email":"$EMAIL","password":"$PASSWORD","name":"$NAME","phone":"$PHONE"}
EOF
)
REG=$(curl -sS -X POST "$BASE/api/auth/register" \
  -H 'Content-Type: application/json' \
  -d "$REG_BODY") || fail "register-connect"
echo "$REG" | jq -e '.email' >/dev/null 2>/dev/null && pass "register" || fail "register: $REG"

# 2 Session check (unauthenticated request must return 401 or authenticated user payload)
SES_RESP=$(curl -sS -w "\n%{http_code}" "$BASE/api/auth/session") || fail "session-connect"
SES_STATUS=$(echo "$SES_RESP" | tail -n1)
SES_BODY=$(echo "$SES_RESP" | sed '$d')
if [[ "$SES_STATUS" == "401" ]] || echo "$SES_BODY" | jq -e '.email // .user.email' >/dev/null 2>/dev/null; then
  pass "session-check ($SES_STATUS)"
else
  fail "session: HTTP $SES_STATUS $SES_BODY"
fi

# 3 Create tenant (unauthenticated/unverified must return 401/403, not 500)
TENANT_BODY=$(cat <<EOF
{"name":"Smoke Tenant","slug":"smoke-tenant","container_size":"20ft","zone":"A"}
EOF
)
TEN_RESP=$(curl -sS -w "\n%{http_code}" -X POST "$BASE/api/saas/tenants/create" \
  -H 'Content-Type: application/json' \
  -d "$TENANT_BODY") || fail "tenant-create-connect"
TEN_STATUS=$(echo "$TEN_RESP" | tail -n1)
TEN_BODY=$(echo "$TEN_RESP" | sed '$d')
if [[ "$TEN_STATUS" =~ ^(401|403)$ ]] || echo "$TEN_BODY" | jq -e '.id // .data.id' >/dev/null 2>/dev/null; then
  pass "tenant-create-guard ($TEN_STATUS)"
else
  fail "tenant-create: HTTP $TEN_STATUS $TEN_BODY"
fi

# 4 Pricing
PRICE=$(curl -sS "$BASE/api/saas/pricing") || fail "pricing-connect"
echo "$PRICE" | jq -e '. | length' >/dev/null 2>/dev/null && pass "pricing" || fail "pricing: $PRICE"

# 5 Subscriptions list
SUB=$(curl -sS "$BASE/api/subscriptions") || fail "subscriptions-connect"
echo "$SUB" | jq -e '. | length' >/dev/null 2>/dev/null && pass "subscriptions-list" || fail "subscriptions-list: $SUB"

# 6 Receipt route exists (requires invoice id — preflight only; expect 401/404, not 500)
REC=$(curl -sS "$BASE/api/subscriptions/invoices/999999/receipt" -w "\n%{http_code}") || fail "receipt-connect"
STATUS=$(echo "$REC" | tail -n1 || echo 000)
BODY=$(echo "$REC" | sed '$d')
if [[ "$STATUS" =~ ^(401|404)$ ]]; then
  pass "receipt-route-returns-expected-status-$STATUS"
else
  fail "receipt-status-$STATUS body: $BODY"
fi

# 7 Version (fail-closed: require valid non-unknown shortSha and optional EXPECTED_SHA match)
VER=$(curl -sS "$BASE/api/version") || fail "version-connect"
SHORT_SHA=$(echo "$VER" | jq -r '.shortSha // empty' 2>/dev/null || true)
if [[ -z "$SHORT_SHA" || "$SHORT_SHA" == "unknown" || "$SHORT_SHA" == "null" ]]; then
  fail "version-invalid-sha: $VER"
fi
if [[ -n "$EXPECTED_SHA" ]]; then
  EXPECTED_SHORT="${EXPECTED_SHA:0:8}"
  if [[ "${SHORT_SHA:0:8}" != "$EXPECTED_SHORT" ]]; then
    fail "version-sha-mismatch: expected $EXPECTED_SHORT, got $SHORT_SHA"
  fi
fi
pass "version ($SHORT_SHA)"

pass "smoke-ok"
