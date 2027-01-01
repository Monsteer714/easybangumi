# EasyBangumi

> A self-hosted app for anime catalog browsing, library and progress tracking, media ingestion, HLS playback, and synchronized watch rooms.

| Home                           | Watch page                       |
| ------------------------------ | -------------------------------- |
| ![Home](docs/preview-home.jpg) | ![Watch](docs/preview-watch.jpg) |

| Rooms                            | Ingestion management                        |
| -------------------------------- | ------------------------------------------- |
| ![Rooms](docs/preview-rooms.jpg) | Open `/manage` to view the full pipeline UI |

## Status

- **Local personal site** (`APP_MODE=local`) is implemented and verified: one-command Docker Compose startup without `.env`, fixed local `admin/admin` login on loopback/trusted networks, normal HttpOnly sessions, and disabled registration/invites/password changes. Production mode keeps invite-based auth and secure cookies.
- **Current core baseline** is in place: NestJS/Fastify API, BullMQ worker, Prisma/PostgreSQL, Redis, qBittorrent integration, single-rendition HLS transcoding, text WebVTT and client-rendered PGS subtitles, Socket.IO watch rooms, Mikan RSS/magnet ingestion, Bangumi catalog sync, and Bangumi account linking plus one-way progress outbox sync (Phases 0–5).
- **Verification is date-bound.** The current verified snapshot and gap matrix live in [docs/engineering/gaps.md](docs/engineering/gaps.md); recent live Bangumi checks and their limits are recorded in [docs/architecture/bangumi-sync-verification.md](docs/architecture/bangumi-sync-verification.md).
- **Not verified or not implemented (do not claim):** public multi-tenant workspace features; production target-host deployment, Caddy TLS/ACME, and `forward_auth` media authentication; GHCR release publishing and multi-arch images; staging, backup/restore drills, and external monitoring; real qBittorrent/Bangumi/ffmpeg behavior at target scale; C3-2 public-beta real-Compose E2E; dependency/CodeQL/SBOM/image scanning, PostgreSQL RLS, and multi-replica behavior.

## Features

- **Catalog and library:** Bangumi search/subject/episode sync, localized covers with native banner derivatives, broadcast calendar, anime index filters, per-user library/progress, continue watching, and explicit `未追番 / 追番中 / 已看完` status control.
- **Playback:** single-rendition HLS with hls.js, resume/autoplay, progress write-through, keyboard controls, temporary 2× speed, fullscreen, and native picture-in-picture. No multi-bitrate/ABR or per-session transcoding.
- **Subtitles:** embedded/external text subtitles become WebVTT (ASS effects simplified to plain text); embedded PGS (`hdmv_pgs_subtitle`) streams are extracted losslessly to `.sup` and rendered client-side with `libpgs`. VobSub/DVB-SUB are ignored; there is no OCR or burn-in. PGS canvas overlays are not captured by native PiP, may be unavailable in iPhone native fullscreen, and are not searchable/selectable.
- **Watch rooms:** REST + Socket.IO rooms with server-authoritative timeline, host/co-host controls, chat, drift correction, and synchronized episode switching. Demo rooms use BroadcastChannel locally.
- **Ingestion:** magnet validation/dedup, qBittorrent WebAPI, Mikan RSS/Atom auto-matching, review binding, async sync jobs, release parser, and manual confirm flows.
- **Bangumi account linking:** optional OAuth binding with encrypted tokens, transactional outbox, worker retries/backoff, token refresh rotation, and one-way collection/watched-episode export. Disabled when OAuth config is absent.
- **Local mode and distribution:** three-image Compose distribution (`server`, `tools`, `web`), image-only local startup, source build override, and production overlay. See [docs/engineering/docker.md](docs/engineering/docker.md) and [docs/engineering/local-mode.md](docs/engineering/local-mode.md).

## Quick start

Requires Node.js **22.22.3+**, PostgreSQL 16, Redis 7, and npm workspaces; media ingestion also needs `ffmpeg`/`ffprobe` and qBittorrent.

```sh
npm ci # repository root
cd server
cp .env.example .env # configure database, Redis, admin password, media root
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
cd ..
npm run dev # API http://127.0.0.1:3000/api + web http://127.0.0.1:8080

# Separate terminal: BullMQ worker
cd server && npm run start:worker
```

The web-only dev server (`cd web && npm run dev`) binds `127.0.0.1:8080` with `strictPort`. Production builds run with `npm run build --workspace=web` and `npm run build --workspace=server`. Full environment, server, media, and backfill notes are in [server/README.md](server/README.md); contribution checks are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Docker and local mode

The three-image distribution and Compose contracts are documented in [docs/engineering/docker.md](docs/engineering/docker.md) and [docs/engineering/local-mode.md](docs/engineering/local-mode.md). For a source checkout:

```sh
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build
```

Open `http://127.0.0.1:8080` and log in with `admin` / `admin`. Local mode binds loopback addresses by default, disables registration/invites/password changes, and must never be exposed to the public internet. The production overlay requires explicit strong `APP_DOMAIN`, `POSTGRES_PASSWORD`, and `ADMIN_PASSWORD`, forces production/secure cookies, and runs migrations/admin bootstrap only through the explicit `tools` command; real TLS and target-host deployment remain unverified.

API `/media/covers/*` is public catalog metadata; other media requires a session. The bundled web `Caddyfile` still serves `/media/*` directly with `file_server`, bypassing API media checks, so it is currently only suitable for trusted private networks until `forward_auth /api/auth/verify` is enabled or media is proxied to the API.

## Demo mode and boundaries

Default dev and production use the real API (`VITE_DEMO_MODE=false`): failures show explicit empty/error states and never fall back to seed data, mock tasks, or sample videos. For local demo mode, run `cd web && npm run dev:demo` (or set `VITE_DEMO_MODE=true`); it loads the seed catalog, sample HLS/MP4, mock rooms/tasks, and demo danmaku. `/manage` requires an admin session and never shows mock tasks; production hides the danmaku entry. See [docs/frontend-api.md](docs/frontend-api.md) and [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for the full boundaries.

Anime metadata and covers come from [Bangumi](https://bgm.tv/); copyrights belong to the original authors and studios, and demo assets are only for private project demonstration—do not redistribute them publicly.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — implemented architecture baseline and target public architecture
- [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) — product scope, roles, and boundaries
- [docs/engineering/gaps.md](docs/engineering/gaps.md) — verification snapshot, limitations, and gap matrix
- [docs/engineering/ci-roadmap.md](docs/engineering/ci-roadmap.md) — CI priorities and quality gates
- [docs/engineering/docker.md](docs/engineering/docker.md) — images, Compose, and Caddy contract
- [docs/engineering/local-mode.md](docs/engineering/local-mode.md) — local mode and one-command startup
- [docs/engineering/demo-data.md](docs/engineering/demo-data.md) — demo data refresh, legacy cover normalization, and banner troubleshooting
- [docs/frontend-api.md](docs/frontend-api.md) — frontend API integration and demo mode
- [docs/parser-engine.md](docs/parser-engine.md) — release parsing, matching, and episode offsets
- [docs/architecture/bangumi-sync-verification.md](docs/architecture/bangumi-sync-verification.md) — live Bangumi verification record and remaining boundaries
- [docs/architecture/download-lifecycle.md](docs/architecture/download-lifecycle.md) — qBittorrent download snapshot/delete/state contract
- [docs/commit-review.md](docs/commit-review.md) — independent commit review gate
- [docs/plan.md](docs/plan.md) — file-backed agent task plan
- [docs/api/README.md](docs/api/README.md) — OpenAPI contract and generation notes
- [server/README.md](server/README.md) — backend environment, media pipeline, backfills, and operator notes
- [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) — contribution workflow and automated-agent rules

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) for local development, PR requirements, verification commands, and the security policy. Do not open public issues for security problems; contact the maintainer privately or use private vulnerability reporting if enabled on GitHub. Agent-driven commits follow [AGENTS.md](AGENTS.md) and the local review gate documented in [docs/commit-review.md](docs/commit-review.md); documentation-only commits are exempt.

## License

The repository does not have a `LICENSE` file yet. Until a license is explicitly added, do not assume the repository contents may be redistributed, relicensed, or published for other projects; contact the maintainer first.
