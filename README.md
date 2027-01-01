# EasyBangumi

> A full-stack project for private anime tracking, media ingestion, and synchronized watch parties.
>
> Core frontend and NestJS API/BullMQ Worker flows are in place: catalog, auth, library, playback sources, and progress write-through are wired to the API; the room frontend uses Socket.IO real-time sync while Demo keeps BroadcastChannel. qBittorrent 5.3.1 local container, media auth, and the Mikan RSS → Bangumi auto-import → backend torrent fetch → qBittorrent download → 1080p direct playback chain have been exercised; async RSS jobs and pending-review binding are wired; Bangumi API search/subject sync has been exercised; the three images (server/tools/web) and local distribution Compose are implemented; local mode supports one-command startup without `.env` and fixed `admin/admin` login; source checkouts can build with the build override; the old local-distribution loopback HTTP smoke is verified, and the full local-mode smoke passed after local auth integration was implemented; GHCR release workflow, Caddy/TLS, media `forward_auth` auth, and production deployment remain unverified. Code and repository changes go through independent review (documentation commits are exempt).

The frontend provides home, anime index, custom player, library progress, watch rooms, and ingestion management; catalog, watch-page metadata, login sessions, Bangumi account linking, library state, playback source/progress write-through, admin tasks/RSS, and room sync are wired to the API.
The backend provides session auth, Bangumi account linking, Bangumi catalog, library progress, playback sources, Socket.IO rooms, magnet/RSS ingestion, and ffmpeg transcode worker; the local qBittorrent chain, Bangumi API search/sync, and Mikan RSS auto-import have been exercised; production deployment remains unverified.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md), and [server/README.md](server/README.md) for full design and deployment details.

| Home                           | Watch page                       |
| ------------------------------ | -------------------------------- |
| ![Home](docs/preview-home.jpg) | ![Watch](docs/preview-watch.jpg) |

| Rooms                            | Ingestion management                        |
| -------------------------------- | ------------------------------------------- |
| ![Rooms](docs/preview-rooms.jpg) | Open `/manage` to view the full pipeline UI |

---

## Implemented

### Anime tracking experience

- **Home**: Bilibili-style full-width layout with top search/navigation/account entry, auto-rotating featured banner (uses a separately stored native-resolution cover from the backend, falling back to the standard cover when missing), anime index/genre-style/premiere-time cards, currently watching (cover, title, and progress), and mobile adaptation; the home visual layout is unchanged, light/dark themes are shared site-wide, and the catalog data contract is unchanged.
- **Site header and theme**: non-home routes remove the sidebar and bottom navigation and use the unified home-style top navigation (fixed desktop header, uniformly 64px high; three-row mobile header); on desktop, the home and `/index` headers are fixed at the top, initially transparent over the Banner and switching to an opaque solid color after scrolling past 64px, while mobile keeps the current behavior (`/index` has a fixed solid header, home has a transparent header); light/dark themes are shared site-wide through `ThemeProvider` with `easybangumi.home.theme` (dark by default, compatible with the previous home preference). Desktop uses a centered 2560px stage with fixed px font sizes: the anime index content area is 1160px (5 poster columns on the left + 240px filter column on the right, staying 1160px at 1280 width); library/rooms list/ingestion management default to 1580px (1780px at ≥2061px, with 40px horizontal padding); My Library grows from 7 columns to 8 at ≥2061px; the watch page uses a fluid left column + 350/411px sidebar (max content about 2136px); rooms share the same width and sidebar layout as the watch page (Demo/API rooms use the same structure, with the player scaling with resolution); the login page is independently centered, and 404 is 1160px wide. Route transitions do not use full-page fade/slide animations, and navigation returns to the top immediately; in-page interaction animations and the home Banner fade-in are retained.
- **Anime index**: `/index` follows the Bilibili anime index; the top is a random recommendation Banner that picks an anime with a native high-resolution cover from the catalog, center-crops it to fill the banner (anime missing a high-resolution cover are skipped and re-picked), changes randomly on each visit/refresh while avoiding repeating the previous pick, and does not change or auto-rotate during in-page filtering/sorting/pagination; clicking the entire banner opens that anime's watch page (resume if watch progress exists, otherwise episode 1). On desktop, the top navigation is fixed at the top and transparent over the Banner (about 180px high, scaling with width), switching to opaque solid after scrolling past 64px; mobile uses a fixed top navigation with an approximately 120px banner below it. The top sort bar offers followers, update time, highest rating, play count, and premiere time; default is followers descending, highest rating is fixed descending, and the others can be clicked to toggle ascending/descending; 20 items per page with pagination; status (All/Airing/Finished), year (continuous options from the current year through 2014, including 2021/2020, aligned in a 4-column grid), and season (January/April/July/October) filters are written to the URL; pressing Enter or clicking the magnifier in the top search box filters directly by keyword without dropdown suggestions; mobile collapses filters into a button. The current catalog API has no real play-count or update-time fields, so play count sorts approximately by rating votes and update time approximately by broadcast weekday; followers uses the popularity field first and falls back to rating votes when missing. Old `/browse` redirects to `/index`, and old `/anime/:slug` redirects to the corresponding watch page (resume if watch progress exists, otherwise episode 1); the old work detail page has been removed.
- **My Library**: library calendar + watching/planned/completed lists, automatically positioned to today; the list does not show a "My Favorites" heading.
- **Continue watching**: progress is local-first; after login it merges the latest server progress from `/api/library` and playback ready responses restore the current episode's saved progress after reload; watching an unfollowed anime does not auto-follow it; playback beyond 95% is treated as completed.

### Backend

- **Auth**: admin invite-based registration, Argon2id, HttpOnly session cookie, login rate limiting, session revocation.
- **Bangumi account linking and outbox sync (Phases 3-5)**: when OAuth is configured, the account menu can bind/unbind a personal Bangumi account, show last sync/error and pending/failed counts, retry failed events, and reauthorize `NEEDS_REAUTH` accounts; tokens are encrypted server-side and callback conflicts preserve the existing binding. The `bangumi` worker/sweeper processes transactional outbox events in account order with token refresh rotation, retries/backoff, stale recovery, and visible failures; fake-client and PG/Redis tests cover the API/UI/worker contract, and basic live OAuth refresh/v0 writes were observed on 2027-01-01 with remaining boundaries documented in [docs/architecture/bangumi-sync-verification.md](docs/architecture/bangumi-sync-verification.md).
- **Catalog**: Bangumi search/subject/episode sync, localized covers (normalized to `565×800` on import), broadcast calendar, ratings, and tags; sync persists Bangumi episode IDs into `Episode.bangumiEpisodeId`, and existing catalog rows can be mapped with the explicit `npm run bangumi:backfill-episodes` script (see `server/README.md`).
- **Library**: watching/planned/completed, idempotent progress saving, continue watching, stats.
- **Playback**: MediaSource state machine, single-rendition HLS playback URLs; newly ingested media always generates HLS, while historical direct sources keep compatibility until backfill. Embedded/external text subtitles are converted to WebVTT and switchable in the player; embedded PGS bitmap subtitles are extracted losslessly to `.sup` and rendered in the browser via `libpgs` (no OCR/burn-in); VobSub/DVB-SUB are ignored. Subtitle processing failures that leave an episode with no usable internal subtitle track mark it `FAILED`; no-subtitle sources stay `READY`. The trickplay field is reserved.
- **Rooms**: backend REST + Socket.IO rooms, host controls, versioned ordering protection, chat, clock sync.
- **Ingestion**: magnet validation and dedup, RSS/Atom subscriptions, qBittorrent WebAPI, Mikan RSS auto-parsing, Bangumi auto-create/complete episodes, backend `.torrent` fetching, async sync jobs, pending-review bind/ignore, pre-bound downloads, heuristic identification, and manual confirmation.
- **Worker**: BullMQ queues, download polling, ffprobe/ffmpeg single-rendition HLS transcoding, failure states, and error truncation.
- **Deployment**: three images (server runtime, migration + admin bootstrap tools, self-contained Caddy web) and local/production Compose contracts; local distribution supports one-command startup without `.env`, local-mode `admin/admin` login, and a source build override; the Docker CI job covers the local-mode smoke contract. The full local-mode smoke passed after local auth integration was implemented; GHCR release, media auth, and TLS remain unverified.

### Player

- HLS (hls.js loaded dynamically); newly ingested media always generates single-rendition HLS, while historical direct MP4 is only compatible until backfill; no multi-bitrate adaptive streaming.
- Custom controls: drag progress, buffer display, vertical volume popover, speed, picture-in-picture, fullscreen, and a bottom-right paused play button above the control bar (the pre-play poster keeps its centered play icon).
- Player UI hides after pointer inactivity or pointer leave; keyboard focus, seeking, and open menus keep it visible, while loading/error/ended/poster overlays remain.
- Keyboard shortcuts: `Space / K` play/pause, `← →` 5 seconds (hold `→` for temporary 2× speed), `↑ ↓` volume, `F` fullscreen, `M` mute. On `/watch` shortcuts work across the page except in editable controls or the volume slider; `/rooms` keeps player-scoped shortcuts. Keyboard volume/mute actions briefly show a speaker-and-percentage overlay at the top-right, stacked with the enlarged 2× speed indicator; the old source badge is removed.
- Resume playback, automatic progress saving, next episode after finishing.
- Autoplay: `/watch` starts every playable episode automatically, keeping saved-progress resume, with no pre-play poster; if the browser blocks autoplay, playback stays paused on the current frame with controls and the bottom-right play button. Rooms show the poster on first entry and wait for a click; switching room episodes auto-plays the new episode for all members.
- Watch page supports wide mode: the episode list moves from the right sidebar to the bottom, and the player expands to the content width; text subtitles convert to WebVTT, ASS effects are simplified, embedded PGS subtitles render client-side with `libpgs` (original bitmap styling; canvas not captured in PiP and possibly unavailable in iPhone native fullscreen), and VobSub/DVB-SUB subtitles are ignored.
- Watch page layout: below the episode header is an anime card with a large portrait cover, title, full synopsis, year, score, and a three-position library status slider (`未追番 / 追番中 / 已看完`, stacked on narrow screens). The slider replaces the old follow button, switches explicitly and reversibly through the existing library API/local state (toast feedback), and marking 已看完 changes only the anime-level status—not per-episode progress; the episode header omits the eyebrow/watched badge and date/duration/genre metadata.
- Danmaku layer: Demo local demonstration only; production hides the entry, and there is no backend danmaku system.
- Mobile adaptation: tap to show controls, double-tap for fullscreen, volume control hidden on narrow screens.

### Rooms

- Room list, join by invite code, create room (choose anime / episode / name).
- Room player + chat + member list + sync metrics.
- **Synchronized rooms are wired**: Socket.IO rooms, server-authoritative timeline, host/co-host controls, 0.8-second guest drift correction, real-time chat and member list updates; Demo mode keeps BroadcastChannel for local single-machine demos.
- **Synchronized episode switching in rooms**: host/co-host can click any episode of the same anime (unaired/no-source episodes keep the "unaired" marker and show the waiting/error gate after switching); all members switch together to the new episode at 0 seconds and start playback (even if the room was paused), the URL stays `/rooms/:id`, and the room name and chat history are kept; regular members get the toast `只有房主或联合主持可以切换集数`. Episode switching broadcasts through Socket.IO `room:episode` with a `version` optimistic lock; conflicts re-fetch the room snapshot. Demo mode also supports local episode switching, syncs to other tabs in the same browser via BroadcastChannel, and remembers the current episode locally.
- Sync logic follows the production protocol: host heartbeat, server-authoritative timeline, 0.8-second correction threshold, guest latency display; Demo reproduces the same interface with BroadcastChannel.

### Ingestion management

- Magnet input, auto-scrape confirmation, download/transcode task queue, RSS subscriptions, full pipeline explanation.
- After admin login, reads real tasks/RSS/stats and calls magnet submission, pause/resume, retry, delete, confirm match, and RSS sync APIs.
- Anonymous or non-admin users still see an interactive UI prototype: new magnet tasks only simulate the "parse → download → transcode → seed" state flow and do not trigger real downloads.
- Real download, transcode, and scraping are executed by the backend worker (qBittorrent + ffmpeg + Bangumi API); live-network behavior remains unverified.

---

## Quick start

Requires Node.js **22.22+** (minimum runtime for Vitest 5 and Vite 8; Node 22 LTS or 24 LTS recommended).

```bash
npm ci       # install workspace dependencies from the repository root
cd web
npm run dev
```

> The home Banner uses `bannerCoverPath` returned by the API (native resolution). If the Banner suddenly looks blurry, port 3000 is usually still running an old backend build: rebuild with `npm run build` in `server/` and restart the API, then run `npm run check:banner-api` from the repository root to verify `/api/anime` includes `bannerCoverPath`; if the demo seed catalog is missing covers, run `npm run covers:backfill-banner` in `server/`.

The Vite dev server binds `http://127.0.0.1:8080` with `strictPort: true` (failing rather than moving ports) so local OAuth callback configuration stays stable. Use `--host` only for non-OAuth LAN preview.

```bash
npm run build       # typecheck + production build
npm run preview     # preview the build output
npm run typecheck   # TypeScript check only
```

### Backend

Requires PostgreSQL 16, Redis 7, and Node.js 22.22+; media ingestion also needs ffmpeg/ffprobe and qBittorrent.

```bash
npm ci                    # install workspace dependencies from the repository root
cd server
cp .env.example .env       # configure database, Redis, admin password, and media root
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run build              # build dist; the worker starts from here
npm run dev                # API, default http://127.0.0.1:3000/api
npm run start:worker       # separate process: BullMQ Worker
```

Once `server/.env` is configured and migrations are applied, run both the API and web dev server from the repository root:

```bash
npm run dev   # API :3000 + web http://127.0.0.1:8080; Ctrl+C stops both
```

The worker remains a separate process.

See [server/README.md](server/README.md) and [docs/engineering/docker.md](docs/engineering/docker.md) for more complete local/Docker instructions.

### Docker local distribution (images / Compose)

The three images come from the same source: `easybangumi-server` (API/Worker, production dependencies and generated Prisma Client only), `easybangumi-tools` (migrations and admin bootstrap, without demo catalog/covers), and `easybangumi-web` (multi-stage frontend build + edge image with built-in Caddyfile). Images are named `ghcr.io/monsteer714/easybangumi-*`; the GHCR release/version pipeline is not yet included in this repository, local verification builds temporary tags, and published artifacts should pin `EASYBANGUMI_VERSION` later.

**Local one-command startup (distribution images)** does not need `.env` or a manually written admin password: build/pull the three images, then run:

```bash
# Build temporary tags from the repository root, or use a future pinned release version
docker build -f server/Dockerfile --target runtime -t ghcr.io/monsteer714/easybangumi-server:ci .
docker build -f server/Dockerfile --target tools -t ghcr.io/monsteer714/easybangumi-tools:ci .
docker build -f web/Dockerfile -t ghcr.io/monsteer714/easybangumi-web:ci .

cd server
EASYBANGUMI_VERSION=ci docker compose up -d
# Or use a pinned release tag: EASYBANGUMI_VERSION=1.2.3 docker compose up -d
```

Open `http://127.0.0.1:8080` and log in with the fixed local account `admin` / `admin`. By default only loopback addresses are bound (web `127.0.0.1:8080`, API `127.0.0.1:3000`); `server/docker-compose.yml` only references images, has no `build:`, and does not mount host source, `web/dist`, Caddyfile, or demo data; on first startup the catalog is empty and no demo catalog or covers are imported. The default services add a one-shot `init` (only runs `npx prisma migrate deploy`); api/worker wait for `init` to succeed and PostgreSQL/Redis to be healthy, and web waits for API health; local API ensures the real `admin` user (Argon2 hash) exists when starting in `APP_MODE=local`, without requiring `ADMIN_PASSWORD` or manually running `tools`. Local mode rejects registration, invite creation, and password changes, and the login page hides the register entry; `GET /api/auth/config` returns `mode=local` with all capabilities disabled. The fixed local `admin/admin` and internal database default credentials are only for loopback/private networks and must never be exposed to the public internet; production auth behavior is unchanged.

**Build and start locally from a source checkout** (without changing the base distribution image contract; `server/docker-compose.build.yml` only adds `build:`):

```bash
# Repository root
docker compose -f server/docker-compose.yml -f server/docker-compose.build.yml up -d --build

# Or equivalently inside server/
cd server
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

The build override uses the repository-root context: api/worker build the `runtime` target of `server/Dockerfile`, init/tools build the `tools` target, and web builds `web/Dockerfile`; image names remain `ghcr.io/monsteer714/easybangumi-*:${EASYBANGUMI_VERSION:-latest}`. See [docs/engineering/local-mode.md](docs/engineering/local-mode.md) for the full local-mode contract.

**Production overlay** first requires explicit real HTTPS `APP_DOMAIN`, a strong `POSTGRES_PASSWORD`, and an 8–128 character `ADMIN_PASSWORD` in `server/.env` (or the process environment); `docker-compose.prod.yml` enforces these values with `${VAR:?}`, and local defaults cannot be used. Explicitly run `tools` for migrations and admin bootstrap, then start:

```bash
cd server
docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile tools run --rm tools
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
```

The production overlay forces `APP_MODE=production`, `NODE_ENV=production`, and `COOKIE_SECURE=true`, and switches web ports to published 80/443 (Caddy TLS); `init` is a no-op that exits immediately in the production overlay, only satisfying api/worker dependencies, while production migrations are always performed by the explicit `tools` command. Real TLS issuance, media `forward_auth`, and production deployment remain unverified. The site does not currently implement public multi-tenancy or open registration; those are separate future work.

### Refresh Bangumi demo data (optional)

```bash
# From the repository root
NODE_USE_ENV_PROXY=1 node scripts/fetch-bangumi.mjs
```

- Fetches subjects, episode titles, ratings, and covers for 15 anime by default.
- Covers are downloaded to `web/public/covers/` at Bangumi's original size; these are repository demo assets and do not participate in the `565×800` normalization used by production imports.
- If the machine has no proxy, remove `NODE_USE_ENV_PROXY=1`.
- Requires Node 18+ native `fetch`.

### Backfill legacy covers (optional)

Production catalog imports automatically scale, pad, and center-crop covers into `565×800` JPEG on download. Covers already on disk before the upgrade can be backfilled with a script:

```bash
# Defaults to server/storage/covers
node scripts/normalize-covers.mjs

# Or explicitly specify another accessible cover directory
node scripts/normalize-covers.mjs /path/to/covers
```

- Do not run this on `web/public/covers`: demo covers intentionally keep Bangumi's original size and participate in demo-data diffs.
- When re-running `npm run prisma:seed`, seed covers are copied from `web/public/covers` at original size; run this script again if you need uniform dimensions.
- Docker Compose covers live at `/srv/media/covers` inside the `media` named volume and are not visible on the host by default; run the backfill script in a container or environment that mounts that volume.
- Only processes `.jpg` / `.jpeg`; files already at `565×800` are skipped.
- Each file is first written into a hidden `.tmp` subdirectory of the cover directory and atomically replaced after success; failures never leave a half-written image.
- A corrupt file or failed conversion is logged and the script continues with the remaining files, exiting non-zero at the end.
- Requires `ffmpeg` / `ffprobe` in `PATH`, or `FFMPEG_PATH` / `FFPROBE_PATH` to be set.
- `565` is not divisible by JPEG's default 4:2:0 chroma subsampling, so ffmpeg would output `564×800`; the script and import path explicitly use `-pix_fmt yuvj444p`, which must not be removed.

---

## Production and demo modes

`web/` uses the real API by default (`VITE_DEMO_MODE=false`). When the API is unavailable, catalog, playback, library, and ingestion management show explicit empty/error states and do not fall back to seed data, mock tasks, or sample videos.

For local demo mode, run from `web/`:

```sh
npm run dev:demo
```

or set `VITE_DEMO_MODE=true`. Demo mode loads the seed catalog, sample HLS/MP4, mock danmaku/comments/rooms/tasks.

| Capability       | Default (production)                                                                                   | Demo mode                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Anime data       | `/api/anime`; empty catalog with a message on failure                                                  | Seed first paint with fallback on failure                |
| Covers           | API `coverPath` (`/media/covers/...`)                                                                  | `web/public/covers/` or API                              |
| Login / session  | `/login` calls the real API, HttpOnly cookie                                                           | Same as left                                             |
| Library state    | `/api/library` after login; anonymous uses an empty local library                                      | Seed library/progress                                    |
| Playback         | After login, plays only HLS/direct URLs returned by `/api/playback`; anonymous sees login prompt       | Falls back to Big Buck Bunny when not ready              |
| Rooms            | After login, uses Socket.IO real-time sync; home does not show sample rooms, rooms play real API media | BroadcastChannel local demo, seed rooms and sample media |
| Task queue       | Read from `/api/admin` after ADMIN login                                                               | Mock queue for anonymous/members                         |
| Observability    | `/manage` shows worker heartbeat, queue counts, DB/Redis latency, timed-out and stalled tasks          | Same as left                                             |
| Comments/danmaku | Comments not wired; production hides the danmaku entry                                                 | Mock comments and local danmaku                          |

- When logged in and the backend media source is ready, plays API HLS/direct; anonymous users never play sample videos.
- `/manage` is admin-only; when the API is unavailable it shows an error instead of demo tasks/subscriptions.
- The backend has implemented the real database, Redis queues, HLS transcoding, and API; live-network Bangumi/qBittorrent behavior, Docker image builds, and production TLS still need verification in the target environment.
- API `/media/covers/*` is public (covers are catalog metadata); `/media/originals`, `/media/hls`, subtitles, and other playback assets require a session. The bundled web edge image's `web/Caddyfile` still serves `/media/*` directly with `file_server`, bypassing playback asset checks, so it is currently only suitable for trusted private networks. Do not expose it publicly until the commented `forward_auth /api/auth/verify` in `Caddyfile` is enabled or media is proxied to the API; local loopback HTTP is verified, while Caddy/TLS and media auth remain unverified.
- Anime metadata and covers come from [Bangumi](https://bgm.tv/); copyrights belong to the original authors and studios, and they are used only for private project demonstration—do not redistribute publicly.

---

## Page map

| Route              | Description                                                                   |
| ------------------ | ----------------------------------------------------------------------------- |
| `/`                | Home (Bilibili-style layout, transparent overlay header and full-width shell) |
| `/login`           | Login / invite-code registration (register hidden in local mode)              |
| `/index`           | Anime index: status/year/season filters, rating sort, pagination              |
| `/browse`          | Legacy link; redirects to `/index` (preserving query parameters)              |
| `/anime/:slug`     | Legacy link; redirects to the matching watch page (resume, else episode 1)    |
| `/watch/:slug/:ep` | Watch page                                                                    |
| `/rooms`           | Room list / create room                                                       |
| `/rooms/:id`       | Watch room                                                                    |
| `/library`         | My Library (calendar + list)                                                  |
| `/manage`          | Magnet, RSS, scraping, task queue UI                                          |
| `*`                | 404                                                                           |

### Try these

1. Toggle the light/dark theme in the top-right on any page (shared site-wide and remembered), or click a home carousel thumbnail to switch the Banner; add an anime to your library and play it, then return home to see the cover, title, and progress on the "watching" card.
2. Open `/rooms/frieren-night` and open the same URL in another tab: play/pause/seek in one tab and the other follows; send a chat message to try it.
3. Open `/rooms?create=1` to create a new room, then join with the invite code from another tab.
4. Paste a `magnet:` link into `/manage` to add it to the queue and observe task state transitions.
5. Open at mobile width and check the three-row top navigation, the collapsible anime index filters, and the responsive library calendar/card layout.

---

## Project structure

```text
fanyu/
├── AGENTS.md
├── README.md
├── docs/
│   ├── ARCHITECTURE.md          # Full architecture plan
│   ├── REQUIREMENTS.md          # Explicit requirement boundaries
│   ├── parser-engine.md         # Parser engine architecture and migration roadmap
│   ├── architecture/download-lifecycle.md # qB download snapshot/delete/state contract
│   ├── engineering/docker.md     # Three images, Compose, and Caddy contract
│   ├── engineering/local-mode.md # Local mode, one-command startup, and build override
│   ├── commit-review.md         # Independent commit review gate
│   └── preview-*.jpg
├── scripts/
│   ├── fetch-bangumi.mjs        # Bangumi demo data + cover fetch
│   ├── normalize-covers.mjs     # Backfill legacy covers to 565x800
│   └── commit-review/           # Gate library and tests
├── .opencode/
│   ├── agents/commit-reviewer.md
│   └── plugins/commit-review/
├── server/                      # NestJS API + Worker + Prisma
│   ├── src/
│   ├── prisma/
│   ├── Dockerfile               # server runtime + tools multi-stage
│   ├── docker-compose.yml       # Local distribution (image refs, no .env needed)
│   ├── docker-compose.build.yml # Build override for source checkouts
│   └── docker-compose.prod.yml  # Production TLS/secure cookie overlay
└── web/
    ├── Dockerfile               # Frontend build + Caddy edge image
    ├── Caddyfile
    ├── public/covers/           # Localized anime covers
    └── src/
        ├── components/
        │   ├── player/          # VideoPlayer + DanmakuLayer
        │   ├── AnimeCard.tsx
        │   ├── RoomCard.tsx
        │   └── ...
        ├── context/             # Auth, catalog, library/progress, Toast
        ├── data/                # Bangumi seed, mock rooms/tasks
        ├── lib/
        │   ├── useRoomSocketSync.ts # Socket.IO real-time sync
        │   └── useRoomSync.ts   # BroadcastChannel Demo
        │   ├── media.ts         # Demo media sources
        │   └── format.ts
        ├── pages/              # 10 pages (including 404)
        ├── styles/              # tokens / components / page styles
        └── types.ts
```

---

## Agent commit review

The repository includes an independent commit review gate: non-exempt agent `git commit` commands are rejected first and must have the `commit-reviewer` subagent review the staged diff and write a PASS dossier bound to the current branch / HEAD / diff / command; retrying the same command then succeeds. Pure documentation commits are automatically exempt; `--no-verify` is an explicit bypass used only when the user requests it.

- Working rules: `AGENTS.md`
- Mechanism documentation: `docs/commit-review.md`
- Task plan: `scripts/plan.mjs` (see `docs/plan.md`)
- Review agent: `.opencode/agents/commit-reviewer.md`
- Plugin and library: `.opencode/plugins/commit-review/`, `scripts/commit-review/`

```bash
node --test scripts/commit-review/lib.test.mjs .opencode/plugins/commit-review/index.test.js scripts/commit-review/hook-smoke.test.mjs scripts/commit-review/hook.test.mjs
```

The first commit being rejected is normal workflow; do not bypass the gate or commit `.agents/state/` into the repository.
Each commit is recommended to stay under 2,000 source lines (added + deleted); exceeding it is only a non-blocking advisory and does not block commits. The 512 KiB total diff limit remains a hard cap and requires a user-issued split waiver when exceeded. Generated files, documentation, and binary assets do not count toward the source-line guideline.
The repository has been initialized and pushed to [Monsteer714/easybangumi](https://github.com/Monsteer714/easybangumi).

---

## Architecture summary

See **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** for full design, data model, API, sync protocol, and deployment plans. See **[docs/engineering/gaps.md](docs/engineering/gaps.md)** for engineering status, maturity, and gap matrix; **[docs/engineering/ci-roadmap.md](docs/engineering/ci-roadmap.md)** for CI priority roadmap; **[docs/engineering/coverage-baseline.md](docs/engineering/coverage-baseline.md)** for coverage baseline; and **[CONTRIBUTING.md](CONTRIBUTING.md)** for contribution workflow. Key decisions:

- **Modular monolith + separate Worker**: 10 users do not need microservices; transcoding/downloads do not block the API.
- **React SPA + NestJS(Fastify) + Prisma + PostgreSQL + Redis/BullMQ**.
- **qBittorrent WebAPI** handles magnets/BT; **ffmpeg** generates single-rendition HLS (2-second segments) on ingestion without multi-bitrate adaptive streaming. Newly ingested media always converts to HLS; historical direct MP4 migrates via `npm run hls:backfill`.
- **Bangumi API** is currently the only catalog source; filenames are parsed heuristically and scored by title 70% + year 15% + episode 15%, with confidence below 0.8 requiring manual confirmation; RSS imports also accept a top Bangumi search result scoring at least 0.7 and clearly ahead of the second result. AniList and Anitomy are not integrated.
- **Socket.IO** synchronized rooms are wired to the frontend: server-authoritative timeline, host heartbeat, 0.8-second guest hard correction, chat, and member list; no Redis adapter yet.
- **Single-machine Docker Compose** is the target topology: N100/N305 + 8–16TB HDD; three-image local distribution + source build override + production overlay, with Caddy handling TLS and direct media file serving. Local distribution supports zero-`.env` one-command startup and local-mode `admin/admin`; the full local-mode smoke passed after local auth integration was implemented; GHCR release, production TLS, and media `forward_auth` auth remain unverified.
- Production keeps invite-based admin login and HttpOnly sessions; local mode (`APP_MODE=local`, only when `NODE_ENV!=production` and `COOKIE_SECURE=false`) uses fixed `admin/admin` login and disables registration/invites/password changes, and must not be exposed publicly. API media access requires a session; Caddy direct media serving needs `forward_auth` enabled first.

### Rollout roadmap

| Phase   | Scope                                                                         | Status                                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phase 1 | Invite login, anime/library/progress API, Caddy + HLS direct                  | Login, catalog, library, progress API, and frontend integration implemented; local three-image Compose smoke verified; Caddy/TLS/media auth unverified |
| Phase 2 | qBittorrent ingestion, identification, Bangumi scraping, RSS, transcode queue | Code implemented; local qBittorrent/Bangumi chains exercised; production deployment unverified                                                         |
| Phase 3 | Socket.IO rooms, chat, host permissions, clock sync                           | Frontend/backend wired; local two-browser verification done; multi-device live network unverified                                                      |
| Phase 4 | Backups, monitoring, thumbnails, cleanup policies                             | Not implemented (text subtitles complete)                                                                                                              |

---

## Notes

- This is a small private self-hosted project, not intended for public operation; follow local copyright laws and do not distribute media publicly. The fixed local-mode `admin/admin` and internal database default credentials are only for loopback/trusted private networks; production must use `docker-compose.prod.yml` with explicit strong credentials.
- Anime information comes from Bangumi, and cover copyrights belong to their respective rights holders; demo data can be replaced at any time.
- If you plan to go live, first replace the demo media sources, mock tasks, and seed data referenced in the README.

Next steps are the remaining frontend integration (per-episode progress reads, account/admin forms) and verifying media auth, Caddy/TLS, GHCR release workflow, production deployment, live qBittorrent/Bangumi behavior, multi-device room sync, backups, and monitoring in the target environment.
