# EasyBangumi Architecture

> Status: **Frozen v1 — 2026-12-17 (amended 2026-12-18)**
> Scope: current implemented architecture baseline plus the frozen target architecture for the public multi-tenant site.
> Change control: architectural changes to frozen boundaries require a new issue/PR updating this document and recording alternatives/tradeoffs.
> Amendment 2026-12-18: adds §3.7 Bangumi account linking and one-way progress sync (`connect-into-bangumi`); design contract only, not implemented or live-verified.
> Related frozen docs: [REQUIREMENTS.md](./REQUIREMENTS.md), [engineering/ci-roadmap.md](./engineering/ci-roadmap.md), [engineering/gaps.md](./engineering/gaps.md).
> Current operational contracts: [engineering/docker.md](./engineering/docker.md), [engineering/local-mode.md](./engineering/local-mode.md), [engineering/codecov.md](./engineering/codecov.md), [engineering/coverage-baseline.md](./engineering/coverage-baseline.md).

## 1. System overview

EasyBangumi is a single-repository TypeScript application composed of:

- `server/`: NestJS 12 + Fastify API, BullMQ worker, Prisma/PostgreSQL persistence, Redis queues/adapter, Socket.IO rooms, qBittorrent WebAPI integration, ffmpeg HLS transcoding.
- `web/`: React 19 + Vite 8 SPA, React Router 7, hls.js, custom CSS; same-origin `/api`, `/socket.io`, `/media` endpoints.
- Container/deployment assets: `server/Dockerfile` (`runtime` + `tools` targets), `web/Dockerfile` (Caddy edge), local distribution Compose, production overlay, source build override, GitHub Actions CI.

Two product shapes share the codebase:

1. **Local personal site** (`APP_MODE=local`, implemented): one default workspace, fixed `admin/admin`, loopback HTTP, one-command startup from images or source checkout, local filesystem media, no registration/invites/change-password.
2. **Public multi-tenant site** (target, not implemented): invite/approval beta, multiple workspaces per platform, global platform-curated catalog/media, workspace-scoped collaboration/rooms/library, private S3/MinIO media delivered through an authenticated API endpoint.

## 2. Current implemented baseline (verified)

### 2.1 Core domain behavior

- **Catalog & media**: global `Anime` / `Episode` / `MediaSource`; single-rendition HLS output with audio normalized to 48kHz stereo AAC and uniform audio PTS (native HLS players drift on irregular 44.1kHz/48kHz PTS); text subtitles converted to WebVTT; ASS/SSA effects simplified to plain text; bitmap subtitles (PGS/VobSub) ignored. No backend danmaku.
- **Library & progress**: current schema is single-tenant. `LibraryEntry` and `WatchProgress` are per-user; `WatchProgress` writes are idempotent by `clientUpdatedAt`; completion is position ratio >= 0.95 or `ended`. Current progress writes also auto-create a `WATCHING` `LibraryEntry` when absent; the target Bangumi-sync contract (§3.7, not implemented) removes watch auto-follow and gates Bangumi sync on an explicit server-side `LibraryEntry`.
- **Rooms**: current Room is hosted by a user (`hostId`) with room code, HOST/CO_HOST/GUEST roles, chat and authoritative playback time; host/co-host episode switching uses Socket.IO `room:episode { episodeId, version }` with the same optimistic version guard, resets `currentTime` to 0 and sets `playing` to true (auto-playing for all members), validates the target belongs to the same anime, and broadcasts `room:episode { room, state, serverNow }`; Socket.IO is single-process in-memory (no Redis adapter).
- **Ingestion**: Bangumi metadata, Mikan RSS/Atom feeds, magnet validation/dedup, qBittorrent WebAPI, async BullMQ jobs, release parser/heuristics, manual confirm/review binding, worker ffmpeg HLS. Ingestion endpoints under `/api/admin/*` are admin protected.
- **Auth (default `APP_MODE=production`)**: invite-only registration (invite code one-time, default 7 days expiry), Argon2id password hashing, HttpOnly + Secure (required in production) + SameSite=Lax session cookie, DB-backed session tokens (hashed) with revocation, login/registration rate limiting (currently process-local memory), global `Role` enum `ADMIN`/`MEMBER`; admin creates invites and can access `/manage`.
- **Bangumi HTTP client foundation (Phase 0, implemented)**: `BangumiClient` lives in `server/src/bangumi/` and keeps existing anonymous catalog cache/retry/pacing defaults. Per-request options support optional `accessToken` (never stored on the instance; any token forces cache bypass), retries/cache overrides, PATCH/PUT, JSON/form bodies, 202/204 empty responses, and origin-isolated endpoints. API and Worker processes share a Redis token bucket (`ratelimit:bangumi:global`, Lua + Redis `TIME`, default 1 req/1.1s capacity 1) and shared 429 `Retry-After` cooldown (`ratelimit:bangumi:cooldown`, capped at 30s), with conservative per-process local pacing fallback when Redis is unavailable. All attempts including retries go through the limiter; actual Bangumi IP rate limits and live OAuth/write behavior remain unverified.
- **Local mode (`APP_MODE=local`, implemented)**: `APP_MODE=local` requires `NODE_ENV != production` and `COOKIE_SECURE=false`; fixed `admin/admin` login creates/ensures a real Argon2-hashed ADMIN user and issues normal sessions; `/api/auth/register`, `/api/auth/invites`, `/api/auth/change-password` return 403; public `GET /api/auth/config` returns `{mode, registrationEnabled, inviteCreationEnabled, passwordChangeEnabled}`; web hides register entry and accepts local `admin/admin`; existing non-admin users are preserved and can log in; production auth behavior is unchanged. Details: [engineering/local-mode.md](./engineering/local-mode.md).

### 2.2 Container and Compose contract

- **Three images from one build**:
  - `easybangumi-server` (`server/Dockerfile` target `runtime`): API + Worker, production dependencies only, generated Prisma Client, non-root `node`, tini, ffmpeg/openssl, `/api/health` HEALTHCHECK.
  - `easybangumi-tools` (`server/Dockerfile` target `tools`): Prisma CLI/tsx, schema/migrations, `prisma/bootstrap-admin.ts`; no demo catalog/covers.
  - `easybangumi-web` (`web/Dockerfile`): multi-stage Node build of `web/dist` into `caddy:2-alpine`; baked `web/Caddyfile`; non-root UID 1001; exposes 80/443.
- **Local distribution `server/docker-compose.yml`**: image-only (no `build:`, no host app/Caddyfile/web-dist/demo mounts); optional `.env`; local defaults `APP_MODE=local`, `NODE_ENV=development`, `COOKIE_SECURE=false`; default one-shot `init` runs only `npx prisma migrate deploy`; api/worker wait for init and healthy PostgreSQL/Redis; web waits api healthy; web host binding `127.0.0.1:${WEB_PORT:-8080}:80`, API `127.0.0.1:${API_PORT:-3000}:3000`; PostgreSQL/Redis/qBittorrent internal-only; `tools` profile remains explicit migration + admin bootstrap.
- **Source build override `server/docker-compose.build.yml`**: adds only `build:` mappings from repository root; base distribution remains image-only.
- **Production overlay `server/docker-compose.prod.yml`**: requires explicit `POSTGRES_PASSWORD`, `APP_DOMAIN`, `ADMIN_PASSWORD`; forces `APP_MODE=production`, `NODE_ENV=production`, `COOKIE_SECURE=true`; overrides web ports to 80/443/443 UDP; production `init` exits 0 as a no-op so migrations/bootstrap remain explicit via `tools`.
- **Caddyfile (`web/Caddyfile`)**: current edge proxies `/api/*` and `/socket.io/*` to `api:3000`; `/media/*` served directly from `/srv/media` via `file_server` (trusted-private-network only because it bypasses API media checks); `/assets/*` missing files return 404; other routes SPA fallback to `/index.html`; `APP_DOMAIN` defaults `:80`, production uses domain TLS. `forward_auth` media authentication and real TLS remain unverified.
- **Current verification**: local loopback full smoke (no `.env` config, auto init migration, api/web healthy, `/api/auth/config` local flags, `admin/admin` through web edge → HttpOnly cookie → `/api/auth/me`, SPA/assets/MIME/fallback/missing asset 404, `/api/health`, `/api/anime` DB read) and production override config validation passed; GHCR publishing/version pinning and multi-arch are not implemented.

### 2.3 CI and quality baseline

- `.github/workflows/ci.yml` has four parallel jobs: Server (`openapi:check`, Prisma generate/migrate/diff, typecheck, 629 unit tests, 19 integration tests, unit/integration coverage, build), Web (`api:check`, typecheck, 101 Vitest tests, coverage, build), Quality (`eslint --max-warnings=0`, `prettier --check`), Docker (`Docker / build, compose, smoke`: builds three `:ci` images with BuildKit GHA cache, validates local + production Compose config, runs minimal local smoke, uploads diagnostics).
- Required checks on `main` (strict, squash-only, admins enforced): Server, Web, Quality, `codecov/patch` (Codecov app 254), `Docker / build, compose, smoke` (GitHub Actions 15368).
- Coverage thresholds: server unit global statements 70 / branches 65 / functions 70 / lines 75 plus core per-file floors; web global 30/35/30/35 plus page floors; server integration report-only. Codecov uploads flags `server-unit`, `server-integration`, `web`, merges server component data; current Codecov Developer plan does not emit project/component statuses even for public repos, so only `codecov/patch` is required and Vitest floors remain the project regression gate.
- Detailed operational rules: [engineering/ci-roadmap.md](./engineering/ci-roadmap.md), [engineering/codecov.md](./engineering/codecov.md), [engineering/docker.md](./engineering/docker.md).

## 3. Frozen target architecture: public multi-tenant beta (not implemented)

> This section is normative for future implementation. Nothing in this section is currently implemented or verified unless it also appears in §2.

### 3.1 Mode separation and compatibility

- Keep implemented `APP_MODE=local` and `APP_MODE=production` behavior unchanged. A future public multi-tenant deployment mode (exact mode flag value and migration behavior defined before public mode implementation) must be explicit and fail-safe: local `admin/admin` and local disabled-auth shortcuts can only be enabled by explicit local mode, never by public/production config.
- Same repository, target workspace-aware schema, single long-term codebase; no long-lived fork/branch split. Local mode runs one default workspace; public mode runs multiple workspaces. Local-only behavior remains available and covered by tests during the workspace migration.

### 3.2 Tenancy, roles and scoping

- **Users and roles**: users are platform-level identities (username globally unique, no email in beta). `platform_admin` is a platform-level role separate from workspace roles. Workspace roles: `owner` (exactly one per workspace), `admin`, `member`; no `guest`/`viewer` in MVP. Initial `platform_admin` is created by production `tools` explicit admin bootstrap using strong env credentials, without auto-creating a workspace. Local `admin/admin` is only local workspace owner, never platform admin.
- **Workspaces**: users can belong to multiple workspaces; every user gets a default personal workspace at signup and can create extra workspaces within configurable quotas (default max 3 created workspaces per user). Owner can rename workspace, invite/remove members, promote/demote admins, transfer ownership, delete non-personal workspaces with explicit confirmation and cascade of workspace-scoped data; a user must retain at least one personal workspace. `platform_admin` can disable/suspend users/workspaces (login/write blocked, data retained) and explicitly hard-delete/ban with cascade.
- **Scoping matrix**:

| Data                                                           | Scope                      | Notes                                                                                                                                                                                                                   |
| -------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Anime`, `Episode`, `MediaSource`, global covers/media objects | Platform global            | Curated by `platform_admin`; every workspace member can browse/play all site anime                                                                                                                                      |
| `LibraryEntry`                                                 | Workspace                  | Shared workspace watch list maintained by members                                                                                                                                                                       |
| `WatchProgress`                                                | Workspace + user + episode | Per-member independent playback position                                                                                                                                                                                |
| `Room`, room members/messages                                  | Workspace                  | Any member can create/be host; workspace owner/admin manage all workspace rooms/co-hosts; only workspace members join; platform_admin can globally moderate                                                             |
| `Invite` (platform)                                            | Platform                   | Created by `platform_admin`; once redeemed creates account + personal workspace                                                                                                                                         |
| Workspace invite                                               | Workspace                  | Created by owner/admin; only existing registered users may redeem; joins as member                                                                                                                                      |
| DownloadTask, RssFeed, qBittorrent operations                  | Platform                   | Only `platform_admin` via `/manage`; credentials only backend/platform admin; tenants cannot submit magnets/RSS/uploads                                                                                                 |
| Quotas/config                                                  | Platform + workspace       | Platform: ≤100 accounts, ≤20 active workspaces, 4 global concurrent download/transcode jobs, 200GB platform media (configurable); workspace: ≤10 members, ≤10 rooms (configurable); extra workspaces default max 3/user |

- **No public request/upload/ingestion UI**: public tenants cannot upload media, submit external links, submit magnet/RSS requests, or submit metadata request items. Content and media ingestion is only performed by `platform_admin` via `/manage` (RSS subscriptions, magnet ingestion, Bangumi metadata). `/manage` is platform_admin-only; workspace settings/member/invite/room management lives in workspace-scoped UI/API.
- **Platform admin delivery scope**: beta management operations (platform invites, password reset tokens, user/workspace disable/delete) are delivered first as API/CLI; `/manage` platform management UI is deferred. Workspace owners/admins manage `/workspace/settings`; members never access `/manage`.

### 3.3 Authentication and account flows

- Existing Argon2id, HttpOnly Secure SameSite=Lax session cookie, session hashing/revocation, production cookie guard and local-mode guard remain the security foundation.
- **Public beta** is invite/approval only:
  - `platform_admin` issues one-time expiring platform invite codes; redemption creates username/password/display-name account and default personal workspace (owner). No email field required in beta.
  - Workspace invites are separate one-time expiring codes redeemable only by already-registered users; redeeming joins that workspace as member; owner can later promote to admin.
  - Password reset in beta: `platform_admin` generates one-time reset token/link (stored hashed, short TTL ~1h, single-use); user opens link unauthenticated and sets a new password. No email delivery in beta. This mechanism can be reused for future email reset.
  - Future open registration adds email verification, password reset, optional GitHub/Google OAuth; not part of beta.
- **Isolation enforcement**: shared PostgreSQL schema with `workspace_id` on workspace-scoped tables and application-level tenant scoping on every read/write, backed by automated cross-tenant isolation tests (list/read/write/delete/admin bypass). PostgreSQL RLS is a planned later hardening layer, not a beta substitute for application scoping; no raw/unscoped query path.

### 3.4 Media pipeline, storage and delivery

- **Catalog/media curation**: platform_admin-only existing ingestion pipeline (RSS/magnet/Bangumi metadata) populates global catalog/media. Single platform qBittorrent instance is used by backend/platform admin only and is never exposed to tenants; no per-tenant qB credentials/tasks in MVP.
- **Storage abstraction**: business logic uses a storage interface with two adapters:
  - local mode: filesystem adapter on local media volume;
  - public mode: S3-compatible adapter targeting private bucket on MinIO (first public deployment runs MinIO internally on the single VPS production Compose; endpoint/bucket/region/keys configurable, later switchable to managed S3/R2).
- **Transcode flow**: worker downloads/transcodes on temporary local disk, uploads final HLS segments/playlists/text subtitles/final assets to private object storage under platform catalog keys, then removes temporary files; existing single-rendition HLS/text-subtitle scope is unchanged.
- **Delivery endpoint**: public media served through same-origin `/api/media/*` API endpoint that validates the HttpOnly session cookie and authenticated user's access, supports HTTP Range for video/HLS, and serves HLS relative URLs (sessions automatically sent). No token query parameter in MVP. Local mode uses the same API endpoint backed by filesystem adapter. Caddy must not directly `file_server /media/*` for public media; the current direct `/media/*` Caddy behavior is local/trusted-private-only and must be replaced/disabled before public exposure.
- **Quota enforcement**: platform media total cap and global concurrency are configurable/enforced; workspace quotas constrain member/room counts; no per-workspace media storage quota since media catalog is global.

### 3.5 Migration from current single-tenant data

- Introduce workspace schema with migration that maps existing self-hosted data to one default shared workspace: current `ADMIN` user becomes owner, other existing users become members; existing per-user `LibraryEntry` rows merge into that workspace shared library; existing `WatchProgress` keeps per-user rows under workspace; existing `Room` rows assign to that workspace; global `Anime`/`Episode`/`MediaSource` remain global.
- New public registrations create separate personal workspaces. Migration requires backup and explicit irreversible-migration documentation; tests must verify data preservation, workspace ownership/roles, local single-default-workspace compatibility, and cross-tenant denial.

### 3.6 Deployment topology, release, staging and operations

- **Public beta topology**: single region, single VPS Docker Compose with PostgreSQL 16, Redis 7, MinIO (internal network only), one API instance, one Worker, one web/Caddy edge; PostgreSQL/Redis/MinIO/qBittorrent not published publicly; web/Caddy is the only public TLS entrypoint. Architecture boundaries (workspace-scoped queries, storage adapter, stateless-ready) are respected, but beta explicitly accepts single API instance assumptions: in-memory rate limiters/locks, in-process Socket.IO adapter, single worker. Moving to multiple replicas requires shared Redis rate limiting/locks, Socket.IO Redis adapter and shared job/idempotency design first.
- **Release pipeline (future)**: tag/release workflow builds and pushes three versioned images (`server`, `tools`, `web`) from the same commit/tag to public GHCR, pins concrete version tags in release Compose artifacts, and never pushes images from PR CI. PR/main CI continues building local `:ci` images for smoke without push.
- **Staging gate**: production-like staging Compose (real HTTPS domain/TLS, explicit strong credentials, MinIO, same production overlay) must pass migration + restore smoke and staging deployment checks with the exact versioned images before promoting to production and inviting public beta users. Production TLS/`forward_auth` media auth remain unverified until observed in staging/target environment.
- **Backups/monitoring minimum before public beta**: automated PostgreSQL dump with restore drill (record RPO/RTO), MinIO bucket backup to independent storage, external uptime/HTTPS health probe with alerting, persisted/redacted API/worker logs, observable quota/config status. No full Prometheus/Grafana/tracing requirement in beta.
- **Content/compliance**: invite/approval beta only; owned/authorized/demo content only; Terms/Privacy/Report/Takedown contact placeholders; `noindex` by default; platform_admin-only ingestion retains operational control/disable/delete.

### 3.7 Bangumi account linking and one-way progress sync (target, not implemented)

> Added 2026-12-18 for `connect-into-bangumi`. Optional capability independent of the public multi-tenant phase; not implemented or live-verified yet.

- **Scope**:
  - Link-only for authenticated users: existing invite/password auth, session cookies and local `admin/admin` login are unchanged; no Bangumi login or registration. All authenticated users (local `admin` and production invite users) may link their own Bangumi account; anonymous users cannot.
  - One-way export from EasyBangumi to Bangumi for collection status and completed episodes. No Bangumi import or bidirectional sync, no remote collection deletion or rollback, no partial-position sync, no prefix `1..N` episode backfill, no automatic `DONE`.
  - Explicit-follow gate: remove watch auto-follow. Without a server-side `LibraryEntry`, progress writes only persist `WatchProgress` and create no `LibraryEntry`/outbox event. With an existing `LibraryEntry`, accepted viewing progress promotes `WISH -> WATCHING`; status mapping is `WATCHING -> collection type 3`, `WISH -> 1`, `DONE -> 2`.
  - Episode completion sync triggers only when the server accepts `completed=true` (explicit or ratio >= 0.95). Mark only the completed episode as watched (type 2), deduplicate repeated completion, never unmark/downgrade. When a user follows later, backfill already-completed episodes for that anime in the same transaction as the new `LibraryEntry`; do not backfill partial positions.
  - `DELETE /api/library/:animeId` deletes the local entry and cancels pending outbox events for that anime; already-written Bangumi data is not rolled back.
- **OAuth, routes and configuration**:
  - Session-protected routes under `/api/auth/bangumi/*`: `POST /start` returns `{ authorizeUrl }`; `GET /callback` handles the top-level browser redirect and atomically consumes state for the same session user; `GET /status` returns `{ enabled, linked, bangumiUsername, lastSyncAt, lastError, pendingCount, failedCount, needsReauth }`; `POST /unbind` clears local binding. No new page route; the web account menu owns bind/unlink/status/retry/re-authorize UI and hides the entry when OAuth is disabled.
  - Environment/config (never committed): `BANGUMI_OAUTH_CLIENT_ID`, `BANGUMI_OAUTH_CLIENT_SECRET`, `BANGUMI_OAUTH_REDIRECT_URI`, `BANGUMI_OAUTH_AUTHORIZE_URL` (default `https://bgm.tv/oauth/authorize`), `BANGUMI_OAUTH_TOKEN_URL` (default `https://bgm.tv/oauth/access_token`), `BANGUMI_API_BASE_URL` (default `https://api.bgm.tv`), `BANGUMI_TOKEN_ENCRYPTION_KEY` (32-byte base64). All OAuth settings absent disables the feature/hides UI without blocking startup; partial config or invalid key fails startup fast. Bangumi app scope must include `write:collection`. `bgm.tv` vs `next.bgm.tv` endpoint and token-lifetime/refresh differences remain configurable and unverified until credentials exist.
  - OAuth state is server-side, stored hashed (`BangumiOAuthState: stateHash, userId, returnTo, expiresAt, consumedAt`), single-use and bound to a same-origin relative `returnTo`. Callback redirects 302 to `returnTo` with a result query parameter; tokens never appear in URLs, browser storage or logs.
  - Tokens are AES-256-GCM encrypted with `BANGUMI_TOKEN_ENCRYPTION_KEY` and stored with a `v1:` prefix; refresh is serialized per account and rotated tokens are persisted atomically. Single-key rotation limitation: old ciphertext becomes undecryptable and marks the account `NEEDS_REAUTH`; v1 has no keyring or plaintext fallback.
  - Same Bangumi user re-authorization updates tokens and retains pending outbox events; linking a different Bangumi user while bound returns 409 and requires unbind first. Unbind clears local binding, encrypted tokens and pending outbox; remote Bangumi data remains untouched.
- **Data model**:
  - `BangumiAccount`: unique `userId` and unique numeric `bangumiUserId`, username/nickname snapshot, encrypted access/refresh tokens and expiry, status `ACTIVE|NEEDS_REAUTH`, `lastSyncAt`, `lastError`, timestamps.
  - `BangumiOAuthState` as above.
  - `Episode.bangumiEpisodeId Int?` added by migration and populated by catalog sync/backfill; catalog sync must persist Bangumi episode ids rather than discarding them.
  - `BangumiSyncOutbox`: auto-increment `seq`, `accountId`, `kind` (`COLLECTION_STATUS|EPISODE_WATCHED`), `animeId`, optional `episodeId`/`status`, state `PENDING|PROCESSING|DONE|FAILED|CANCELLED`, `attempts`, `nextAttemptAt`, `lastError`, timestamps; unique dedupe for `(accountId, episodeId, EPISODE_WATCHED)`.
- **Transactional outbox and async pipeline**:
  - Follow transactional outbox + polling publisher: business writes and outbox inserts commit in the same PostgreSQL transaction; Redis/BullMQ is only wake-up/scheduling, and PostgreSQL outbox is the source of truth.
  - `updateProgress` wraps `WatchProgress` idempotent write, conditional `LibraryEntry` promotion/backfill and outbox insertion in one transaction; only accepted writes and state/completion transitions produce events; no `LibraryEntry` means no outbox. `setStatus` wraps status change + outbox (`COLLECTION_STATUS`, plus completed-episode backfill when a new entry is created); `DELETE` cancels pending events for that anime.
  - After commit, API best-effort enqueues a BullMQ job with deterministic id `bangumi-sync-${outboxId}`; enqueue failure never fails the local API write. A dedicated `bangumi` queue/worker processes events serially per account/ordered by `seq`.
  - Worker claims rows conditionally (`PENDING -> PROCESSING`), reloads the outbox row from PostgreSQL, refreshes access token when needed, applies events in order, and marks `DONE` only after Bangumi succeeds. Startup and a periodic sweeper re-enqueue all due `PENDING` rows and recover stale `PROCESSING` rows, so Redis loss cannot lose work (AOF/`noeviction` still recommended for BullMQ operations).
  - Event application: `COLLECTION_STATUS` uses `POST /v0/users/-/collections/{subjectId}` with only `{ type }` (preserves existing rating/tags/privacy; treat 2xx including 202/204 as success); `EPISODE_WATCHED` ensures the subject is in the collection when needed, then calls `PATCH /v0/users/-/collections/{subjectId}/episodes` with `{ episode_id: [...], type: 2 }` for only the completed episode. Non-book subjects never use `ep_status`; v0 has no collection delete endpoint, so unfollow/unbind cannot undo remote state.
  - Delivery is at-least-once with idempotent claim/dedupe/minimal-field writes. Transient errors (429/5xx/network) use exponential backoff respecting `Retry-After`, max 5 attempts; permanent errors (missing mapping, insufficient scope, invalid refresh token) mark `FAILED` and are visible. `NEEDS_REAUTH` pauses the account; same-account re-authorization automatically resumes pending and retryable failed events. Sync failures never affect local progress/watch responses.
- **Episode mapping and verification**:
  - Migration adds nullable `Episode.bangumiEpisodeId`; an explicit idempotent CLI command (e.g. `npm run bangumi:backfill-episodes`) backfills existing anime with `bangumiId` by matching episode number; migrations/startup never call Bangumi. Missing mapping marks the sync event `FAILED` with a visible reason (never silently skipped).
  - Until Bangumi developer-app credentials exist, OAuth/token exchange/collection writes are covered only by fake clients and automated tests; live OAuth endpoint, token lifetime/refresh rotation, scope, rate limits and writes must be verified separately after credentials are available.
  - Future workspace shared `LibraryEntry` conflicts with personal Bangumi accounts; ownership semantics must be redefined before workspace migration.

## 4. Security boundaries and non-goals

- Local `admin/admin` and internal default DB password (`easybangumi-local-only`) are explicitly loopback/private-network-only and must be prevented in production/public config. Never expose local mode to the public internet.
- Public beta must not expose qBittorrent, Redis, PostgreSQL, MinIO console/bucket directly; admin credentials/keys never reach browser or logs.
- Bangumi OAuth client secret, access/refresh tokens and encryption key stay server-side; tokens are encrypted in PostgreSQL, never returned to the browser, placed in URLs or logged. OAuth config missing disables the feature; partial/invalid config fails fast. See §3.7 limits.
- Current Caddy `/media/*` direct `file_server` bypasses API session checks; it is a known trusted-private-network limitation, not acceptable for public beta until replaced by the authenticated media endpoint.
- Existing production TLS/`forward_auth`, qBittorrent/Bangumi live external behavior, Bangumi OAuth account linking/collection writes, public multi-tenant implementation, release pipeline, restore drills and real browser E2E remain unverified until executed and documented.
- Product non-goals remain: multi-bitrate/ABR, bitmap subtitle OCR/burn-in, backend danmaku, public tenant uploads/magnet-RSS ingestion, billing/payments, multi-region/Kubernetes HA, and RLS in beta. Bangumi integration is limited to authenticated-user account linking and one-way export; no Bangumi login/registration, import/bidirectional sync, partial-position sync, prefix `1..N` backfill, automatic `DONE`, remote unmark/delete or watch auto-follow sync.

## 5. Implementation phases

Product implementation sequence (context; not a CI roadmap): workspace schema/tenant context + legacy migration + local single-workspace compatibility → explicit public mode + auth/invites/reset/platform-admin API/CLI → workspace product UI/rooms/library permissions → storage abstraction/API media endpoint/MinIO → staging/release/backups/monitoring/compliance → hardening/deferred features. Optional Bangumi account linking + one-way progress export (§3.7, independent of public phases) is sequenced as docs contract → schema/migrations (`BangumiAccount`, `BangumiOAuthState`, `BangumiSyncOutbox`, `Episode.bangumiEpisodeId`) and removal of watch auto-follow → OAuth link/status/unbind API + account-menu UI → episode-ID backfill CLI → transactional outbox worker; fake clients/tests first, live OAuth/Bangumi writes verified only after developer-app credentials exist. Product requirements and acceptance live in [REQUIREMENTS.md](./REQUIREMENTS.md) and [gaps.md](./engineering/gaps.md); CI gates and automation phases are frozen in [engineering/ci-roadmap.md](./engineering/ci-roadmap.md).
