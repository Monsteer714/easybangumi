# Mock API Playwright smoke (C3-1)

C3-1 is the fast, backend-free browser regression gate for the built web app. Normative acceptance: [ci-roadmap.md](./ci-roadmap.md) Phase C3 / C3-1.

## Scope

Playwright Chromium runs against `web/dist` served by `vite preview`; all HTTP API traffic is fulfilled by deterministic fixtures in `e2e/mock/mock-api.ts`. No API server, database, Redis, or external network is used.

Covered chains:

- Local-mode `admin/admin` login (`/api/auth/config` local flags; login/logout/auth-me fixture state).
- Catalog `/index`: fixture anime cards and watch links.
- Library `/library`: authenticated `/api/library` entries, tab switching and catalog joins.
- Watch page mount `/watch/:slug/:ep`: detail lookup, episode list, and processing gate (real HLS playback stays in C3-4).
- Rooms permissions `/rooms/:id`: host vs guest contexts (permission metrics/member labels and guest episode-switch denial) with `/socket.io/**` blocked; no realtime socket behavior.
- Manage review binding `/manage`: RSS `NEEDS_REVIEW` item selection, target episode input, and exact `POST /api/admin/rss/items/:id/bind` request payload/UI update.

## Local run

```sh
npm ci --workspace=web --include-workspace-root
npm run build --workspace=web
npx playwright install chromium
npm run test:e2e:mock
```

Artifacts (HTML report, traces/screenshots/videos on failure) are written under `.e2e-artifacts/mock-smoke/`. Override the preview port with `E2E_MOCK_PORT` (default `43173`).

## CI policy and limits

- `.github/workflows/ci.yml` job `E2E / mock Playwright smoke` runs after building the web app, installs Chromium, runs the suite, and uploads `.e2e-artifacts/mock-smoke` (`include-hidden-files: true`) on every outcome.
- Required branch protection includes this check; failures upload trace/screenshot evidence.
- Limits: API shapes are fixtures, not a live backend contract check (that is C3-3); no real HLS/transcode playback (C3-4), no real Socket.IO sync/chat/reconnect or room control protocol, no public workspace roles, production invite/reset/change-password, mobile/multi-browser matrix, or real external network.
