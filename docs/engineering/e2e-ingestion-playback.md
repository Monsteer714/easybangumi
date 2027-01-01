# Mocked ingestion-to-playback E2E (C3-4)

C3-4 verifies the existing local-mode ingestion and playback path in a real Compose stack while mocking only external services. Normative acceptance: [ci-roadmap.md](./ci-roadmap.md) Phase C3 / C3-4.

## Scope

Real services and artifacts:

- PostgreSQL 16, Redis 7, API, Worker, Web/Caddy from the locally built `:ci` images.
- Real RSS parsing/matching, BullMQ queues, qBittorrent client protocol, ffmpeg HLS transcode, Playback API/media serving, and Playwright browser playback.

Mocked or fixture boundaries:

- Mock RSS HTTP feed and qBittorrent WebAPI (`scripts/ci/e2e/mock-external.mjs`).
- Fixture catalog rows (`scripts/ci/e2e/fixtures.sql`) and tiny committed H.264/AAC MP4 (`scripts/ci/e2e/fixture.mp4`).
- No real Mikan/Bangumi/qBittorrent/BitTorrent/external network access.
- Test-only Compose override (`scripts/ci/e2e/docker-compose.e2e.yml`) keeps production Compose/images untouched. The worker maps `rss-fixture.test` to a documentation public IP in `/etc/hosts` so SSRF validation passes, then uses the existing `HTTP_PROXY`/`NO_PROXY` support to fetch the RSS feed from the mock service.

## Scenario

1. `admin/admin` logs in on the local-mode web edge.
2. `/manage` adds a mock RSS subscription and triggers sync.
3. RSS auto-matches the fixture Anime/Episode and creates a DownloadTask.
4. The mock qBittorrent reports the completed fixture file; the real Worker transcodes it with ffmpeg.
5. The task becomes `READY`; `/watch/e2e-fixture-anime/1` starts playback (autoplay when allowed, click fallback when blocked) and the test asserts `video.duration > 0`, `currentTime > 0.5`, and successful HLS playlist/segment responses (`200`/`206` Range).

## Local run

Prerequisites: Docker with Compose v2.24+ (`!override` support), Node 22+, npm, and a Playwright browser with H.264/AAC support. Build the three `:ci` images exactly as CI does:

```sh
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .

npm ci --workspaces=false
npx playwright install chrome   # Linux may need --with-deps
npm run typecheck:e2e
E2E_BROWSER_CHANNEL=chrome npm run e2e:ingestion
npm run test:e2e:summary
```

The script creates a temporary Compose project, seeds fixtures, runs Playwright, captures redacted diagnostics under `.e2e-artifacts/`, and tears the stack down. Optional environment overrides: `E2E_WEB_PORT` (default `18082`), `E2E_ARTIFACTS_DIR` (default `.e2e-artifacts`), `E2E_BROWSER_CHANNEL` (`chrome` in CI; bundled Chromium only if it decodes H.264/AAC).

## CI policy and limits

- `.github/workflows/e2e.yml` runs `E2E / mocked ingestion to playback` on every PR as a **non-blocking** check, plus nightly schedule and `workflow_dispatch`. CI installs branded Chrome and sets `E2E_BROWSER_CHANNEL=chrome` because Chromium builds without proprietary codecs cannot decode the H.264/AAC HLS output.
- Chromium-only, single worker, CI `retries: 1`; `scripts/ci/e2e-summary.mjs` writes pass/fail and retry-passed counts to the job summary. Playwright trace/video/screenshot and redacted Compose/DB diagnostics are always uploaded as artifacts.
- Promote to a required check only after 5 consecutive successful runs with observed stable runtime, updating `ci-roadmap.md` and branch protection first.
- Not covered: C3-1 mock-API UI smoke, C3-3 runtime OpenAPI contract validation, C3-2 public-beta workspace/public roles/private media/staging/TLS/alerting, real external feed/torrent behavior, manual review binding, subtitles/PGS, or multi-browser/mobile matrix.
