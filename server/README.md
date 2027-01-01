# EasyBangumi server

NestJS API and BullMQ worker for EasyBangumi, with PostgreSQL, Redis,
qBittorrent, and a Caddy web edge image. Core API, worker, database, Redis,
Socket.IO, and HLS paths are implemented; live qBittorrent/Bangumi behavior,
GHCR image publishing, production TLS, and target-host deployment still need
verification. Local three-image builds, the previous loopback HTTP Compose smoke,
and the new local-mode Compose config contract are verified; the full local-mode
runtime smoke (one-command migration + `admin/admin`) runs once the local auth
implementation is integrated. See [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md)
for the design, [`../docs/engineering/docker.md`](../docs/engineering/docker.md)
for the container distribution contract, and
[`../docs/engineering/local-mode.md`](../docs/engineering/local-mode.md) for
local mode. The seed catalog is demo data, not a production metadata source.

## Requirements

- Node.js 22.22+ (the container image uses Node.js 22).
- PostgreSQL 16 and Redis 7 for local development.
- Docker + Docker Compose for the container workflow.
- ffmpeg and qBittorrent for media acquisition, transcoding, and cover
  normalization; qBittorrent is optional for catalog/auth development, but
  importing Bangumi subjects needs ffmpeg to normalize covers (a failed resize
  skips the cover instead of blocking the import). The importer stores both the
  standard 565x800 catalog cover and a native-resolution banner derivative; a
  failed banner conversion keeps the standard cover and leaves the banner path
  empty for fallback.

## Local development

From the repository root, install dependencies; then run the remaining commands from `server/`:

```sh
npm ci
cd server
cp .env.example .env
# edit ADMIN_PASSWORD, DATABASE_URL, REDIS_URL, MEDIA_ROOT, and other settings
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run dev
```

`npm run setup` runs generate, deploy, and seed in one step once the database is
reachable. For the Docker one-command local distribution (no `.env`, fixed
`admin/admin` local login), see [Docker Compose](#docker-compose) below.

The API listens on `PORT` (3000 by default) with the global `/api` prefix and
serves `MEDIA_ROOT` at `/media`. The worker is a separate process:

```sh
npm run build
npm run start:worker
```

There is no worker watch script in `package.json`; rebuild before restarting it
during development.

Useful checks:

```sh
npm run typecheck
npm test
```

Unit tests use fake Prisma/Redis and do not need either service. Integration
tests use a real PostgreSQL/Redis pair:

```sh
npm run test:integration
```

Provide `TEST_DATABASE_URL` (database name must end with `_test`) and
`TEST_REDIS_URL` (a dedicated non-zero Redis database) through `server/.env.test`
or the environment. Apply migrations to the test database first:

```sh
DATABASE_URL="$TEST_DATABASE_URL" npm run prisma:deploy
```

The CI `server` job starts PostgreSQL 16 and Redis 7 service containers, applies
all migrations to an empty test database, checks for schema drift, and runs the
integration suite. See
[`../docs/engineering/integration-tests.md`](../docs/engineering/integration-tests.md)
for the frozen scope and limitations.

## Release parser

RSS and manual acquisition use the structured parser in
`src/acquisitions/release/`: it produces language-specific titles, media type,
release kind, episode range, and technical metadata, then a policy layer decides
whether a release is importable. `src/acquisitions/identify.service.ts` remains
for filename candidate search in the download pipeline. See
[../docs/parser-engine.md](../docs/parser-engine.md) for the data model, matching
order, policy, and known limits. Releases that are not single episodes go to
`NEEDS_REVIEW` instead of creating a download task.

Absolute episode numbering is mapped per anime with `Anime.episodeOffset`
(for example `-14` for a sequel whose releases continue from season one).
The offset is zero or negative; positive mappings are rejected.
`RssFeed.episodeOffset` overrides it for a single-feed subscription. An
automatic release whose adjusted episode falls outside the season's
`totalEpisodes` goes to `NEEDS_REVIEW` instead of creating a provisional
episode; the review UI can save the mapping for future releases.

## Download pipeline

Acquisition is split into two phases:

- **Add**: the BullMQ acquisition job adds the torrent, tags it with
  `easybangumi:<taskId>`, marks the task `DOWNLOADING`, and returns.
- **Monitor**: the worker scans `SCRAPING`/`DOWNLOADING` tasks every 5 seconds,
  writes progress/speed/ETA, detects completion and stalls, and enqueues the
  existing transcode job.

Active download concurrency belongs to qBittorrent's `max_active_downloads`;
`ACQUISITION_CONCURRENCY` only bounds simultaneous add operations. Stall and
timeout timers live in worker memory, so a restart restarts those windows.

An empty database needs migrations before the first seed. Do not let the API
start against an unmigrated database.

## Environment

`.env.example` contains the shared development defaults. Host development and
the production overlay read these values from `.env` or the environment; local
Compose treats `.env` as optional and supplies local-only defaults:

| Variable                                                                                                               | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_MODE`                                                                                                             | `local` or `production` (default `production`). `local` requires `NODE_ENV!=production` and `COOKIE_SECURE=false`, accepts fixed `admin/admin`, and disables registration/invites/change-password; `production` keeps the existing auth rules. Compose local service environments force `local`; the production overlay forces `production`. Host `npm run dev` defaults to `production` unless you set `APP_MODE=local`. |
| `DATABASE_URL`                                                                                                         | PostgreSQL connection string for local runs. Compose replaces the host with `postgres`.                                                                                                                                                                                                                                                                                                                                   |
| `REDIS_URL`                                                                                                            | Redis connection string. Compose replaces the host with `redis`.                                                                                                                                                                                                                                                                                                                                                          |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_NAME`                                                                       | Seed/bootstrap admin account. Host development and production bootstrap require an explicit `ADMIN_PASSWORD` (8–128 characters); the production Compose `tools` command also requires it via the overlay. Local Docker mode does not need it because local mode ensures fixed `admin/admin`.                                                                                                                              |
| `MEDIA_ROOT`                                                                                                           | Media root; defaults to `./storage` relative to the process working directory. Compose uses `/srv/media`.                                                                                                                                                                                                                                                                                                                 |
| `DOWNLOAD_ROOT`                                                                                                        | Completed download root for the worker. Compose uses the shared `/downloads` volume.                                                                                                                                                                                                                                                                                                                                      |
| `WEB_ORIGIN`                                                                                                           | Allowed browser origins; comma-separated when more than one origin is used (for example a local dev URL and a tunnel URL).                                                                                                                                                                                                                                                                                                |
| `TRUST_PROXY`                                                                                                          | Peers allowed to set `X-Forwarded-For`: `loopback` (default), `false`, or explicit IP/CIDR entries such as `10.0.0.5` or `172.18.0.0/16`. `true` is rejected because it trusts arbitrary forwarding headers.                                                                                                                                                                                                              |
| `COOKIE_SECURE`                                                                                                        | Send the session cookie only over HTTPS. Must be `true` when `NODE_ENV=production`, otherwise the process refuses to start; development/test default to `false`.                                                                                                                                                                                                                                                          |
| `QBITTORRENT_*`                                                                                                        | qBittorrent WebAPI URL and credentials.                                                                                                                                                                                                                                                                                                                                                                                   |
| `ACQUISITION_CONCURRENCY`                                                                                              | Concurrent “add torrent” jobs; default `3`. This does not limit active downloads; qBittorrent's `max_active_downloads` owns download concurrency.                                                                                                                                                                                                                                                                         |
| `DOWNLOAD_NO_SEED_MS`                                                                                                  | How long a below-5% torrent may have no seeds before it is marked `STALLED`; default `1800000` (30 minutes).                                                                                                                                                                                                                                                                                                              |
| `DOWNLOAD_STALL_MS`                                                                                                    | How long a below-5% torrent may make no progress before it is marked `STALLED`; default `3600000` (60 minutes).                                                                                                                                                                                                                                                                                                           |
| `DOWNLOAD_STALL_MIN_PROGRESS`                                                                                          | Progress percentage at or above which a torrent is never auto-failed for stalling; default `5`.                                                                                                                                                                                                                                                                                                                           |
| `DOWNLOAD_MAX_MS`                                                                                                      | Hard download deadline excluding paused time; default `86400000` (24 hours).                                                                                                                                                                                                                                                                                                                                              |
| `TRANSCODE_CONCURRENCY`                                                                                                | Concurrent ffmpeg jobs; default `1`.                                                                                                                                                                                                                                                                                                                                                                                      |
| `BANGUMI_TIMEOUT_MS`                                                                                                   | Bangumi request timeout; default `120000`, max `300000`.                                                                                                                                                                                                                                                                                                                                                                  |
| `BANGUMI_OAUTH_CLIENT_ID`, `BANGUMI_OAUTH_CLIENT_SECRET`, `BANGUMI_OAUTH_REDIRECT_URI`, `BANGUMI_TOKEN_ENCRYPTION_KEY` | Bangumi OAuth account-linking configuration. Leave all seven Bangumi OAuth/API variables unset or blank to keep the feature disabled without blocking startup. Partial configuration or an invalid encryption key fails startup; the key must be strict base64 decoding to 32 bytes (`openssl rand -base64 32`). `BANGUMI_TOKEN_ENCRYPTION_KEY` is a single-key v1 design; rotating it invalidates existing bindings.     |
| `BANGUMI_OAUTH_AUTHORIZE_URL`, `BANGUMI_OAUTH_TOKEN_URL`, `BANGUMI_API_BASE_URL`                                       | Optional Bangumi OAuth/API endpoints; defaults are official `https://bgm.tv/oauth/authorize`, `https://bgm.tv/oauth/access_token`, and `https://api.bgm.tv`. Endpoints require HTTPS (localhost HTTP allowed) without userinfo, query, or fragment; `redirect_uri` must be an absolute URL matching the Bangumi app configuration.                                                                                        |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`                                                                    | Compose database credentials. Local Compose uses internal-only defaults (`easybangumi` / `easybangumi-local-only`) so no `.env` is required; the production overlay requires an explicit strong `POSTGRES_PASSWORD`.                                                                                                                                                                                                      |
| `APP_DOMAIN`                                                                                                           | Caddy site address. Local Compose defaults to `:80` (plain HTTP); the production overlay requires an explicit HTTPS hostname for automatic TLS.                                                                                                                                                                                                                                                                           |
| `API_PORT`                                                                                                             | Loopback host port for the API in local Compose; defaults to `3000`.                                                                                                                                                                                                                                                                                                                                                      |
| `WEB_BIND`, `WEB_PORT`                                                                                                 | Host bind address and port for the web edge in local Compose; default to loopback `127.0.0.1:8080`.                                                                                                                                                                                                                                                                                                                       |
| `EASYBANGUMI_VERSION`                                                                                                  | Image tag for all three Compose images; defaults to `latest` for local/CI development. Release artifacts should pin a concrete version.                                                                                                                                                                                                                                                                                   |
| `PUID`, `PGID`, `TZ`                                                                                                   | qBittorrent file ownership and timezone. Defaults are `1000`, `1000`, and `UTC`.                                                                                                                                                                                                                                                                                                                                          |
| `SEED_DEMO_MEMBER`                                                                                                     | Development-only opt-in for a `guest` member.                                                                                                                                                                                                                                                                                                                                                                             |
| `SEED_DEMO_PASSWORD`                                                                                                   | Optional password for that guest; defaults to `guest123`.                                                                                                                                                                                                                                                                                                                                                                 |

Do not commit `.env`. It is optional for local Compose (local startup needs no
`.env` file) and used for host overrides or the production overlay. Use a
URL-safe database password because it is embedded in `DATABASE_URL`, or
URL-encode reserved characters.

## Local mode

`APP_MODE=local` is an explicit non-production auth mode. It requires `NODE_ENV` to be `development` or `test` and `COOKIE_SECURE=false`; `NODE_ENV=production` with `APP_MODE=local` fails startup. Local mode keeps the normal login page and HttpOnly session cookie flow, accepts the fixed `admin` / `admin` credentials (ensuring a real Argon2-hashed `admin` user), and does not require `ADMIN_PASSWORD`. Existing non-admin users keep their passwords and can still log in.

Local mode disables `/api/auth/register`, `/api/auth/invites`, and `/api/auth/change-password` with 403; the web app fetches public `GET /api/auth/config` and hides the registration entry when `registrationEnabled=false`. Existing non-admin users remain; registration/invite auth and production password rules (minimum 8 characters) are unchanged in production. See [`../docs/engineering/local-mode.md`](../docs/engineering/local-mode.md) for the full capability contract and limitations.

## Auth throttling

Login reserves a failure before Argon2 password verification, so concurrent
attempts cannot race past the counter. The limits are 5 failures per 15 minutes
for an IP+username pair, 20 per IP, and 10 per username. Registration is limited
to 10 attempts per hour per IP. Registration validates the invite before hashing
the password and marks the invite used only when the user and session are
created.

The limiter is a single-process in-memory sliding window. Limits are enforced
per API replica, not across replicas, and counters reset on restart. Before
running more than one API instance, move the counters to a shared store such as
Redis.

`TRUST_PROXY` controls whose `X-Forwarded-For` is trusted. The default
`loopback` is correct when the reverse proxy runs on the same host. In Compose
the web edge proxies from another container, so set `TRUST_PROXY` to the web
container address or a narrow Compose network CIDR in that deployment; without
it, every client appears to come from the web container's address. Never use
`TRUST_PROXY=true` or a `/0` range.

## Seed

```sh
npm run prisma:seed
```

The seed script:

- Loads `server/.env`, then validates and imports
  `../web/src/data/bangumi.seed.json`.
- Upserts anime by `slug` and `bangumiId`. It refuses to merge two different
  existing anime rows and leaves duplicates for manual resolution.
- Upserts episodes by `(animeId, number)`. Existing IDs, library entries,
  watch progress, sessions, rooms, and download tasks are not deleted. Rows
  removed from the JSON are left in place; the seed never deletes catalog or
  user data.
- Copies covers from `../web/public/covers` into `MEDIA_ROOT/covers` only when
  the destination file is absent. The database stores
  `/media/covers/<slug>.jpg`; seeded demo covers do not include a native banner
  derivative, so `bannerCoverPath` stays empty and the homepage falls back to
  the standard cover until `npm run covers:backfill-banner` is run. A missing
  cover is reported but does not abort the catalog import.
- Populates `Anime.tags` with the seed genres in the same `{ name, count }`
  shape as the Bangumi importer. `season` keeps the Bangumi Chinese season
  values (`冬`, `春`, `夏`, `秋`).
- Requires `ADMIN_PASSWORD` unless `NODE_ENV=test`; test mode skips the admin
  account instead of failing. The admin password is refreshed when it changes
  in `.env`. Passwords must be 8–128 characters, matching the login policy, and
  `ADMIN_USERNAME` is normalized to lowercase. Changing a seeded password
  revokes that account's sessions.
- Creates a single `guest` member only when `SEED_DEMO_MEMBER=true` and
  `NODE_ENV` is not `production`. It refuses the flag in production.
  `SEED_DEMO_PASSWORD` uses the same 8–128 character policy and defaults to
  `guest123`.
- Does not create demo library entries or watch progress. The seed is idempotent
  and safe to rerun. Each anime is committed independently, so a failed run can
  leave earlier anime imported; fix the cause and rerun to finish the rest.

The seed needs the repository layout because the catalog and cover source live
under `web/`; it is not a production metadata importer. It mutates a live
database and is not covered by automated tests; run it against a disposable
database when changing it.

For an admin-only bootstrap without the demo catalog or covers (used by the
container `tools` image and usable on hosts):

```sh
npm run prisma:bootstrap-admin
```

It loads `server/.env` quietly, requires `ADMIN_PASSWORD` unless `NODE_ENV=test`,
and idempotently creates or updates the `ADMIN_USERNAME` account with role
`ADMIN` using the shared logic in `prisma/admin.ts`. A changed password revokes
that account's sessions. It does not read seed JSON or copy covers, logs a
concise result, and disconnects Prisma; failures exit non-zero.

## Docker Compose

The repository defines three images from the same source and a three-file Compose contract; details are in [`../docs/engineering/docker.md`](../docs/engineering/docker.md) and [`../docs/engineering/local-mode.md`](../docs/engineering/local-mode.md):

- `ghcr.io/monsteer714/easybangumi-server` (`runtime` target): Node 22 alpine with openssl/tini/ffmpeg, production-only server dependencies, generated Prisma Client, `dist`, non-root `node`, and an `/api/health` healthcheck. It runs the API (`node dist/main.js`) and worker (`node dist/worker.js`).
- `ghcr.io/monsteer714/easybangumi-tools` (`tools` target): full server dependencies with Prisma CLI/tsx, schema, migrations, and admin bootstrap; no demo catalog, covers, or seed data.
- `ghcr.io/monsteer714/easybangumi-web`: Node 22 multi-stage build of `web/dist` baked into a `caddy:2-alpine` runtime with `web/Caddyfile`. It serves the SPA, proxies `/api/*` and `/socket.io/*`, serves `/srv/media` read-only, and returns 404 for missing `/assets/*` instead of `index.html`.

GHCR publishing/tagging is not yet part of this repository, so no remote images are published yet. `server/docker-compose.yml` references those GHCR names with `EASYBANGUMI_VERSION` (default `latest`); release artifacts should pin one concrete version for all three images, while local/CI validation builds temporary tags such as `ci`.

### Local one-command distribution

Build the three images with a temporary tag (or use a pinned published version when available):

```sh
# from the repository root
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .
```

Start the local stack without creating `.env` or configuring `ADMIN_USERNAME`/`ADMIN_PASSWORD`:

```sh
cd server
EASYBANGUMI_VERSION=ci docker compose up -d
```

Open `http://127.0.0.1:8080` and log in with the fixed local credentials `admin` / `admin`. Local Compose sets `APP_MODE=local`, `NODE_ENV=development`, and `COOKIE_SECURE=false`; local mode requires `NODE_ENV!=production` and `COOKIE_SECURE=false`, uses a normal HttpOnly session cookie, and rejects registration, invite creation, and change-password with 403. The API ensures the real local admin user on startup (even if the database previously had another password); existing non-admin users are kept. `GET /api/auth/config` returns `{ mode: "local", registrationEnabled: false, inviteCreationEnabled: false, passwordChangeEnabled: false }`. Public multi-tenant support is not implemented and remains future work.

- `docker-compose.yml` is image-only: no `build:`, no host source/`web/dist`/Caddyfile mounts, and no demo data/covers. Its optional `.env` (`required: false`) and internal-only defaults (`easybangumi-local-only` database password) mean a fresh checkout starts with no `.env` editing. Production never uses those defaults because `docker-compose.prod.yml` requires explicit values.
- The default one-shot `init` service runs only `npx prisma migrate deploy` (no admin bootstrap). `api` and `worker` wait for `init` to complete successfully plus PostgreSQL/Redis health; `web` waits for `api` health. `tools` stays behind `--profile tools` and is not needed locally; it remains the explicit production migrate + admin bootstrap command.
- `web` publishes only `${WEB_BIND:-127.0.0.1}:${WEB_PORT:-8080}:80` (default `http://127.0.0.1:8080`), and the API publishes only `127.0.0.1:${API_PORT:-3000}:3000`. PostgreSQL, Redis, and qBittorrent stay on the internal Docker network with no host ports. Fixed local `admin/admin` and local database defaults are only safe for loopback/trusted private networks; do not expose local mode publicly. qBittorrent's temporary WebUI password is printed in its container logs; set `QBITTORRENT_USERNAME` and `QBITTORRENT_PASSWORD` in optional `.env` to match. During initial setup, use a temporary loopback-only port mapping in an untracked override file, then remove it; never publish the WebUI on a public interface.
- First start leaves the catalog empty; no seed JSON, demo catalog, or covers are copied. Repository development seed remains `npm run prisma:seed` on a host checkout. Host `npm run dev` still defaults to `APP_MODE=production` (normal admin/invite semantics) unless `APP_MODE=local` is set explicitly.

For a source checkout, add the build-only override without changing service topology:

```sh
# from the repository root
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build

# equivalent from server/
cd server
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

`docker-compose.build.yml` uses the repository root as build context: api/worker build `server/Dockerfile` target `runtime`, init/tools build target `tools`, and web builds `web/Dockerfile`. The base distribution file remains image-only.

### Production overlay

Set explicit strong credentials in `server/.env` or the process environment (never commit `.env`): `APP_DOMAIN` (real HTTPS hostname), `POSTGRES_PASSWORD`, and `ADMIN_PASSWORD` (8–128 characters). The overlay requires these with `${VAR:?}`, then run:

```sh
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

The overlay sets `APP_MODE=production`, `NODE_ENV=production`, and `COOKIE_SECURE=true` for api/worker/init/tools (the API refuses production without secure cookies), and overrides web ports to publish 80/443 (`!override`) for Caddy TLS. Its `init` service is a no-op that exits 0, keeping api/worker's `service_completed_successfully` dependency valid without auto-running production migrations; production migrations and admin bootstrap happen only through the explicit `tools` profile command (`npx prisma migrate deploy && npx tsx prisma/bootstrap-admin.ts`). The `tools` image has no host volumes and does not seed demo catalog/covers. TLS issuance, `forward_auth` media auth, and target-host deployment remain unverified in this repository. The repository does not provide a development Compose file; use host `npm run dev` for development.

Compose volumes are `pg_data`, `redis_data`, `media`, `downloads`, `qbittorrent_config`, `caddy_data`, and `caddy_config`. Back up the database and media separately; media is intentionally not part of any image.

### Cover output and banner backfill

Catalog cards and lists keep using the normalized 565x800 cover at
`/media/covers/<name>.jpg`. Bangumi imports and syncs additionally write a
native-resolution JPEG at `/media/covers/<name>-banner.jpg` and expose it as
the nullable `bannerCoverPath` on catalog summaries; the homepage banner uses
it with a runtime fallback to `coverPath` when it is absent or fails to load.

Existing rows created before this variant need a one-time backfill after
applying migrations:

```sh
# Inspect rows first; no network or file writes.
npm run covers:backfill-banner -- --dry-run

# Download originals for rows with bangumiId and no bannerCoverPath.
npm run covers:backfill-banner

# Optional: --limit N or --force to refresh existing banner covers.
```

The script fetches each subject's original cover from Bangumi, preserves its
native dimensions, writes the banner file into `MEDIA_ROOT/covers`, and updates
`Anime.bannerCoverPath`. Failures are reported per row and can be retried; the
script is resumable. Run it from a source checkout with ffmpeg and access to
`DATABASE_URL` and `MEDIA_ROOT`; neither the runtime nor tools image includes
`scripts/`.

Verify a running API from the repository root with
`npm run check:banner-api` (pass `--url=http://host:port` or set `API_URL` for a
non-default target). The check fails when the live catalog response omits
`bannerCoverPath` (stale API build) or when a non-empty catalog has no banner
derivatives at all; the homepage falls back to the 565x800 standard cover in
both cases.

### Bangumi episode mapping backfill

New catalog syncs/imports persist Bangumi episode IDs into
`Episode.bangumiEpisodeId`. Existing catalog rows created before Phase 4 keep
`null` until an operator runs the explicit, idempotent backfill from a source
checkout (migrations, seed, and application startup never call Bangumi):

```sh
# Inspect would-be changes; performs Bangumi episode fetches, writes nothing.
npm run bangumi:backfill-episodes -- --dry-run

# Backfill all Anime with bangumiId and at least one local Episode.
npm run bangumi:backfill-episodes

# Optional: cap processed Anime rows (slug order).
npm run bangumi:backfill-episodes -- --limit 20
```

The script matches local episodes by `(animeId, Episode.number)` using the same
main-story mapping rules as catalog sync (`type` 0/omitted, `ep` then `sort`,
duplicate numbers first wins), and only writes `Episode.bangumiEpisodeId`. It
does not create episodes, change catalog fields, apply `episodeOffset`, or
modify progress/outbox rows. A null ID becomes the matched ID (`updated`), an
existing differing non-null ID is replaced by the authoritative Bangumi ID
(`replaced`), and an equal ID is `alreadyMapped`; unmatched/invalid IDs stay
null and are counted (`unmatched`) without failing the command. Anime without
`bangumiId` or local episodes are skipped and counted.

Output reports `processed`, `updated`, `replaced`, `alreadyMapped`,
`unmatched`, `failedAnime`, `skippedNoBangumiId`, and
`skippedNoLocalEpisodes`. Each Anime's updates run in one PostgreSQL
transaction, so a Bangumi/DB error (including a unique-constraint collision on
a shared episode ID) rolls back only that Anime, is reported with its slug and
failure, and remaining Anime continue. The command exits `1` only when
`failedAnime > 0`. It reuses the configured Bangumi API base URL (defaults to
the official anonymous catalog endpoint; no OAuth token is needed), the shared
Redis rate limiter with local fallback, and closes Prisma/Redis connections at
exit; no token or secret is printed. The runtime/tools images do not include
`scripts/`, so run it from a source checkout with access to `DATABASE_URL`,
`REDIS_URL`, and the configured Bangumi endpoint.

### Bangumi outbox sync worker (Phase 5)

The worker process consumes the `bangumi` BullMQ queue in addition to the
acquisition/transcode/maintenance queues (`concurrency=1`; deterministic job id
`bangumi-sync-${seq}`; job `attempts=1` so retries are controlled by the outbox
row, not BullMQ). PostgreSQL `BangumiSyncOutbox` remains the source of truth;
Redis only wakes the worker. Library/progress writes, retry and same-account
reauthorization best-effort enqueue affected `seq`s after commit and never fail
the API response when Redis/enqueue fails. `remove` cancels only `PENDING` rows.

Worker behavior:

- Processes one outbox row only when its account has no earlier
  `PENDING`/`PROCESSING` row; terminal `DONE`/`FAILED`/`CANCELLED` rows never
  block later rows. After terminal success/failure/cancellation it best-effort
  enqueues the next due pending row for that account.
- `COLLECTION_STATUS` maps `WATCHING/WISH/DONE` to `3/1/2` and sends
  `POST /v0/users/-/collections/{subjectId}` with only `{ type }`.
  `EPISODE_WATCHED` requires subject/episode mappings, loads the account user's
  current `LibraryEntry`, ensures the remote collection with that status, then
  sends `PATCH /v0/users/-/collections/{subjectId}/episodes` with only
  `{ episode_id: [bangumiEpisodeId], type: 2 }`. If the local entry is gone the
  event becomes `CANCELLED` without remote writes. Missing mappings or
  malformed events fail permanently with a visible reason (never silent skip).
- Tokens are decrypted with `BANGUMI_TOKEN_ENCRYPTION_KEY`; decryption failure
  or missing/rejected refresh marks the account `NEEDS_REAUTH` and fails the
  current row while pausing later `PENDING` rows. `tokenExpiresAt` within 60s
  refreshes proactively; null expiry uses the access token until a 401, then
  refreshes once and retries once. Refresh rotation uses per-account
  single-flight + optimistic CAS, retains the existing refresh ciphertext when
  the response omits it, and stores expiry atomically. Refresh 429/5xx/network/
  timeout are transient backoff; refresh 400/401/403 and still-401 after
  refresh require reauthorization.
- Transient API errors (429/5xx/timeout/network) retry with 60/120/240/480s
  backoff (max 5 total attempts, `max(backoff, Retry-After)`); permanent
  non-401 4xx fail immediately. Retry exhaustion/permanent/stale-max failures
  update the outbox row and account `lastError` (≤500 chars, no secrets) while
  the account stays `ACTIVE`. `PROCESSING` rows older than 10 minutes count as
  a failed attempt on sweep.
- The sweeper runs once at worker startup and every 60 seconds: recovers stale
  `PROCESSING` rows and enqueues up to 500 due `PENDING` rows in `seq` order,
  skipping `NEEDS_REAUTH` accounts. OAuth-disabled skips delivery and leaves
  rows `PENDING`. Redis/enqueue failures are logged only.

Operator notes and limits:

- `GET /api/auth/bangumi/status` exposes truthful `pendingCount`
  (`PENDING+PROCESSING`) and `failedCount` (`FAILED`) plus account
  `lastSyncAt`/`lastError`; `POST /api/auth/bangumi/retry` resets `FAILED` rows
  and returns `requeued` counting only reset rows.
- `GET /api/admin/system/status` (`QueueSnapshot`) intentionally keeps only
  acquisition/transcode/maintenance counts and does not show `bangumi` queue
  counts; rely on outbox/account counters, worker heartbeat and worker logs.
- Basic live Bangumi verification was recorded on 2027-01-01 in
  `docs/architecture/bangumi-sync-verification.md`: default token refresh
  rotation/7-day expiry, `/v0/me`, collection `POST { type }` (202) with field
  preservation, exact-episode PATCH (204), ownership validation (400), worker
  delivery to `DONE`, and a `--limit 1` backfill dry-run. Remaining live
  boundaries (browser authorization errors/reauth/collision/unbind, missing
  scope, 429/`Retry-After`, create-on-absent/missing-collection probes,
  `ep_status` change, full all-anime backfill, non-default endpoints) are not
  verified; fake-client unit tests and PG/Redis integration tests cover worker,
  sweeper, refresh and failure persistence. The bangumi queue is processed with
  one worker concurrency and no admin queue view.

### Media output

New media is always transcoded to single-rendition HLS. Transcodes normalize
the audio track to 48kHz stereo AAC and rewrite audio PTS uniformly
(`aresample=48000,asetpts=N/SR/TB`) so native HLS players do not accumulate
audio/video drift. `directPath` is kept only for historical rows until they are
backfilled; playback still returns a legacy direct URL while that row has no HLS
path.

Existing HLS whose audio is not 48kHz stereo or has irregular MPEG-TS audio PTS
can be repaired in place (video streams are copied, only audio is re-encoded).
Run it while the worker is idle, like `hls:backfill`:

```sh
# Inspect affected episodes first; no files are changed.
npm run hls:repair-audio -- --dry-run

# Repair all affected READY rows (supports --limit N and --episode <episodeId>).
npm run hls:repair-audio
```

The repair script publishes each rebuilt HLS directory atomically and keeps the
previous output on failure. It is idempotent: normalized streams are skipped,
and `--limit` counts affected rows after skipping already-normalized ones.

After deploying HLS-only output, run the one-time migration while the worker is
idle:

```sh
# Inspect first; this does not transcode anything.
npm run hls:backfill -- --dry-run

# Process every READY row with directPath and no hlsPath.
npm run hls:backfill
```

The script is resumable: successful rows are skipped on the next run, and a
failed transcode keeps the original direct source playable. It also picks up
direct-only rows left in `PROCESSING` by an interrupted previous run.

Run it from a source checkout with development dependencies and access to
`DATABASE_URL` and `MEDIA_ROOT`. Neither the runtime nor tools image includes
`scripts/`; for a Compose deployment, run the script from the repository against
the same database/media rather than inside the API container.

### Media access

The API serves `MEDIA_ROOT` at `/media/` with `@fastify/static`. An `onRequest`
hook reuses the session cookie extraction from `SessionGuard` and calls
`AuthService.validateSession` before a file is read. Missing or invalid sessions
receive a 401 JSON response; `/api/*`, `/api/health`, and the SPA are not
affected. Same-origin `<video>` and hls.js requests send the HttpOnly,
SameSite=Lax cookie automatically, so media does not require an `Authorization`
header or a URL token.

`GET /api/auth/verify` is protected by the same session guard. It returns 204
with no body for a valid session and 401 otherwise, for Caddy `forward_auth` or
other session checks.

The bundled Caddyfile (`../web/Caddyfile`, baked into the web image) still
serves `/media/*` directly from the shared media volume, which bypasses the API
hook. Before exposing it outside a trusted private network, replace its
`handle_path /media/*` block with the `forward_auth` form in `../web/Caddyfile`
or proxy `/media/*` to the API. Local loopback HTTP Compose smoke is verified;
Caddy TLS and `forward_auth` behavior have not been verified in this repository.

Each media request performs a session lookup, and `validateSession`
opportunistically updates `lastSeenAt`. That is a per-segment database read, not
a cached authorization; it is acceptable at the target scale but should be
measured before increasing concurrency.

## Demo boundaries

- The catalog comes from the frontend prototype seed. It is suitable for
  development and demos, not as a production metadata pipeline.
- `guest` is a development convenience and is rejected in production.
- No demo users, libraries, progress, rooms, or download tasks are fabricated
  beyond the optional guest account.
- The Docker files define the local distribution shape, local-mode one-command flow, build override, and production overlay. The previous local loopback HTTP smoke and the new Compose config contracts are verified; the full local-mode runtime smoke runs after the local auth implementation is integrated; they are not a substitute for running migrations on a target host, checking logs, testing recovery, or configuring TLS/access control and `forward_auth` for production.
