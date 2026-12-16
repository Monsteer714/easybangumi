# EasyBangumi Engineering Roadmap

> Status: **Frozen v1 — 2026-12-17**
> Scope: CI/quality baseline, implementation phases, acceptance gates, and release/operations roadmap for local mode (implemented) and public multi-tenant beta (planned).
> Change control: phase scope/order/acceptance changes require updating [REQUIREMENTS.md](../REQUIREMENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), and this document in an issue/PR.
> Gap evidence and remaining work: [gaps.md](./gaps.md). Current verified operations: [docker.md](./docker.md), [local-mode.md](./local-mode.md), [codecov.md](./codecov.md).

## 1. Current baseline (verified)

### 1.1 CI jobs and required checks

`.github/workflows/ci.yml` runs on pull requests, pushes to `main`, merge queue, and `workflow_dispatch`, with PR concurrency cancellation and four parallel jobs:

| Job                                         | Contents                                                                                                                                                                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Server / contract, typecheck, test, build` | `openapi:check`, `prisma generate`, typecheck, 580 unit tests, 18 PostgreSQL/Redis integration tests, unit/integration coverage, Codecov uploads, build                                                                      |
| `Web / generated types, typecheck, build`   | `api:check`, typecheck, 101 Vitest tests, coverage, Codecov upload, build                                                                                                                                                    |
| `Quality / lint, format`                    | root `npm ci --workspaces=false`, `eslint . --max-warnings=0`, `prettier . --check`                                                                                                                                          |
| `Docker / build, compose, smoke`            | Buildx builds `server` runtime/tools + `web` `:ci` images with GHA cache (`push: false`), validates local/no-`.env` and production overlay Compose config, runs minimal local smoke, uploads redacted diagnostics on failure |

`main` branch protection (strict, squash-only, admins enforced) requires:

- `Server / contract, typecheck, test, build` (GitHub Actions app 15368)
- `Web / generated types, typecheck, build` (GitHub Actions app 15368)
- `Quality / lint, format` (GitHub Actions app 15368)
- `codecov/patch` (Codecov app 254)
- `Docker / build, compose, smoke` (GitHub Actions app 15368)

### 1.2 Verified quality gates

- **Coverage thresholds**: server unit global statements 70 / branches 65 / functions 70 / lines 75 plus core per-file floors; web global 30/35/30/35 plus page floors; server integration report-only. Values/scope: [coverage-baseline.md](./coverage-baseline.md).
- **Codecov**: OIDC uploads for `server-unit`, `server-integration`, `web`; merged `server` component data; current Codecov Developer plan omits Project Coverage statuses for public repos, so only `codecov/patch` (target 80%, threshold 0%, PR-only) is required and Vitest floors remain the project/component regression gate. Details/limits: [codecov.md](./codecov.md).
- **Docker smoke verified**: local Compose without `.env`, auto `init` migration, healthy api/web, `/api/auth/config` local flags, `admin/admin` through web edge → HttpOnly cookie → `/api/auth/me`, SPA HTML/assets/MIME/SPA fallback/missing asset 4xx/API health/DB-backed catalog read; production overlay rejects missing `POSTGRES_PASSWORD`/`ADMIN_PASSWORD`/`APP_DOMAIN`; source build override resolves consistently from repo root and `server/`. Cold Docker job ~3m59s, warm ~1m8s at verification time.
- **Local mode**: implemented and verified in PRs #29/#30 (`APP_MODE=local|production`, fixed local `admin/admin`, normal HttpOnly Session, disabled register/invite/change-password with 403, `/api/auth/config`, frontend registration hidden, one-command local startup, explicit production `tools` path).

### 1.3 Completion definition

A capability counts as **Done/Verified** only when:

1. A reproducible local/CI command exists and was executed on a clean checkout or named staging environment.
2. The result was observed (not inferred) and failure paths/diagnostics are defined.
3. Gate/alert policy is explicit (required check, fail-closed, or documented limitation).
4. Docs record commands, configuration, limitations, and unverified boundaries.
5. Required checks stay green on `main`.

Unverified behavior is labeled Planned/Unverified; code presence alone is not Done. The current tests/gates execute in isolated test containers/mocks; production TLS, media `forward_auth`, GHCR publishing, staging deployment, backup/restore drills, and the public multi-tenant feature are not yet Done.

## 2. Implementation phases (frozen order)

Dependencies are strict: workspace/tenant foundation must precede public auth/product UI; object storage/API media delivery must precede public media exposure; staging/release/backup/compliance gates must precede public invite beta. Each phase should be split into reviewable PRs with its own verification.

### Phase 0 — Local distribution and quality foundation (Done)

| ID   | Deliverable                                                               | Acceptance                                                                                                                                                                                                                                          | Status             |
| ---- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| P0-1 | Root lint/format + required quality check                                 | `eslint --max-warnings=0` and `prettier --check` run in required `Quality` job; main branch protection requires it                                                                                                                                  | Done               |
| P0-2 | npm workspaces, coverage artifacts, threshold floors, Codecov patch check | root lockfile/workspaces; Server/Web run coverage and upload artifacts; Vitest floors pass and fail when raised; OIDC Codecov uploads work; `codecov/patch` required with documented Developer-plan Project Coverage limit                          | Done               |
| P0-3 | Container split, local/prod Compose, web edge image, Caddy asset 404      | server runtime excludes dev dependencies; tools has no demo data; web image bakes dist+Caddyfile; local Compose no-build/no-host-mount/loopback defaults; prod overlay explicit secrets + secure cookies; build/config/smoke verified               | Done               |
| P0-4 | Required Docker CI gate                                                   | parallel `Docker / build, compose, smoke` builds three images with cache, validates Compose, runs local smoke, uploads diagnostics, required on `main` bound to GitHub Actions                                                                      | Done               |
| P0-5 | Local mode auth + one-command startup                                     | `APP_MODE` guard; fixed `admin/admin` with normal Session; disabled register/invites/change-password (UI hidden + API 403); `/api/auth/config`; no-`.env` local Compose + auto init migration; source build override; full local smoke and CI green | Done               |
| P0-6 | Frozen requirements/architecture/roadmap/gaps                             | Four frozen docs rewritten; old single-scope assumptions cleared; phases/acceptance/gaps listed; docs-only PR passes CI                                                                                                                             | Done (this freeze) |

### Phase 1 — Workspace/tenant foundation (Planned)

| ID   | Deliverable                              | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                           | Status  |
| ---- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| P1-1 | Workspace schema + data migration        | Add workspace/tenant model (Workspace/Membership with owner/admin/member, platform_admin separation from workspace roles), workspace-scoped keys for LibraryEntry/WatchProgress/Room/invite/etc., global Anime/Episode/MediaSource stay global; migration maps legacy single-tenant data to default shared workspace per FR-MIGRATION-01; backup/irreversible migration docs; migration tests preserve data/ownership/progress/rooms | Planned |
| P1-2 | Tenant context and isolation enforcement | Application layer enforces workspace scope on all tenant reads/writes/admin paths; cross-tenant list/read/write/delete/admin-bypass tests fail when scoping is removed; no unscoped raw query path; existing production/local auth remains intact                                                                                                                                                                                    | Planned |
| P1-3 | Local single-workspace compatibility     | local mode still runs one default workspace with `admin/admin`, no registration/invites/change-password; all local smoke/CI checks stay green; existing local multi-user data migration behavior documented                                                                                                                                                                                                                          | Planned |
| P1-4 | Configurable quotas foundation           | Platform/workspace quota config (defaults: ≤100 accounts, ≤20 active workspaces, 4 concurrent jobs, 200GB platform media; workspace ≤10 members/rooms; 3 extra workspaces per user) represented as validated config/settings, not hardcoded; quota read/check tests                                                                                                                                                                  | Planned |

### Phase 2 — Public beta auth, invites, and platform admin API/CLI (Planned)

| ID   | Deliverable                                                       | Acceptance                                                                                                                                                                                                                                                                                                               | Status  |
| ---- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| P2-1 | Explicit public multi-tenant mode guard                           | Public mode is explicit and fail-safe; local `admin/admin`/local shortcuts cannot be enabled by public/production config; production/local regression tests and startup validation cover invalid combinations; mode-specific behavior documented                                                                         | Planned |
| P2-2 | Platform invites + default personal workspace + workspace invites | `platform_admin` creates one-time expiring platform invite; redemption creates username/password/display name (no email beta) and personal workspace owned by user; workspace owner/admin invites only existing users to join as member; single-use/TTL/concurrency tests                                                | Planned |
| P2-3 | Password reset token + platform bootstrap                         | Password reset one-time hashed token/link with short TTL/single-use lets unauthenticated user set new password; production `tools` bootstrap creates initial `platform_admin` from strong env without auto workspace; platform_admin cannot be created via public signup; tests cover replay/expiry/privilege boundaries | Planned |
| P2-4 | Platform management API/CLI (UI deferred)                         | API/CLI for platform invites, reset tokens, user/workspace list, disable/suspend, explicit hard delete/ban, suspend login/write while retaining data; `/manage` platform_admin-only guards; initial UI deferred per requirements; authorization and lifecycle tests                                                      | Planned |

### Phase 3 — Workspace/product permissions and UI (Planned)

| ID   | Deliverable                                                          | Acceptance                                                                                                                                                                                                                                                                                | Status  |
| ---- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| P3-1 | Workspace management UI/API                                          | Profile/workspace switcher, create extra workspace within limit, personal workspace auto-created; owner/admin manage members/invites/settings/rooms; owner transfer/delete non-personal workspace with last-personal-workspace protection; platform_admin disable/suspend/delete behavior | Planned |
| P3-2 | Global catalog access + workspace shared library + per-user progress | All workspace members can browse/play all platform-curated anime; LibraryEntry workspace-shared; WatchProgress per workspace+user+episode; member/admin permissions and cross-workspace isolation UI/API tests                                                                            | Planned |
| P3-3 | Workspace-scoped rooms                                               | Rooms belong workspace; any member creates room/host controls playback; workspace owner/admin view/close/delete all workspace rooms/manage co-hosts; only workspace members join via code/link; platform_admin global moderation; cross-workspace denial tests                            | Planned |
| P3-4 | Admin-only ingestion boundary                                        | `/manage`, RSS/magnet ingestion, global tasks remain platform_admin-only; workspace roles/members cannot access `/manage` or add RSS/magnet; no public upload/external-link/request UI exists; tests cover 403/hidden UI                                                                  | Planned |

### Phase 4 — Object storage and authenticated media delivery (Planned)

| ID   | Deliverable                                              | Acceptance                                                                                                                                                                                                                                                                                                                  | Status  |
| ---- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| P4-1 | Storage abstraction + local filesystem/S3-MinIO adapters | Unified storage interface; local adapter on filesystem; public S3-compatible adapter configurable for private MinIO/S3 bucket; worker writes final HLS/subtitles/assets then cleans temp files; adapter contract tests/parity                                                                                               | Planned |
| P4-2 | Public media API endpoint                                | Same-origin `/api/media/*` validates HttpOnly session + workspace authorization, supports HTTP Range, serves HLS playlists/segments with relative paths/cookies; local mode works through same endpoint/filesystem adapter; forbidden/anonymous/cross-tenant tests; Caddy no direct `file_server /media/*` for public paths | Planned |
| P4-3 | MinIO production service integration                     | Public production Compose runs internal MinIO with persistent volume, no public bucket/console exposure; explicit env/config; smoke verifies upload/transcode/playback path and Range; path traversal/authorization tests                                                                                                   | Planned |

### Phase 5 — Staging, release, backups, monitoring, compliance (Planned; gate before public invite beta)

| ID   | Deliverable                       | Acceptance                                                                                                                                                                                                                                                                 | Status  |
| ---- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| P5-1 | Versioned GHCR release workflow   | Tag/release builds `server`/`tools`/`web` from same commit/tag, pushes public GHCR versioned images (PR CI never pushes), pins concrete `EASYBANGUMI_VERSION` in release Compose artifacts; release smoke runs pulled images                                               | Planned |
| P5-2 | Staging deployment gate           | Production-like staging Compose with real HTTPS domain/TLS, explicit strong credentials, MinIO, same overlay; migration + restore smoke + staging deploy verification pass; production promotion uses same versioned images; TLS/media auth/`forward_auth` status recorded | Planned |
| P5-3 | Backups and restore drill         | Automated PostgreSQL dump + restore to empty DB drill with recorded RPO/RTO; MinIO bucket backup to independent storage verified restorable; documented procedure                                                                                                          | Planned |
| P5-4 | Monitoring/logging/alert baseline | External uptime/HTTPS health probe with alert channel; API/worker logs persisted and redacted; quota/config state observable; failure escalation documented                                                                                                                | Planned |
| P5-5 | Public beta compliance gates      | Invite/approval beta only; owned/authorized/demo content; Terms/Privacy/Report/Takedown placeholders; public `noindex` default; platform_admin lifecycle disable/delete verified                                                                                           | Planned |

### Phase 6 — Hardening, E2E and deferred product features (Planned, parallel after Phase 2/4)

| ID   | Deliverable                              | Acceptance                                                                                                                                                                                             | Status  |
| ---- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| P6-1 | Browser/API E2E suites                   | PR mock/fixture Playwright smoke (login/catalog/library/watch/rooms/review binding) and real-Compose staging/nightly E2E with traces/videos; runtime OpenAPI response contract checks against live API | Planned |
| P6-2 | Security/quality scanning                | At least `npm audit` production deps, Dependabot, CodeQL, SBOM; image scanning (Trivy/Grype) after release images exist; findings handling policy + docs                                               | Planned |
| P6-3 | Tenant isolation hardening               | PostgreSQL RLS hardening after app-level isolation; cross-tenant regression suite; auth/session/rate-limit review; secret/log redaction tests                                                          | Planned |
| P6-4 | Horizontal scale prerequisites           | Shared Redis rate limits/locks, Socket.IO Redis adapter, multi-replica API/worker-compatible job locking/idempotency; only then allow multi-API replicas                                               | Planned |
| P6-5 | Open registration and identity expansion | Email verification, email password reset, optional GitHub/Google OAuth, background/account lifecycle; staged after invite beta with abuse controls                                                     | Planned |
| P6-6 | Runtime/tooling matrix                   | Node minimum engines matrix, type-aware ESLint rules, bundle budget/a11y/visual regression, multi-arch release images (amd64/arm64 decision), backup restore repeat and capacity baseline              | Planned |

## 3. Critical path and release gates

1. **Phase 1** workspace schema/tenant context/isolation tests/local compatibility must merge before any public UI or auth feature; attempt to add tenant_id to all services with cross-tenant tests as the first implementation milestone after this doc freeze.
2. **Phase 2 + Phase 3** deliver public beta account/workspace/room/product permissions with platform-admin API/CLI first and platform_admin-only `/manage`; no public ingestion/request/upload UI.
3. **Phase 4** storage adapter + API media endpoint/MinIO must pass local + staging smoke before public media exposure; current Caddy `/media/*` direct file-server remains local/private only.
4. **Phase 5** GHCR versioned images + staging TLS/migration/restore smoke + backups/uptime alerts + compliance gates are required before inviting public beta users; production promotion uses exact staging-tested version tags.
5. **Phase 6** hardening/E2E/scans continue after beta; multi-replica and RLS are explicit prerequisites before scaling beyond single-API single-region beta.

## 4. Non-negotiable engineering rules

- Do not bypass required checks; docs-only commits retain the repository's documentation exemption but still require CI where configured.
- Do not claim runtime behavior, coverage, security, or multi-tenant isolation without executed evidence in CI/staging/target environment.
- Never commit secrets, `.env`, real credentials, or unreviewed generated artifacts; local weak defaults (`admin/admin`, internal DB password) are loopback/private-only and never production/public.
- Update docs in the same PR when behavior, contracts, deployment, or gaps change; keep [gaps.md](./gaps.md) accurate.
- Keep the repository runnable at every commit and preserve existing product scope boundaries (single-rendition HLS, text subtitles, bitmap subtitles ignored, no backend danmaku, no public tenant uploads/ingestion).
