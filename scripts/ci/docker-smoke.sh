#!/usr/bin/env bash
# Smoke-test the locally built :ci images through the local one-command
# distribution stack. Build images first (see .github/workflows/ci.yml); this
# script never builds or pushes images and never writes a .env file.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

WEB_PORT="${WEB_PORT:-18080}"
API_PORT="${API_PORT:-13000}"
SMOKE_LOG_DIR="${SMOKE_LOG_DIR:-$REPO_ROOT/.docker-smoke-logs}"
COMPOSE_SRC="$REPO_ROOT/server/docker-compose.yml"
COMPOSE_PROD_SRC="$REPO_ROOT/server/docker-compose.prod.yml"
PROJECT_NAME="easybangumi-ci-${GITHUB_RUN_ID:-$$}"
BASE_URL="http://127.0.0.1:${WEB_PORT}"
TMP_WORK=""

# Keep the smoke self-contained: ignore ambient Compose and app settings that
# could otherwise override the local defaults or select the wrong images.
unset APP_MODE EASYBANGUMI_VERSION NODE_ENV COOKIE_SECURE APP_DOMAIN POSTGRES_DB \
  POSTGRES_USER POSTGRES_PASSWORD ADMIN_USERNAME ADMIN_PASSWORD ADMIN_NAME \
  WEB_BIND WEB_ORIGIN PUID PGID TZ TRUST_PROXY MEDIA_ROOT DOWNLOAD_ROOT DATABASE_URL \
  REDIS_URL QBITTORRENT_URL COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES \
  COMPOSE_ENV_FILES COMPOSE_PROJECT_DIRECTORY
export EASYBANGUMI_VERSION=ci
export WEB_BIND=127.0.0.1
export WEB_PORT API_PORT

fail() {
  printf 'docker-smoke: %s\n' "$*" >&2
  exit 1
}

compose() {
  (
    cd "$TMP_WORK" || exit 1
    docker compose -p "$PROJECT_NAME" "$@"
  )
}

capture_diagnostics() {
  mkdir -p "$SMOKE_LOG_DIR" 2>/dev/null || return 0
  : >"$SMOKE_LOG_DIR/docker-ps.json" 2>/dev/null || true
  : >"$SMOKE_LOG_DIR/docker-compose.log" 2>/dev/null || true

  if [ -z "$TMP_WORK" ] || [ ! -d "$TMP_WORK" ] || [ ! -f "$TMP_WORK/docker-compose.yml" ]; then
    return 0
  fi

  {
    compose -f docker-compose.yml ps -a --format json 2>&1 ||
      compose -f docker-compose.yml ps -a 2>&1 ||
      true
  } >"$SMOKE_LOG_DIR/docker-ps.json" 2>/dev/null || true

  {
    echo "=== docker compose ps -a ==="
    compose -f docker-compose.yml ps -a 2>&1 || true
    echo "=== logs (timestamps, no color) ==="
    compose -f docker-compose.yml logs --no-color --timestamps 2>&1 |
      sed -e 's/ci-only-postgres-password/[redacted]/g' \
        -e 's/ci-only-admin-password/[redacted]/g' \
        -e 's/easybangumi-local-only/[redacted]/g' || true
  } >"$SMOKE_LOG_DIR/docker-compose.log" 2>/dev/null || true
}

teardown_stack() {
  if [ -z "$TMP_WORK" ] || [ ! -d "$TMP_WORK" ] || [ ! -f "$TMP_WORK/docker-compose.yml" ]; then
    return 0
  fi

  if ! compose -f docker-compose.yml down -v --remove-orphans >/dev/null 2>&1; then
    printf 'docker-smoke: warning: docker compose down failed\n' >&2
  fi
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  set +e

  if [ "$status" -ne 0 ]; then
    capture_diagnostics
  fi
  teardown_stack

  if [ -n "$TMP_WORK" ] && [ -d "$TMP_WORK" ]; then
    rm -rf "$TMP_WORK"
  fi

  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

command -v docker >/dev/null 2>&1 || fail 'docker is required'
docker compose version >/dev/null 2>&1 || fail 'docker compose v2 is required'
command -v curl >/dev/null 2>&1 || fail 'curl is required'
command -v python3 >/dev/null 2>&1 || fail 'python3 is required'
[ -f "$COMPOSE_SRC" ] || fail "missing $COMPOSE_SRC"
[ -f "$COMPOSE_PROD_SRC" ] || fail "missing $COMPOSE_PROD_SRC"

TMP_WORK="$(mktemp -d "${TMPDIR:-/tmp}/easybangumi-docker-smoke.XXXXXX")" ||
  fail 'failed to create a temporary directory'
cp "$COMPOSE_SRC" "$TMP_WORK/docker-compose.yml"
cp "$COMPOSE_PROD_SRC" "$TMP_WORK/docker-compose.prod.yml"

header_value() {
  local name="$1"
  local file="$2"
  local value
  value="$(
    grep -i "^${name}:" "$file" | tail -n 1 |
      sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r' || true
  )"
  printf '%s' "$value" | tr '[:upper:]' '[:lower:]' | sed 's/[[:space:]]*$//'
}

fetch() {
  local url="$1"
  local body_file="$2"
  local headers_file="$3"
  curl -sS --max-time 20 --connect-timeout 3 -D "$headers_file" -o "$body_file" \
    -w '%{http_code}' "$url"
}

RESPONSE_CODE=""
http_get() {
  local url="$1"
  local body_file="$2"
  local headers_file="$3"
  if ! RESPONSE_CODE="$(fetch "$url" "$body_file" "$headers_file")"; then
    fail "request failed: $url"
  fi
}

http_get_cookie() {
  local url="$1"
  local body_file="$2"
  local headers_file="$3"
  local cookie_jar="$4"
  if ! RESPONSE_CODE="$(
    curl -sS --max-time 20 --connect-timeout 3 -b "$cookie_jar" \
      -D "$headers_file" -o "$body_file" -w '%{http_code}' "$url"
  )"; then
    fail "request failed: $url"
  fi
}

post_json() {
  local url="$1"
  local body="$2"
  local body_file="$3"
  local headers_file="$4"
  local cookie_jar="$5"
  curl -sS --max-time 20 --connect-timeout 3 -D "$headers_file" -o "$body_file" \
    -c "$cookie_jar" -H 'Content-Type: application/json' --data "$body" \
    -w '%{http_code}' "$url"
}

is_2xx() {
  case "$1" in
    2[0-9][0-9]) return 0 ;;
    *) return 1 ;;
  esac
}

is_4xx() {
  case "$1" in
    4[0-9][0-9]) return 0 ;;
    *) return 1 ;;
  esac
}

extract_assets() {
  python3 - "$1" <<'PY'
import re
import sys

with open(sys.argv[1], encoding="utf-8", errors="replace") as handle:
    html = handle.read()

attributes = re.findall(r"""(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')""", html)
assets = set()
for double_quoted, single_quoted in attributes:
    value = double_quoted or single_quoted
    if value.startswith("/assets/") and (value.endswith(".js") or value.endswith(".css")):
        assets.add(value)
for asset in sorted(assets):
    print(asset)
PY
}

check_health_json() {
  python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
if not isinstance(payload, dict) or payload.get("status") != "ok":
    sys.stderr.write("health payload does not contain status=ok\n")
    raise SystemExit(1)
PY
}

check_json_container() {
  python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
if not isinstance(payload, (dict, list)):
    sys.stderr.write("JSON root must be an object or array\n")
    raise SystemExit(1)
PY
}

check_local_auth_config() {
  python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
if not isinstance(payload, dict):
    sys.stderr.write("auth config must be a JSON object\n")
    raise SystemExit(1)

expected = {
    "mode": "local",
    "registrationEnabled": False,
    "inviteCreationEnabled": False,
    "passwordChangeEnabled": False,
}
for key, value in expected.items():
    if payload.get(key) != value:
        sys.stderr.write(f"auth config {key} mismatch: expected {value!r}\n")
        raise SystemExit(1)
PY
}

check_admin_me() {
  python3 - "$1" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as handle:
    payload = json.load(handle)
if (
    not isinstance(payload, dict)
    or payload.get("username") != "admin"
    or payload.get("role") != "ADMIN"
):
    sys.stderr.write("auth/me did not return the local admin user\n")
    raise SystemExit(1)
PY
}

echo 'docker-smoke: validating local Compose config without .env'
if ! compose -f docker-compose.yml config -q; then
  fail 'local Compose config validation failed'
fi

echo 'docker-smoke: validating production Compose override'
if ! (
  cd "$TMP_WORK" || exit 1
  APP_DOMAIN='ci.example.test' \
    POSTGRES_PASSWORD='ci-only-postgres-password' \
    ADMIN_PASSWORD='ci-only-admin-password' \
    docker compose -p "$PROJECT_NAME" \
      -f docker-compose.yml -f docker-compose.prod.yml config -q
); then
  fail 'production Compose config validation failed'
fi

echo 'docker-smoke: starting postgres and redis'
if ! compose -f docker-compose.yml up -d --wait --wait-timeout 180 postgres redis; then
  fail 'postgres/redis did not become healthy'
fi

echo 'docker-smoke: starting api and web (local init migration runs automatically)'
if ! compose -f docker-compose.yml up -d --wait --wait-timeout 180 api web; then
  fail 'init/api/web did not become ready'
fi

echo "docker-smoke: waiting for web edge at $BASE_URL"
deadline=$(( $(date +%s) + 90 ))
while :; do
  if curl -fsS --max-time 5 --connect-timeout 2 -o /dev/null "$BASE_URL/" 2>/dev/null; then
    break
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    fail "web edge did not become ready at $BASE_URL"
  fi
  sleep 2
done

TMP_OUT="$TMP_WORK/http"
mkdir -p "$TMP_OUT"

echo 'docker-smoke: checking index, assets, SPA fallback, API health, and catalog read'
http_get "$BASE_URL/" "$TMP_OUT/root.body" "$TMP_OUT/root.headers"
root_code="$RESPONSE_CODE"
is_2xx "$root_code" || fail "GET / returned HTTP $root_code (expected 2xx)"
root_ct="$(header_value content-type "$TMP_OUT/root.headers")"
case "$root_ct" in
  *text/html*) ;;
  *) fail "GET / returned content-type '$root_ct' (expected text/html)" ;;
esac
if ! grep -qi '<!doctype html' "$TMP_OUT/root.body"; then
  fail 'GET / body does not contain an HTML doctype'
fi

if ! extract_assets "$TMP_OUT/root.body" >"$TMP_OUT/assets.txt"; then
  fail 'failed to parse asset references from index.html'
fi

js_count=0
css_count=0
asset=""
while IFS= read -r asset || [ -n "$asset" ]; do
  [ -n "$asset" ] || continue
  case "$asset" in
    *.js)
      asset_kind='javascript'
      js_count=$((js_count + 1))
      ;;
    *.css)
      asset_kind='css'
      css_count=$((css_count + 1))
      ;;
    *) continue ;;
  esac

  http_get "$BASE_URL$asset" "$TMP_OUT/asset.body" "$TMP_OUT/asset.headers"
  asset_code="$RESPONSE_CODE"
  is_2xx "$asset_code" || fail "GET $asset returned HTTP $asset_code (expected 2xx)"
  if [ ! -s "$TMP_OUT/asset.body" ]; then
    fail "GET $asset returned an empty body"
  fi
  asset_ct="$(header_value content-type "$TMP_OUT/asset.headers")"
  if [ "$asset_kind" = 'javascript' ]; then
    case "$asset_ct" in
      *javascript*) ;;
      *) fail "GET $asset returned content-type '$asset_ct' (expected JavaScript)" ;;
    esac
  else
    case "$asset_ct" in
      *text/css*) ;;
      *) fail "GET $asset returned content-type '$asset_ct' (expected text/css)" ;;
    esac
  fi
done <"$TMP_OUT/assets.txt"
[ "$js_count" -ge 1 ] || fail 'index.html does not reference /assets/*.js'
[ "$css_count" -ge 1 ] || fail 'index.html does not reference /assets/*.css'

http_get "$BASE_URL/library/read/deep-link" "$TMP_OUT/deep.body" "$TMP_OUT/deep.headers"
deep_code="$RESPONSE_CODE"
is_2xx "$deep_code" || fail "GET /library/read/deep-link returned HTTP $deep_code (expected 2xx)"
deep_ct="$(header_value content-type "$TMP_OUT/deep.headers")"
case "$deep_ct" in
  *text/html*) ;;
  *) fail "SPA deep route returned content-type '$deep_ct' (expected text/html)" ;;
esac
if ! grep -qi '<!doctype html' "$TMP_OUT/deep.body"; then
  fail 'SPA deep route did not return index.html'
fi

http_get "$BASE_URL/assets/does-not-exist.js" "$TMP_OUT/missing.body" "$TMP_OUT/missing.headers"
missing_code="$RESPONSE_CODE"
is_4xx "$missing_code" || fail "missing asset returned HTTP $missing_code (expected 4xx)"
missing_ct="$(header_value content-type "$TMP_OUT/missing.headers")"
case "$missing_ct" in
  *text/html*) fail "missing asset returned HTML content-type '$missing_ct'" ;;
esac

http_get "$BASE_URL/api/health" "$TMP_OUT/health.body" "$TMP_OUT/health.headers"
health_code="$RESPONSE_CODE"
is_2xx "$health_code" || fail "GET /api/health returned HTTP $health_code (expected 2xx)"
if ! check_health_json "$TMP_OUT/health.body"; then
  fail 'GET /api/health did not return JSON with status "ok"'
fi

echo 'docker-smoke: checking local auth config and admin/admin login'
http_get "$BASE_URL/api/auth/config" "$TMP_OUT/auth-config.body" "$TMP_OUT/auth-config.headers"
auth_config_code="$RESPONSE_CODE"
is_2xx "$auth_config_code" ||
  fail "GET /api/auth/config returned HTTP $auth_config_code (expected 2xx)"
if ! check_local_auth_config "$TMP_OUT/auth-config.body"; then
  fail 'GET /api/auth/config did not return local mode with disabled capabilities'
fi

login_body='{"username":"admin","password":"admin"}'
if ! login_code="$(
  post_json "$BASE_URL/api/auth/login" "$login_body" "$TMP_OUT/login.body" \
    "$TMP_OUT/login.headers" "$TMP_OUT/cookies.txt"
)"; then
  fail 'POST /api/auth/login request failed'
fi
is_2xx "$login_code" || fail "POST /api/auth/login returned HTTP $login_code (expected 2xx)"
if ! grep -i '^set-cookie:' "$TMP_OUT/login.headers" | grep -qi 'httponly'; then
  fail 'POST /api/auth/login did not set an HttpOnly session cookie'
fi

http_get_cookie "$BASE_URL/api/auth/me" "$TMP_OUT/me.body" "$TMP_OUT/me.headers" "$TMP_OUT/cookies.txt"
me_code="$RESPONSE_CODE"
is_2xx "$me_code" || fail "GET /api/auth/me returned HTTP $me_code (expected 2xx)"
if ! check_admin_me "$TMP_OUT/me.body"; then
  fail 'GET /api/auth/me did not return the local admin user'
fi

http_get "$BASE_URL/api/anime" "$TMP_OUT/anime.body" "$TMP_OUT/anime.headers"
anime_code="$RESPONSE_CODE"
is_2xx "$anime_code" || fail "GET /api/anime returned HTTP $anime_code (expected 2xx)"
if ! check_json_container "$TMP_OUT/anime.body"; then
  fail 'GET /api/anime did not return a valid JSON object or array'
fi

echo 'docker-smoke: all checks passed'
