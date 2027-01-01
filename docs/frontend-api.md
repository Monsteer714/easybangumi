# Frontend API integration

The `web/` app wires catalog list/detail/watch metadata, home and room anime
reads, login/session, Bangumi account linking, library status, playback sources,
progress writes, and admin task/feed reads to the NestJS API. Demo data is opt-in with
`VITE_DEMO_MODE=true` (`npm run dev:demo`); default dev and production builds
never fall back to seed content, sample streams, or mock admin data. Playback
progress stays local-first, merges the latest server progress from
`/api/library`, and writes through during API playback. Rooms use the API and
Socket.IO in production; Demo mode keeps the BroadcastChannel fallback.
Playback of HLS sources (plus legacy direct MP4 until backfill), with
session-cookie enforcement on guarded `/media/*` playback paths (cover art is
public), was verified locally in Chromium at desktop and mobile widths. This
document records the incremental integration plan and the phase contracts.

## Phase 0 · typed API client (this change)

- `web/src/api/client.ts` — one fetch wrapper with same-origin credentials,
  JSON encoding, query serialization, normalized `ApiError`, and empty-body
  handling.
- `web/src/api/schema.d.ts` — generated from `docs/api/openapi.yaml`; do not edit.
- `web/src/api/types.ts` — re-exports the generated schema components under the
  existing `Api*` names and keeps Socket.IO event payloads that are not part of
  the HTTP contract.
- `web/src/api/catalog.ts` — public catalog reads.
- `web/src/api/auth.ts` — login, logout, register, capability config, and current user.
- `web/src/api/library.ts` — library entries, continue watching, stats, and
  progress writes.
- `web/src/api/playback.ts` — playback source responses.
- Vite dev proxy for `/api`, `/media`, and `/socket.io`; production uses the
  same paths behind Caddy.

Phase 0 does not change a page, route, or data shape. The modules are the
surface that phase 1 imports.

## OpenAPI contract and generated types

The HTTP contract has one source of truth: the Zod response schemas and route
registry in `server/contract/`. The flow is:

```text
NestJS service return types
  → server/contract/schemas/<domain>.ts  (compile-time Wire<T> assertions)
  → server/contract/routes/<domain>.ts   (path registration)
  → docs/api/openapi.yaml                (server/contract/openapi.ts)
  → web/src/api/schema.d.ts              (openapi-typescript)
  → web/src/api/types.ts                 (Api* aliases)
```

Commands:

```sh
# server/
npm run openapi:generate   # write docs/api/openapi.yaml
npm run openapi:check      # fail if the committed YAML is stale

# web/
npm run api:types         # regenerate web/src/api/schema.d.ts
npm run api:check         # fail if the committed schema is stale
```

`openapi.spec.ts` parses the controller decorators and asserts that every HTTP
route is registered in the OpenAPI document, and that every `$ref` resolves.
`responseSchema<T>()` makes each response schema assignable to the serialized
service return type (`Date`/`BigInt` become strings on the wire), so a service
field rename fails `npm run typecheck` before the spec can drift.

Limits:

- The document covers HTTP only. Socket.IO room events stay hand-written in
  `types.ts`.
- The compile-time link covers controller return shapes, not runtime
  serialization. Real Postgres/Redis request/response contract tests are still
  pending.
- `types.ts` is a compile-time boundary. `apiFetch<T>` still casts parsed JSON;
  it does not validate every response at runtime.
- CI runs `openapi:check` and `api:check` in `.github/workflows/ci.yml`.
  Integration tests against a live Postgres/Redis API are still pending.

## Base URL and auth

The default base URL is `/api` (same origin). Override it at build/dev time with
`VITE_API_BASE_URL`, for example when the browser talks to the API directly:

```sh
VITE_API_BASE_URL=http://localhost:3000/api npm run dev
```

`apiFetch` always sends `credentials: "include"`. Authentication is the
server-issued HttpOnly session cookie; the frontend never stores a token in
`localStorage`. A 401 is exposed as `ApiError.status === 401` for the caller to
handle.

The dev proxy is a convenience, not a security boundary. With `VITE_API_BASE_URL`
pointing at another origin, the API's `WEB_ORIGIN` and cookie settings must allow
that origin. A cross-origin API on a different registrable domain will not send
the `SameSite=Lax` session cookie even with `credentials: "include"`; use a
same-site hostname or a proxy on the same origin. Cross-site cookie policy is
not part of these phases.

## Demo mode

Default dev and production use `VITE_DEMO_MODE=false`. From `web/`:

```sh
npm run dev:demo   # vite --mode demo, reads web/.env.demo
```

While demo mode is off:

- catalog/API failures render an empty or unavailable state instead of seed rows;
- anonymous watch playback and production room playback show gates instead of
  `DEMO_HLS` / `DEMO_MP4`;
- `/manage` requires an admin session and never shows mock tasks or feeds;
- seeded library/progress, mock comments, and mock danmaku are not loaded.

## Errors

Non-2xx responses become `ApiError` with:

- `status` — HTTP status;
- `message` — the server `message` (string or joined validation messages), or a
  generic fallback;
- `details` — the parsed response body.

Callers decide whether to show a toast, render an empty/error state, or redirect
to login. Demo data is only available when `VITE_DEMO_MODE=true`. Do not render
raw error bodies as HTML.

## Phase 1 · catalog read path

Status: the browse list, unified top-nav shell, global search, anime detail,
home page, room anime lookups, and watch-page anime/episode metadata load API
data. `CatalogProvider` starts empty in production, requests the API, and shows
an unavailable banner on failure. Demo mode keeps the seed as the initial and
fallback source. Playback source comes from the playback API when authenticated.
`/manage` uses the admin API for tasks/feeds/stats when an admin is signed in;
non-demo mode never shows mock data.

Implemented:

1. `CatalogProvider` renders the seed first only in demo mode. In production it
   starts empty, requests `/api/anime?pageSize=48&sort=popularity` with a
   5-second timeout, and shows an unavailable banner instead of seed rows.
2. `mapCatalogItems` adapts `ApiAnimeSummary` to the existing `Anime` view
   model. The API is authoritative for title, year, season, status, episode
   counts, rating, rank, votes, weekday, studio, genres, `coverPath`, and the
   nullable `bannerCoverPath` (native-resolution banner derivative; cards keep
   using `coverPath`, the homepage banner falls back when it is absent, and the
   index banner randomly picks items that have `bannerCoverPath`, skipping
   missing ones); the optional seed supplies demo-only fields when demo mode is
   enabled.
3. The watch page requests `/api/anime/:slug` and replaces the metadata and
   episode list with the response; a failed detail request does not fall back to
   a seed entry in production. The old `/anime/:slug` route redirects to the
   watch page and `/browse` redirects to `/index`; the detail page was removed.
4. The index page and admin views show a small `API 数据` / `演示数据` /
   `目录不可用` indicator, so fallback content is never presented as live data.
5. `refresh()` is exposed on the catalog context so the review import flow can
   reload the catalog after a new Bangumi subject is imported.
6. `GET /api/anime/updates?cursor=&limit=` is public and read-only. It lists
   `READY` media sources with a playable `hlsPath` or `directPath` whose anime
   is `AIRING`, grouped by anime and Asia/Shanghai (UTC+8) calendar day of
   `MediaSource.readyAt`: one item per anime per day carrying the latest
   episode that became ready that day (`更新至第 N 话`) and the day's latest
   `readyAt`. Each item is `{ anime: { id, slug, titleCn, titleJa, titleRomaji,
coverPath, bannerCoverPath, year, season, totalEpisodes, airedEpisodes },
episode: { id, animeId, number, title, titleJa, durationSec }, day, readyAt }`
   with `{ items, nextCursor }` keyset pagination (`limit` 1–50, default 20;
   malformed cursor 400). `readyAt` is recorded on the first playable
   publication and preserved across retries. `/activity` renders the update
   feed as a single-column card stream (`YYYY年M月D日 · 更新了`, wide
   `bannerCover` fallback `cover` card, `更新至第 N 话`, no social counts) and
   the header `动态` tool opens a hover/focus preview panel of the latest six
   updates. Demo mode (`VITE_DEMO_MODE=true`) synthesizes an isolated demo-only
   feed from the local seed catalog instead of calling the API.

Remaining:

1. Add pagination or a cursor for catalogs larger than 48 items.
2. Add a dedicated full-library query for review binding when the catalog grows
   beyond the first page.
3. Keep verifying the Caddy `forward_auth` and media auth in deployment.
4. Catalog summaries have no play-count or update-timestamp fields; the index
   sort bar approximates 播放数量 with votes and 更新时间 with weekday schedule,
   and falls back from popularity to votes when tags lack popularity.

## Phase 2 · auth, library, and progress

Status: the login/register page, session-aware shell, library-status sync, and
latest server progress mapping are implemented. `LibraryContext` maps
`latestProgress` from `/api/library`; authenticated progress is written through
to `/api/progress` and `GET /api/playback/*` ready responses include the current
user's saved progress for the requested episode, which the watch page uses to
resume followed or unfollowed episodes after reload/login. `GET
/api/progress/history` adds the read-only cursor-paginated progress history
list; playback remains episode-scoped for resume.

Implemented:

- `/login` offers login and, when `GET /api/auth/config` enables registration,
  invite-code registration. In local mode it hides the registration entry/tab/copy
  and the API rejects registration/invites/change-password with 403. It validates
  the same username/password rules as the API and shows server errors inline.
- `AuthProvider` bootstraps `GET /api/auth/me` with a 5-second timeout, exposes
  `loading`/`authenticated`/`anonymous`/`unavailable`, and treats non-JSON or
  unreachable responses as unavailable instead of an authenticated user.
- The shell shows the current user, role, a login link when anonymous, and a
  logout action when authenticated. Logout clears local state even if the
  server request fails.
- `LibraryContext` fetches `/api/library` when authenticated, maps server
  entries to the existing view model, maps each entry's `latestProgress`, and
  sends follow/unfollow/status changes through the API with optimistic updates
  and a reload rollback. Watching an unfollowed anime saves progress only
  (`WatchProgress`); it never creates a library entry, and accepted progress on
  an existing `WISH` entry promotes it to `WATCHING` via server-side outbox
  semantics. Playback ready responses carry the current user's episode progress
  so `/watch` can resume unfollowed progress after reload. Logout restores the
  untouched pre-login local demo cache; anonymous/offline sessions keep using it.
- `/library` keeps the 在看/想看/已看完 list and its tabs, but no longer renders
  the “我的收藏” heading. An unfollowed card stays in the current tab until a tab
  switch, navigation away, or page reload; a local/server source change clears it.
- The `/watch` anime card replaces the follow button with a three-position
  library status slider (`未追番 / 追番中 / 已看完`): missing entry → 未追番,
  `WATCHING`/`WISH` → 追番中, `DONE` → 已看完. Selecting a position calls the
  existing `toggleFollow` (remove) or `setStatus` (`watching`/`done`) path with a
  toast; `WISH` is normalized to `WATCHING` only when 追番中 is explicitly
  selected, and clicking the active position is otherwise a no-op. The control
  is always available and reversible, changes only `LibraryEntry.status` (never
  per-episode progress), works with authenticated and Demo/anonymous local
  state, and uses an ARIA radiogroup with roving tabindex and arrow/Home/End
  keys.
- API anime IDs are resolved from the loaded catalog or the library response;
  a missing ID falls back to `GET /api/anime/:slug` before a follow/status write.
- `GET /api/progress/history?q=&cursor=&limit=` is session-protected and
  read-only, returning `{ items, nextCursor }` with **one item per anime**:
  the anime's most recently updated `WatchProgress` row (the last watched
  episode, even if it is a rewatch) across followed and unfollowed anime. Items
  are ordered by that row's `updatedAt` desc (tie-break `animeId` desc) and each
  item is the existing progress view for that episode plus `anime: { id, slug,
titleCn, titleJa, titleRomaji, coverPath, bannerCoverPath }`. `q` matches
  anime `titleCn` / `titleJa` / `titleRomaji` case-insensitively (not episode
  titles), `limit` is 1–50 (default 20), and an opaque keyset cursor
  (`updatedAt`, `animeId`) returns the next page; malformed cursors return 400.
  There are no delete/clear endpoints: history is read-only and shares
  `WatchProgress` with resume.
- `/history` renders the read-only watch history (day-grouped responsive cards
  with banner-cover thumbnails, progress bar, `已看完` / seen-time badge, and
  cursor load-more), collapsing each anime to its last watched episode, for both
  server sessions and anonymous/Demo local progress (local progress is grouped
  by anime slug), with title search (`q` server-side, client-side locally). The
  header `历史` tool (formerly `观看历史`) opens a hover/focus preview panel of
  the latest six anime and links to `/history`; the same local fallback applies
  without a session.
- `apiFetch` rejects successful responses that are not JSON, so a misconfigured
  proxy cannot turn the SPA fallback into a fake API payload.

Remaining:

1. Redirect protected pages to `/login?from=...` when the session is
   anonymous/unavailable, without blocking public catalog browsing.
2. Handle session revocation from another tab by refreshing `GET /api/auth/me`
   on focus; library reads already refresh auth after a 401.

## Phase 3 · playback, rooms, and admin

Status: the watch page requests anime/episode metadata and the backend playback
source when authenticated. Ready media uses the API HLS URL; legacy direct
MP4 rows remain playable until the one-time HLS backfill. Anonymous, processing,
failed, or unavailable playback shows a login/source gate instead
of a sample stream. Production rooms now join through `/api/rooms`, load the
real playback source, and synchronize through `/socket.io` namespace `/rooms`;
demo mode restores the BroadcastChannel/sample-stream fallback.
Progress is still local-first but is written through to `/api/progress` with the
episode ID and `clientUpdatedAt` when API playback is active. Playback ready
responses include the current user's `progress` for the requested episode so
the watch page can restore progress after reload/login. `/manage` reads
admin tasks, feeds, and stats; create-magnet, retry, confirm, RSS sync, feed
edit/delete, review bind/ignore, and Bangumi search/import are wired. Cover art
under `/media/covers/*` is public; playback media remains session-guarded. The
bundled web edge Caddyfile serves `/media/*` directly until `forward_auth` is
enabled, so it remains private-network-only; local loopback HTTP smoke is
verified, while Caddy/TLS and `forward_auth` are unverified.

Implemented:

- `GET /api/playback/anime/:slug/episodes/:number` with an 8-second timeout;
  401 refreshes the session; ready requires an HLS or legacy direct URL.
- API HLS or legacy direct source and playback height feed the player source label. The
  player is not mounted until a real source exists, so production never flashes
  `DEMO_HLS`.
- Anonymous sessions see a login gate with a `from` redirect; processing,
  failed, and unavailable states show an explicit source gate with retry.
- Progress writes are throttled to 15 seconds and forced on pause/seek/ended;
  failures do not break local playback. `GET /api/playback/episodes/:id` and
  `GET /api/playback/anime/:slug/episodes/:number` return `progress` (or null)
  from the current user's `WatchProgress`; progress writes on unfollowed anime
  never auto-create a library entry.
- `/api/rooms` list/create/join/messages feed the rooms page and room page;
  the production room player uses `/api/playback/episodes/:id`. `useRoomSocketSync`
  joins `/socket.io` namespace `/rooms`, applies server snapshots, sends host
  heartbeats every 2.2 seconds, hard-seeks guests past 0.8 seconds of drift, and
  merges chat/presence. Guests are locked out of play/pause/seek/speed but keep
  volume, subtitles, PiP, and fullscreen.
- Host/co-host episode switching uses Socket.IO `room:episode { episodeId, version }`;
  the server validates the open room, host/co-host role, and same-anime target,
  resets `currentTime` to 0 and sets `playing` to true, increments `version`, and
  broadcasts `room:episode { room, state, serverNow }` to all members. Guests get
  the toast `只有房主或联合主持可以切换集数`; version conflicts reuse rejoin/snapshot
  refresh. Every same-anime episode in the room episode list is clickable (unaired
  or unavailable targets show the existing waiting/error gate); switching keeps
  `/rooms/:id`, room name, membership, and chat intact, refetches
  `/api/playback/episodes/:id`, and auto-plays the new episode for all members.
  Socket.IO
  payloads stay hand-written outside OpenAPI. Room controller permission is
  derived from the REST snapshot (`room.hostId === user.id` or member role
  `CO_HOST`) so the host is not misclassified as a guest while Socket.IO is
  still connecting; Socket.IO load/connection failures surface as a connection
  error instead of a guest denial. Demo mode mirrors switching through
  BroadcastChannel and local episode persistence, and releases the host lock on
  `pagehide`.
- `/manage` uses `/api/admin/tasks`, `/api/admin/feeds`, `/api/admin/stats`, and
  `/api/admin/rss/items` when an admin is signed in; tasks poll every 10 seconds.
  Create magnet, start/pause/resume, retry, delete, confirm match, RSS sync, feed
  edit/delete, and review bind/ignore call the API. Non-admin sessions see an
  access gate; demo mode restores the mock queue.
- During `QUEUED` / `DOWNLOADING` / `SEEDING`, the API overlays a short-lived
  qBittorrent snapshot: `downloadState`, `downloadProgress`,
  `downloadSpeedBps`, `downloadEtaSec`, `torrentState`, and `downloadStale`.
  The UI renders 下载中 / 等待下载 / 下载阻塞 / 已暂停 / 做种中 / 校验中 from
  that state and uses `downloadProgress` for the bar; if `downloadStale` is
  true it falls back to the DB progress. `downloads` in the task list drives the
  download status bar.
- All tasks expose a delete control. Deleting calls qBittorrent first with
  `deleteFiles=false`; a qB failure keeps the task and returns an error, while
  a missing torrent is treated as already removed. The API cancels the matching
  acquire/transcode jobs before deleting the row, and marks linked `RssItem`
  rows `IGNORED` so the next RSS sync cannot recreate the download.
- The task queue is split into 未完成 and 已入库 views. `SEEDING` and `READY`
  tasks count as ingested; every other pipeline state, including `FAILED` and
  `NEEDS_REVIEW`, stays in the unfinished view. A segmented control shows both
  counts and defaults to the unfinished view so completed rows do not crowd the
  active queue.
- Each task view is paginated on the frontend at 10 tasks per page over the
  loaded window (refresh still reads at most 20 × 100 tasks). Page state is
  component state, not URL state; switching tabs resets the page to 1; the
  numbered controls match `/index` and hide when there is at most one page.
  Polling keeps the current page and clamps to the last valid page when the
  loaded view shrinks.
- `/manage` also has an opt-in batch selection mode. Selection is scoped to the
  current page: switching pages or views clears it, and each poll prunes tasks
  that left the current page. The toolbar exposes only applicable actions from
  `pause` / `resume` / `start` / `retry` / `delete`; only delete asks for
  confirmation. `全选当前页` selects only the current page; a single request
  (at most 10 ids) goes to `POST /api/admin/tasks/batch`; partial failures stay
  selected and are listed in a result modal. The API returns HTTP 200 with
  per-task results, not a single all-or-nothing status. See
  [architecture/task-batch-actions.md](./architecture/task-batch-actions.md).
- `/manage` also polls `GET /api/admin/system/status` for worker heartbeat,
  queue counts, database/Redis latency, timed-out tasks, and downloads with no
  progress. Tasks below 5% progress are marked `STALLED:` after 30 minutes with
  no seeds or 60 minutes without progress; tasks carry `TIMEOUT:` or `STALLED:`
  prefixes and render dedicated badges. Paused tasks are marked from the
  qBittorrent stopped state and show a resume control.
- Text subtitle streams and matching sidecar files are converted to WebVTT and
  returned in the playback `subtitles` array. Embedded PGS streams are extracted
  losslessly as `.sup` sidecars and returned with `format: 'pgs'`; `VideoPlayer`
  keeps WebVTT tracks on native `<track>` elements and renders a selected PGS
  track through `PgsSubtitleLayer` (libpgs canvas overlay + worker) synchronized
  with play/pause/seek/rate, including the temporary 2× boost. PGS load/decode
  errors show an in-player `PGS 字幕加载失败` status; client failures do not
  rewrite server state. The player menu can turn subtitles off or pick a track;
  the default order is simplified internal, simplified external, traditional
  internal, traditional external. ASS effects are simplified to plain WebVTT;
  VobSub/DVB-SUB bitmap subtitles are ignored; no OCR or burn-in is performed.
  PGS canvas overlays are not captured by native PiP and may be unavailable in
  iPhone native video fullscreen.

Remaining:

1. Generate trickplay thumbnails; text subtitle tracks, PGS client rendering,
   and the player menu are implemented, but ASS positioning/effects, PGS OCR/
   text search, and VobSub/DVB-SUB bitmap subtitles are not.
2. Verify room sync and episode switching across real devices and API rooms, and
   add host transfer/co-host UI; multi-tab Chromium verification currently covers
   Demo play, pause, seek, episode switching, late join, chat, guest lock, and
   presence; live API room episode switching remains unverified.
3. Add per-anime group/resolution preferences and batch torrent splitting.
4. Let an operator pick a different anime for a low-confidence task; confirm
   currently uses the task's tentative `animeId`/`matchedEpisode`.
5. Verify the Caddy `forward_auth`, TLS, and live deployment in the target
   environment; media auth is verified locally.

## Phase 4 · RSS auto-import

Implemented:

- `POST /api/admin/feeds/sync` returns `202 { jobId, status }`; the manage page
  polls `GET /api/admin/jobs/:id` and reports the completed summary.
- Feeds can be paused/resumed from the list.
- Aggregate feeds parse each release title, resolve local aliases/catalog
  entries, search Bangumi, auto-import high-confidence subjects, create
  provisional episodes when Bangumi is behind, and create tasks pre-bound with
  `matchSource=RSS_BOUND`.
- The worker trusts an RSS binding after download and skips heuristic
  re-identification.
- HTTP `.torrent` enclosures are fetched by the backend (proxy-aware, size
  capped) and uploaded to qBittorrent, so the downloader does not need access
  to Mikan.
- `GET /api/admin/rss/items` exposes per-item parse/match state; the manage page
  shows a review list with anime selection, episode override, a “remember
  offset” checkbox, bind, and ignore. Out-of-range automatic releases stop here
  instead of creating a provisional episode.
- `POST /api/admin/rss/items/:id/bind` creates or updates the download task and
  marks the item `TASK_CREATED`; the optional `rememberOffset` flag stores
  `targetEpisode - sourceEpisode` on the selected anime and adds the release
  title aliases, so later releases use the same mapping. The offset must be
  zero or negative and may be fractional. `DELETE /api/admin/rss/items/:id`
  ignores an item that has no task yet.
- Task review (`POST /api/admin/tasks/:id/confirm`) now exposes editable target
  anime and episode fields in the manage page and creates a missing episode when
  the target is inside the season range.
- Review rows can search Bangumi and import a missing subject inline. The
  import calls `POST /api/admin/catalog/bangumi/import`, refreshes the catalog,
  and preselects the imported anime for binding.
- Feed rows support edit/delete with a confirmation dialog; the edit form covers
  name, URL, kind, anime binding, auto-import, offset, and active state.
- Feed URLs with a `token` query parameter are masked in the UI.

Remaining:

- Per-anime group/resolution preferences.
- Batch torrent splitting, OVA/SP modeling, and advanced review filtering.
- Bangumi import currently runs inside the HTTP request. The episodes endpoint
  can take up to the configured `BANGUMI_TIMEOUT_MS` (default 120s); move it to
  a job if the deployment's upstream latency stays high.
- The review anime picker lists the first catalog page (48 items); add a
  paginated/full-library lookup for larger catalogs.

## Bangumi account linking (Phase 3 feature)

Status: the existing account menu integrates the Bangumi account-linking API
without adding a page route; backend fake-client and PG/Redis tests cover the
contract including the Phase 5 outbox worker/sweeper. Basic live OAuth
binding/refresh and v0 write verification was recorded on 2027-01-01 with
remaining browser/error/scope/rate-limit boundaries in
[architecture/bangumi-sync-verification.md](architecture/bangumi-sync-verification.md).

Implemented:

- `web/src/api/bangumi.ts` calls `POST /api/auth/bangumi/start`,
  `GET /api/auth/bangumi/status`, `POST /api/auth/bangumi/unbind`, and
  `POST /api/auth/bangumi/retry` through `apiFetch`; generated types are
  re-exported in `web/src/api/types.ts`.
- `BangumiAccountSection` renders inside the authenticated account menu and
  lazily fetches status when the menu opens (no polling; abort on close). It
  hides the block when `enabled` is false, shows an inline status error with a
  retry action, and uses full labels: `绑定 Bangumi 账号`,
  `重新授权 Bangumi 账号`, `解绑 Bangumi 账号`, and `重试同步`.
- Unlinked users see binding; `ACTIVE` users see username, last sync
  (`未同步` when null), pending/failed counts, last error, retry (enabled only
  when `failedCount > 0`), and unbind. `NEEDS_REAUTH` shows a warning,
  reauthorize primary action, secondary unbind action, and no retry.
- Binding/reauthorization calls `POST /start` with the current
  `pathname + search + hash` as `returnTo`, validates that the returned URL is
  HTTPS (or localhost HTTP), then navigates via `location.assign`. Unbind uses
  an in-menu two-step confirmation that states unsynced events are deleted and
  remote Bangumi data is not rolled back; retry toasts the `requeued` count and
  refreshes status.
- `BangumiCallbackNotice` runs at app level inside the router and toast provider:
  it maps fixed callback query values (`bangumi=linked|reauth` and
  `bangumi=error&bangumiError=state|session|disabled|denied|provider|conflict|exchange|save`)
  to Chinese toasts, then removes only `bangumi`/`bangumiError` while preserving
  other query parameters and hash via router replace.

Limits:

- Tokens and OAuth codes never enter frontend storage or URLs; the browser only
  receives result query parameters.
- Retry/reauthorization reset DB state and best-effort enqueue reset `FAILED`
  plus existing `PENDING` rows for the Phase 5 worker; delivery ordering,
  token refresh, backoff/stale recovery and visible failures are covered by
  backend tests. Basic live OAuth refresh/v0 write verification is recorded,
  but full browser authorization error/reauth/unbind UI flows and remaining
  live boundaries in [architecture/bangumi-sync-verification.md](architecture/bangumi-sync-verification.md)
  remain unverified.

## Non-goals and limits

- No generated fetch client; the thin `apiFetch` wrapper remains. Types are
  generated from OpenAPI, but request/response bodies are not validated at
  runtime.
- No offline cache or background sync in these phases.
- No CSRF token: the session cookie is HttpOnly and SameSite=Lax, and mutating
  requests are same-origin JSON. A future cross-site deployment must revisit
  this.
- The client is a thin transport. It does not schema-validate every payload;
  `AuthContext` additionally shape-checks the session user. A malformed API
  response elsewhere is a contract bug to fix at the boundary.
