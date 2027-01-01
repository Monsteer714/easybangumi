#!/usr/bin/env bash
# Run the hermetic mocked ingestion-to-playback E2E against the locally built
# :ci images. External RSS and qBittorrent endpoints are mocked; all internal
# services, ffmpeg/HLS transcoding, database, Redis, and browser playback are real.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
E2E_ASSETS="$REPO_ROOT/scripts/ci/e2e"
COMPOSE_SRC="$REPO_ROOT/server/docker-compose.yml"
ARTIFACTS_DIR="${E2E_ARTIFACTS_DIR:-$REPO_ROOT/.e2e-artifacts}"
PROJECT_NAME="easybangumi-e2e-${GITHUB_RUN_ID:-$$}"
TMP_WORK=""

unset APP_MODE EASYBANGUMI_VERSION NODE_ENV COOKIE_SECURE APP_DOMAIN POSTGRES_DB \
  POSTGRES_USER POSTGRES_PASSWORD ADMIN_USERNAME ADMIN_PASSWORD ADMIN_NAME \
  WEB_BIND WEB_PORT WEB_ORIGIN PUID PGID TZ TRUST_PROXY MEDIA_ROOT DOWNLOAD_ROOT DATABASE_URL \
  REDIS_URL QBITTORRENT_URL QBITTORRENT_USERNAME QBITTORRENT_PASSWORD HTTP_PROXY HTTPS_PROXY \
  http_proxy https_proxy NO_PROXY no_proxy COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES \
  COMPOSE_ENV_FILES COMPOSE_PROJECT_DIRECTORY API_PORT
E2E_WEB_PORT="${E2E_WEB_PORT:-18082}"
E2E_API_PORT="${E2E_API_PORT:-13001}"
BASE_URL="http://127.0.0.1:${E2E_WEB_PORT}"
export EASYBANGUMI_VERSION=ci
export E2E_WEB_PORT
export API_PORT="$E2E_API_PORT"
export E2E_ASSETS_DIR="$E2E_ASSETS"

fail() {
  printf 'e2e-ingestion: %s\n' "$*" >&2
  exit 1
}

compose() {
  (
    cd "$TMP_WORK" || exit 1
    docker compose -p "$PROJECT_NAME" -f docker-compose.yml -f docker-compose.e2e.yml "$@"
  )
}

redact_logs() {
  sed -e 's/easybangumi-local-only/[redacted]/g' \
    -e 's/e2e-mock-password/[redacted]/g' \
    -e 's/ci-only-[A-Za-z0-9-]*/[redacted]/g'
}

capture_diagnostics() {
  mkdir -p "$ARTIFACTS_DIR/logs" 2>/dev/null || return 0
  if [ -n "$TMP_WORK" ] && [ -d "$TMP_WORK" ] && [ -f "$TMP_WORK/docker-compose.yml" ]; then
    compose ps -a --format json \
      >"$ARTIFACTS_DIR/logs/docker-ps.json" 2>&1 || true
    compose logs --no-color --timestamps 2>&1 |
      redact_logs >"$ARTIFACTS_DIR/logs/compose.log" || true
    compose exec -T postgres psql -U easybangumi -d easybangumi -c \
      'SELECT id, state, "animeId", "episodeId", title, error FROM "DownloadTask" ORDER BY "createdAt" DESC LIMIT 20;' \
      >"$ARTIFACTS_DIR/logs/tasks.txt" 2>&1 || true
    compose exec -T postgres psql -U easybangumi -d easybangumi -c \
      'SELECT id, url, "lastSyncAt", "lastError" FROM "RssFeed" ORDER BY "createdAt" DESC LIMIT 10;' \
      >"$ARTIFACTS_DIR/logs/rss-feeds.txt" 2>&1 || true
    compose exec -T postgres psql -U easybangumi -d easybangumi -c \
      'SELECT id, title, state, error FROM "RssItem" ORDER BY "createdAt" DESC LIMIT 10;' \
      >"$ARTIFACTS_DIR/logs/rss-items.txt" 2>&1 || true
    compose exec -T postgres psql -U easybangumi -d easybangumi -c \
      'SELECT "episodeId", state, "hlsPath", error FROM "MediaSource" ORDER BY "createdAt" DESC LIMIT 10;' \
      >"$ARTIFACTS_DIR/logs/media-sources.txt" 2>&1 || true
  fi
}

teardown_stack() {
  if [ -z "$TMP_WORK" ] || [ ! -d "$TMP_WORK" ] || [ ! -f "$TMP_WORK/docker-compose.yml" ]; then
    return 0
  fi
  if ! compose down -v --remove-orphans >/dev/null 2>&1; then
    printf 'e2e-ingestion: warning: docker compose down failed\n' >&2
  fi
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  set +e
  capture_diagnostics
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
[ -f "$COMPOSE_SRC" ] || fail "missing $COMPOSE_SRC"
[ -f "$E2E_ASSETS/docker-compose.e2e.yml" ] || fail 'missing E2E compose override'
[ -f "$E2E_ASSETS/mock-external.mjs" ] || fail 'missing mock-external.mjs'
[ -f "$E2E_ASSETS/fixture.mp4" ] || fail 'missing fixture.mp4'
[ -f "$E2E_ASSETS/fixtures.sql" ] || fail 'missing fixtures.sql'

mkdir -p "$ARTIFACTS_DIR/logs"
ARTIFACTS_DIR="$(cd "$ARTIFACTS_DIR" && pwd)"
rm -rf "$ARTIFACTS_DIR/playwright"
mkdir -p "$ARTIFACTS_DIR/playwright"

TMP_WORK="$(mktemp -d "${TMPDIR:-/tmp}/easybangumi-e2e.XXXXXX")" ||
  fail 'failed to create a temporary directory'
cp "$COMPOSE_SRC" "$TMP_WORK/docker-compose.yml"
cp "$E2E_ASSETS/docker-compose.e2e.yml" "$TMP_WORK/docker-compose.e2e.yml"

echo 'e2e-ingestion: validating Compose override'
compose config -q

echo 'e2e-ingestion: starting postgres and redis'
compose up -d --wait --wait-timeout 180 postgres redis ||
  fail 'postgres/redis did not become healthy'

echo 'e2e-ingestion: starting init, api, web, and mock-external'
compose up -d --wait --wait-timeout 180 api web mock-external ||
  fail 'api/web/mock-external did not become ready'

echo 'e2e-ingestion: seeding fixture catalog'
compose exec -T postgres \
  psql -U easybangumi -d easybangumi -v ON_ERROR_STOP=1 -f - <"$E2E_ASSETS/fixtures.sql" ||
  fail 'fixture catalog seed failed'

echo 'e2e-ingestion: starting worker'
compose up -d --wait --wait-timeout 120 worker ||
  fail 'worker did not start'

deadline=$(( $(date +%s) + 90 ))
while :; do
  if curl -fsS --max-time 5 --connect-timeout 2 -o /dev/null "$BASE_URL/" 2>/dev/null; then
    break
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    fail "web edge did not become ready at $BASE_URL"
  fi
  sleep 1
done

echo "e2e-ingestion: running Playwright E2E against $BASE_URL"
export E2E_BASE_URL="$BASE_URL"
export E2E_ARTIFACTS_DIR="$ARTIFACTS_DIR"
set +e
(cd "$REPO_ROOT" && npx playwright test --config e2e/playwright.config.ts)
playwright_status=$?
set -e

if [ "$playwright_status" -ne 0 ]; then
  echo "e2e-ingestion: Playwright failed with exit code $playwright_status" >&2
  exit "$playwright_status"
fi

echo 'e2e-ingestion: all checks passed'
