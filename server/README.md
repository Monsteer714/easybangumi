# EasyBangumi server

NestJS API and BullMQ worker for EasyBangumi, with PostgreSQL, Redis,
qBittorrent, and an optional Caddy edge. Core API, worker, database, Redis,
Socket.IO, and HLS paths are implemented; live qBittorrent/Bangumi behavior and
production deployment still need target-environment verification. See
[`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) for the design. The seed
catalog is demo data, not a production metadata source.

## Requirements

- Node.js 22.22+ (the container image uses Node.js 22).
- PostgreSQL 16 and Redis 7 for local development.
- Docker + Docker Compose for the container workflow.
- ffmpeg and qBittorrent for media acquisition, transcoding, and cover
  normalization; qBittorrent is optional for catalog/auth development, but
  importing Bangumi subjects needs ffmpeg to normalize covers (a failed resize
  skips the cover instead of blocking the import).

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
reachable.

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

`.env.example` contains the shared development defaults. Compose also reads
these values from `.env`:

| Variable                                            | Purpose                                                                                                                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`                                      | PostgreSQL connection string for local runs. Compose replaces the host with `postgres`.                                                                                                                      |
| `REDIS_URL`                                         | Redis connection string. Compose replaces the host with `redis`.                                                                                                                                             |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_NAME`    | Seeded admin account.                                                                                                                                                                                        |
| `MEDIA_ROOT`                                        | Media root; defaults to `./storage` relative to the process working directory. Compose uses `/srv/media`.                                                                                                    |
| `DOWNLOAD_ROOT`                                     | Completed download root for the worker. Compose uses the shared `/downloads` volume.                                                                                                                         |
| `WEB_ORIGIN`                                        | Allowed browser origins; comma-separated when more than one origin is used (for example a local dev URL and a tunnel URL).                                                                                   |
| `TRUST_PROXY`                                       | Peers allowed to set `X-Forwarded-For`: `loopback` (default), `false`, or explicit IP/CIDR entries such as `10.0.0.5` or `172.18.0.0/16`. `true` is rejected because it trusts arbitrary forwarding headers. |
| `COOKIE_SECURE`                                     | Send the session cookie only over HTTPS. Must be `true` when `NODE_ENV=production`, otherwise the process refuses to start; development/test default to `false`.                                             |
| `QBITTORRENT_*`                                     | qBittorrent WebAPI URL and credentials.                                                                                                                                                                      |
| `ACQUISITION_CONCURRENCY`                           | Concurrent “add torrent” jobs; default `3`. This does not limit active downloads; qBittorrent's `max_active_downloads` owns download concurrency.                                                            |
| `DOWNLOAD_NO_SEED_MS`                               | How long a below-5% torrent may have no seeds before it is marked `STALLED`; default `1800000` (30 minutes).                                                                                                 |
| `DOWNLOAD_STALL_MS`                                 | How long a below-5% torrent may make no progress before it is marked `STALLED`; default `3600000` (60 minutes).                                                                                              |
| `DOWNLOAD_STALL_MIN_PROGRESS`                       | Progress percentage at or above which a torrent is never auto-failed for stalling; default `5`.                                                                                                              |
| `DOWNLOAD_MAX_MS`                                   | Hard download deadline excluding paused time; default `86400000` (24 hours).                                                                                                                                 |
| `TRANSCODE_CONCURRENCY`                             | Concurrent ffmpeg jobs; default `1`.                                                                                                                                                                         |
| `BANGUMI_TIMEOUT_MS`                                | Bangumi request timeout; default `120000`, max `300000`.                                                                                                                                                     |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Compose database credentials. `POSTGRES_PASSWORD` is required by `docker-compose.yml`; add it to `.env`.                                                                                                     |
| `APP_DOMAIN`                                        | Caddy site address. Defaults to `:80` (plain HTTP). Set a hostname for automatic TLS.                                                                                                                        |
| `PUID`, `PGID`, `TZ`                                | qBittorrent file ownership and timezone. Defaults are `1000`, `1000`, and `UTC`.                                                                                                                             |
| `SEED_DEMO_MEMBER`                                  | Development-only opt-in for a `guest` member.                                                                                                                                                                |
| `SEED_DEMO_PASSWORD`                                | Optional password for that guest; defaults to `guest123`.                                                                                                                                                    |

Do not commit `.env`. Use a URL-safe database password because it is embedded in
`DATABASE_URL`, or URL-encode reserved characters.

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
`loopback` is correct when the reverse proxy runs on the same host. The Compose
Caddy profile proxies from another container, so set `TRUST_PROXY` to Caddy's
container address or a narrow Compose network CIDR in that deployment; without
it, every client appears to come from Caddy's address. Never use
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
  `/media/covers/<slug>.jpg`. A missing cover is reported but does not abort
  the catalog import.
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

## Docker Compose

Build the frontend once so Caddy has a web root:

```sh
cd ..
npm ci
npm run build --workspace=web
cd server
```

Add the Compose-only values to `server/.env`, at minimum:

```dotenv
POSTGRES_DB=easybangumi
POSTGRES_USER=easybangumi
POSTGRES_PASSWORD=replace-with-a-url-safe-password
APP_DOMAIN=:80
COOKIE_SECURE=true
```

Compose runs the API with `NODE_ENV=production`, so `COOKIE_SECURE=true` is
mandatory or the API exits during configuration. Secure cookies require HTTPS;
use a real hostname with Caddy TLS for normal use. A plain-HTTP localhost smoke
test may work in some browsers, but plain-HTTP LAN access will not persist the
session cookie.

Then apply migrations and import the demo catalog with the one-off tools
profile. This mounts the repository catalog/cover directories and `server/src`
into the same runtime image; the API/worker images do not bake either the
catalog or media into the image. The runtime image includes ffmpeg/ffprobe for
the worker and the generated Prisma client for the API and tools profile.

```sh
docker compose --profile tools run --rm --build seed
```

Start the core stack:

```sh
docker compose up -d --build
```

The API is published only on `127.0.0.1:3000`. PostgreSQL, Redis, and the
qBittorrent WebUI are on the internal Docker network and have no host port.
qBittorrent's temporary WebUI password is printed in its container logs. During
initial setup, use a temporary loopback-only port mapping in an untracked
override file, then remove it; never publish the WebUI on a public interface.
Set `QBITTORRENT_USERNAME` and `QBITTORRENT_PASSWORD` in `.env` to match its
WebUI credentials.

The optional Caddy profile serves `../web/dist`, proxies `/api/*` and
`/socket.io/*` to `api:3000`, and serves `/media/*` from the shared media volume:

```sh
docker compose --profile proxy up -d
```

With `APP_DOMAIN=:80`, open `http://localhost`. With a real hostname, Caddy
obtains TLS certificates and needs ports 80/443 reachable. For a private
deployment, put Caddy behind Tailscale or Cloudflare Access; do not publish
qBittorrent, Redis, or PostgreSQL.

Compose volumes are `pg_data`, `redis_data`, `media`, `downloads`,
`qbittorrent_config`, `caddy_data`, and `caddy_config`. Back up the database and
media separately; media is intentionally not part of the image.

### Media output

New media is always transcoded to single-rendition HLS. `directPath` is kept
only for historical rows until they are backfilled; playback still returns a
legacy direct URL while that row has no HLS path.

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
`DATABASE_URL` and `MEDIA_ROOT`. The runtime image does not include `scripts/`
or `tsx`; for a Compose deployment, expose a one-off tools environment that
mounts the database and media volumes rather than running this command inside
the API container.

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

The bundled Caddy profile still serves `/media/*` directly from the shared media
volume, which bypasses the API hook. Before exposing that profile outside a
trusted private network, replace its `handle_path /media/*` block with the
`forward_auth` form in `Caddyfile` or proxy `/media/*` to the API. Caddy and TLS
behavior has not been verified in this repository.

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
- The Docker files define the intended deployment shape. They are not a
  substitute for running migrations, checking logs, testing recovery, or
  configuring TLS/access control for the target host.
