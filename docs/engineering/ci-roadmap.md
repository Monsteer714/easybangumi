# EasyBangumi CI Roadmap

> Status: **Frozen v1 — 2026-12-17** (CI-focused)
> Scope: CI/CD, required checks, test/quality automation, release/staging gates, and verification evidence. Product features and feature-acceptance details live in [REQUIREMENTS.md](../REQUIREMENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), and [gaps.md](./gaps.md). This document only mentions product work where it is a dependency/blocker for a CI gate.
> Change control: changing CI gates, required-check policy, or phase acceptance requires updating this document in the same issue/PR and recording the reason.

## 1. Current CI baseline (verified)

### 1.1 Workflow and required checks

`.github/workflows/ci.yml` runs on pull requests, pushes to `main`, merge queue, and `workflow_dispatch`, with PR concurrency cancellation and five parallel jobs:

| Job                                         | Contents                                                                                                                                                                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Server / contract, typecheck, test, build` | `openapi:check`, `prisma generate`, typecheck, 910 unit tests, PostgreSQL/Redis integration tests including runtime OpenAPI response contract validation, coverage, Codecov uploads, build                                   |
| `Web / generated types, typecheck, build`   | `api:check`, typecheck, 224 Vitest tests, coverage, Codecov upload, build                                                                                                                                                    |
| `Quality / lint, format`                    | root `npm ci --workspaces=false`, `eslint . --max-warnings=0`, `prettier . --check`, E2E tsconfig typecheck, banner/summary script tests                                                                                     |
| `E2E / mock Playwright smoke`               | root+web install, web build, Chromium install, mock-API C3-1 Playwright suite, failure trace/screenshot artifacts upload                                                                                                     |
| `Docker / build, compose, smoke`            | Buildx builds `server` runtime/tools + `web` `:ci` images with GHA cache (`push: false`), validates local/no-`.env` and production overlay Compose config, runs minimal local smoke, uploads redacted diagnostics on failure |

`main` branch protection is strict, squash-only and admin-enforced, requiring:

- `Server / contract, typecheck, test, build` (GitHub Actions app 15368)
- `Web / generated types, typecheck, build` (GitHub Actions app 15368)
- `Quality / lint, format` (GitHub Actions app 15368)
- `E2E / mock Playwright smoke` (GitHub Actions app 15368)
- `codecov/patch` (Codecov app 254)
- `Docker / build, compose, smoke` (GitHub Actions app 15368)

### 1.2 Verified quality and automation gates

- **Coverage floors**: server unit global statements 70 / branches 65 / functions 70 / lines 75 plus core per-file floors; web global 30/35/30/35 plus page floors; server integration report-only. Details: [coverage-baseline.md](./coverage-baseline.md).
- **Codecov**: OIDC uploads for `server-unit`, `server-integration`, `web`; merged `server` component data; current Codecov Developer plan omits Project Coverage statuses on public repos, so only `codecov/patch` (target 80%, threshold 0%, PR-only) is required and Vitest floors remain the project/component regression gate. Details/limits: [codecov.md](./codecov.md).
- **Docker smoke**: local Compose without `.env`, auto `init` migration, healthy api/web, `/api/auth/config` local flags, `admin/admin` through web edge → HttpOnly cookie → `/api/auth/me`, SPA HTML/assets/MIME/SPA fallback/missing asset 4xx/API health/DB-backed catalog read; production overlay rejects missing `POSTGRES_PASSWORD`/`ADMIN_PASSWORD`/`APP_DOMAIN`; source build override resolves consistently from repo root and `server/`. Observed cold Docker job ~3m59s, warm ~1m8s.
- **Local mode**: `APP_MODE=local|production` guard, fixed local `admin/admin` with normal HttpOnly Session, disabled register/invite/change-password (frontend hidden + 403), `/api/auth/config`, no-`.env` one-command Compose + auto init migration and source build override are implemented and covered by local smoke/CI; production auth behavior unchanged.
- **Docs/contracts**: `openapi:check` and web `api:check` keep generated contract/types current; Docker action versions/caching and smoke config are pinned in workflow/repo scripts.

### 1.3 Completion definition

A CI capability counts as **Done/Verified** only when:

1. A reproducible local/CI command exists and was executed on a clean checkout or named staging environment.
2. The result was observed, not inferred; failure path and diagnostic artifact/local output are defined.
3. Gate or alert policy is explicit (required check, fail-closed, or documented limitation).
4. Commands, configuration, limitations, and unverified boundaries are documented.
5. Required checks stay green on `main`.

Features that have not executed in CI/staging remain Planned/Unverified regardless of code presence.

## 2. Frozen CI roadmap phases

Statuses describe CI capability, not whether the product feature exists. A CI phase is **blocked** until the minimal product behavior/interface named in the dependency column exists; product work itself is not part of this roadmap (see §3 for the brief blocker list).

### Phase C0 — CI baseline (Done)

| ID   | CI capability                                         | Acceptance                                                                                                                                                                                                  | Status |
| ---- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| C0-1 | Root lint/format required gate                        | `eslint --max-warnings=0` + `prettier --check` in required Quality job; main protection requires it                                                                                                         | Done   |
| C0-2 | Workspaces, coverage artifacts, floors, Codecov patch | root lockfile/workspaces; Server/Web upload coverage artifacts; Vitest floors fail when raised; OIDC Codecov uploads work; `codecov/patch` required; Developer-plan Project Coverage limit documented       | Done   |
| C0-3 | Docker build/compose/local smoke gate                 | three `:ci` images build with cache, compose local/prod config checks, local no-`.env`/init/auth/SPA/API smoke, diagnostics artifact, required `Docker / build, compose, smoke` bound to GitHub Actions app | Done   |
| C0-4 | Local-mode regression smoke                           | local smoke verifies `admin/admin` login/session/me and `/api/auth/config` local flags plus existing SPA/API checks; PR #29/#30 and main CI green                                                           | Done   |

### Phase C1 — Workspace/tenant isolation and migration CI gates (Planned)

| ID   | CI capability                 | Acceptance                                                                                                                                                                                                                                                | Status  |
| ---- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C1-1 | Tenant isolation test suite   | CI fails when workspace scoping is removed from representative list/read/write/delete/admin paths; negative tests cover cross-workspace access and platform_admin/workspace role boundaries                                                               | Planned |
| C1-2 | Legacy-data migration tests   | Migration test fixture from current single-tenant shape asserts default shared workspace ownership/membership, preserved progress/rooms, merged library, global catalog/media unchanged; local single-default-workspace compatibility check remains green | Planned |
| C1-3 | Quota/config validation tests | Unit/config tests cover platform/workspace quota defaults and invalid config rejection; no hardcoded-limit bypass paths                                                                                                                                   | Planned |

### Phase C2 — Public auth/invite/reset/admin CI gates (Planned)

| ID   | CI capability                                   | Acceptance                                                                                                                                                                                                             | Status  |
| ---- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C2-1 | Mode-guard regression matrix                    | CI tests invalid/valid `APP_MODE` combinations for local/production/public behavior; local `admin/admin` and local shortcuts cannot activate in production/public config                                               | Planned |
| C2-2 | Platform/workspace invite and reset-token tests | Tests cover single-use/expiry/concurrency for platform invites, workspace invites (existing users only), reset token hashing/TTL/replay/unauthorized use; platform_admin bootstrap cannot be created via public signup | Planned |
| C2-3 | Platform-admin authorization checks             | Automated tests assert `/manage` and platform invite/reset/disable/delete API/CLI endpoints are platform_admin-only; workspace roles/members receive 403; existing local/auth tests remain green                       | Planned |

### Phase C3 — Browser/API E2E and runtime contract gates (Planned)

| ID   | CI capability                     | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Status  |
| ---- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C3-1 | PR mock/fixture Playwright smoke  | Browser suite runs against mocked/fixture API covering login (including local mode), catalog, library, watch page mount, rooms permissions, review binding; stable/short enough for required PR gate; failures upload trace/screenshot                                                                                                                                                                                                                                                                                                                    | Planned |
| C3-2 | Real-Compose E2E                  | Staging/nightly job runs real Compose stack with workspace/public roles and private media path, covering login/playback/room control/workspace permissions; retains trace/video artifacts and is alertable                                                                                                                                                                                                                                                                                                                                                | Planned |
| C3-3 | Runtime OpenAPI response contract | Live API/CI job validates key responses against OpenAPI schema, beyond generated-file drift checks; contract errors fail job                                                                                                                                                                                                                                                                                                                                                                                                                              | Planned |
| C3-4 | Mocked ingestion-to-playback E2E  | Separate non-blocking PR job + nightly/manual runs a local-mode Compose stack (real API/Worker/PostgreSQL/Redis/ffmpeg HLS + Playwright Chromium) with mock RSS/qBittorrent and committed tiny MP4 fixture; `/manage` RSS sync auto-match → task READY → `/watch` playback advances with HLS playlist/segments succeeding (200/206 Range); no real external network/production code weakening; retry=1 with retry-passed summary and always-upload Playwright/diagnostic artifacts; promote to required after 5 consecutive green runs and stable runtime | Planned |

C3-1 fixtures, local run, and boundaries: [e2e-mock-smoke.md](./e2e-mock-smoke.md). C3-3 runtime response contract harness and limits: [openapi-runtime-contract.md](./openapi-runtime-contract.md). C3-4 local prerequisites, browser channel, mock boundaries, and limitations: [e2e-ingestion-playback.md](./e2e-ingestion-playback.md).

### Phase C4 — Storage and media delivery CI gates (Planned)

| ID   | CI capability                              | Acceptance                                                                                                                                                                                                          | Status  |
| ---- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C4-1 | Storage adapter contract tests             | Same test contract runs against filesystem adapter and S3/MinIO adapter (upload/read/range/delete/prefix isolation/temp cleanup); CI uses internal MinIO service container                                          | Planned |
| C4-2 | Public media endpoint security/Range smoke | CI/service smoke verifies `/api/media/*` rejects anonymous/cross-workspace/forbidden access, supports HTTP Range, serves HLS relative playlist/segment paths with session cookies; local adapter path checks parity | Planned |
| C4-3 | Public Caddy exposure regression check     | Smoke/config test asserts public mode does not serve `/media/*` through direct Caddy `file_server`; MinIO bucket/console not publicly exposed; media smoke runs in staging gate                                     | Planned |

### Phase C5 — Release, staging, backups, and ops automation (Planned)

| ID   | CI capability                             | Acceptance                                                                                                                                                                                                                   | Status  |
| ---- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C5-1 | Versioned GHCR release workflow           | Release/tag pipeline builds `server`/`tools`/`web` from same commit/tag, pushes public GHCR versioned images (never on PR CI), pins concrete version tags in release Compose artifacts, and runs pulled-image release smoke  | Planned |
| C5-2 | Staging deployment gate                   | Staging job/deployment uses production overlay with real domain TLS, explicit strong credentials, MinIO, runs migration + restore smoke and deploy verification; production promotion uses exact staging-tested version tags | Planned |
| C5-3 | Backup/restore automation and drill       | Scheduled/CI-triggered PostgreSQL dump + restore-to-empty-DB job records RPO/RTO; MinIO bucket backup to independent storage verified restorable; failure alerts/retention documented                                        | Planned |
| C5-4 | Uptime/log/quota observability automation | External HTTPS/health probe with alert channel; API/worker logs persisted/redacted with retention; quota/config state exposed for operations; smoke/ops runbooks documented                                                  | Planned |

### Phase C6 — Security, tooling, and quality hardening (Planned)

| ID   | CI capability                          | Acceptance                                                                                                                                                                                                       | Status  |
| ---- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| C6-1 | Dependency/static/image security gates | At least production `npm audit`, Dependabot, CodeQL, SBOM; image scan (Trivy/Grype) runs after release images exist; findings/alert policy and suppression process documented                                    | Planned |
| C6-2 | Tenant/auth hardening tests            | Add RLS regression suite after DB-level RLS implementation; auth/session/reset abuse tests; secret/log redaction checks; multi-replica Redis rate-limit/lock prerequisites tested before scale-out               | Planned |
| C6-3 | Runtime/tooling matrix                 | Node engines matrix in CI; type-aware ESLint rules; bundle budget/a11y/visual regression gates with explicit thresholds; multi-arch build matrix when release decision is made; repeated restore/capacity checks | Planned |

## 3. Product blockers (brief context only)

These are tracked as product gaps in [REQUIREMENTS.md](../REQUIREMENTS.md), [ARCHITECTURE.md](../ARCHITECTURE.md), and [gaps.md](./gaps.md); none is a substitute for the CI phases above:

- Workspace schema/tenant context and legacy migration must exist before C1 isolation/migration gates can run.
- Public auth/invite/reset/platform_admin API/CLI and explicit public mode guard must exist before C2 gates can run.
- Workspace product UI/room/library permissions, public auth, and private media paths must exist before the C3-2 real-Compose E2E gate can run; C3-1/C3-3/C3-4 do not depend on public-beta product work.
- Storage abstraction, API media endpoint, and MinIO production service wiring must exist before C4 media gates can run.
- GHCR release target, staging host/TLS configuration, and backup/ops targets must exist before C5 automation can run; C6 scan/tooling prerequisites follow their respective features.

CI only adds required/blocking gates once the corresponding dependency is implemented and observed; product milestone details are intentionally not duplicated here.

## 4. Critical path and non-negotiable CI rules

1. Each CI phase lands as reviewable PRs with a reproducible command, failure diagnostics/artifact, explicit gate policy, and docs update; keep required checks green.
2. Do not bypass required checks; docs-only changes retain the repository's documentation exemption but still run configured CI where applicable.
3. Do not claim runtime behavior, coverage, security, isolation, or staging correctness without executed CI/staging evidence; use Planned/Unverified otherwise.
4. Never commit secrets, `.env`, or real credentials; local weak defaults are loopback/private-only and must not leak into production/public checks.
5. Maintain existing product scope boundaries while automating tests (single-rendition HLS, text subtitles, bitmap subtitles ignored, no backend danmaku, no public tenant uploads/ingestion).
6. Keep failure diagnostics redacted and artifacts bounded; preserve existing Docker smoke cleanup/temp isolation behavior when extending it.
