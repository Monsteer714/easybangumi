# Frontend API integration

The `web/` app wires catalog list/detail/watch metadata, home and room anime
reads, login/session, library status, playback sources, progress writes, and
admin task/feed reads to the NestJS API with demo fallback. Playback progress
stays local-first, merges the latest server progress from `/api/library`, and
writes through during API playback; rooms still use `BroadcastChannel`. Playback
of both direct MP4 and HLS sources, plus session-cookie enforcement on
`/media/*`, was verified locally in Chromium at desktop and mobile widths. This
document records the incremental integration plan and the phase contracts.

## Phase 0 · typed API client (this change)

- `web/src/api/client.ts` — one fetch wrapper with same-origin credentials,
  JSON encoding, query serialization, normalized `ApiError`, and empty-body
  handling.
- `web/src/api/types.ts` — response types matching the NestJS controllers.
- `web/src/api/catalog.ts` — public catalog reads.
- `web/src/api/auth.ts` — login, logout, register, and current user.
- `web/src/api/library.ts` — library entries, continue watching, stats, and
  progress writes.
- `web/src/api/playback.ts` — playback source responses.
- Vite dev proxy for `/api`, `/media`, and `/socket.io`; production uses the
  same paths behind Caddy.

Phase 0 does not change a page, route, or data shape. The modules are the
surface that phase 1 imports.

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

## Errors

Non-2xx responses become `ApiError` with:

- `status` — HTTP status;
- `message` — the server `message` (string or joined validation messages), or a
  generic fallback;
- `details` — the parsed response body.

Callers decide whether to show a toast, fall back to demo data, or redirect to
login. Do not render raw error bodies as HTML.

## Phase 1 · catalog read path

Status: the browse list, sidebar airing count, global search, anime detail,
home page, room anime lookups, and watch-page anime/episode metadata load API
data with the seed as instant/fallback source. Playback source comes from the
playback API when authenticated. `/manage` uses the admin API for
tasks/feeds/stats when an admin is signed in (phase 3) and stays seed-backed in
the demo fallback.

Implemented:

1. `CatalogProvider` renders the seed first, then requests
   `/api/anime?pageSize=48&sort=popularity` with a 5-second timeout. On failure
   it keeps the seed and leaves the source as demo.
2. `mapCatalogItems` adapts `ApiAnimeSummary` to the existing `Anime` view
   model. The API is authoritative for title, year, season, status, episode
   counts, rating, rank, votes, weekday, studio, and genres; the seed supplies
   demo-only fields (`synopsis`, `episodes`, `accent`, `popularity`).
3. The detail and watch pages request `/api/anime/:slug` and replace the
   metadata and episode list with the response; a failed request keeps the seed
   view.
4. Browse, search, and detail show a small `API 数据` / `演示数据` indicator, so
   fallback content is never presented as live data.

Remaining:

1. Keep covers on the local `/covers/` path until media auth and deployment are
   chosen and verified; API `coverPath` values point at the session-guarded
   `/media/` mount, and the bundled Caddy profile serves that mount without
   `forward_auth`.
2. Add pagination or a cursor for catalogs larger than 48 items.
3. Add the remaining `/manage` feed/task management forms and the candidate
   anime picker.

## Phase 2 · auth, library, and progress

Status: the login/register page, session-aware shell, library-status sync, and
latest server progress mapping are implemented. `LibraryContext` maps
`latestProgress` from `/api/library`; progress remains local-first with API
write-through. There is no full progress read endpoint: the API exposes only the
latest progress per anime through `/api/library` and `/api/library/continue`, so
per-episode history and complete cross-device sync are still missing.

Implemented:

- `/login` offers login and invite-code registration, validates the same
  username/password rules as the API, and shows server errors inline.
- `AuthProvider` bootstraps `GET /api/auth/me` with a 5-second timeout, exposes
  `loading`/`authenticated`/`anonymous`/`unavailable`, and treats non-JSON or
  unreachable responses as unavailable instead of an authenticated user.
- The shell shows the current user, role, a login link when anonymous, and a
  logout action when authenticated. Logout clears local state even if the
  server request fails.
- `LibraryContext` fetches `/api/library` when authenticated, maps server
  entries to the existing view model, maps each entry's `latestProgress`, and
  sends follow/unfollow/status changes through the API with optimistic updates
  and a reload rollback. Logout restores the untouched pre-login local demo
  cache; anonymous/offline sessions keep using it.
- API anime IDs are resolved from the loaded catalog or the library response;
  a missing ID falls back to `GET /api/anime/:slug` before a follow/status write.
- `apiFetch` rejects successful responses that are not JSON, so a misconfigured
  proxy cannot turn the SPA fallback into a fake API payload.

Remaining:

1. Add a per-episode progress read contract (or per-anime history) beyond the
   latest-per-anime `latestProgress` already mapped from `/api/library`, and
   merge it into `LibraryContext`.
2. Redirect protected pages to `/login?from=...` when the session is
   anonymous/unavailable, without blocking public catalog browsing.
3. Handle session revocation from another tab by refreshing `GET /api/auth/me`
   on focus; library reads already refresh auth after a 401.

## Phase 3 · playback, rooms, and admin

Status: the watch page requests anime/episode metadata and the backend playback
source when authenticated. Ready media uses the API HLS/direct URL; processing,
failed, or unavailable playback keeps the demo source and shows an explicit
notice. Progress is still local-first but is written through to `/api/progress`
with the episode ID and `clientUpdatedAt` when API playback is active. `/manage`
reads admin tasks, feeds, and stats; create-magnet, retry, confirm, and RSS sync
are wired. The API `/media` mount checks the session, but the bundled Caddy
profile serves it directly until `forward_auth` is enabled; that profile is
private-network-only and Caddy/TLS is unverified.

Implemented:

- `GET /api/playback/anime/:slug/episodes/:number` with an 8-second timeout;
  401 refreshes the session; ready requires an HLS or direct URL.
- API HLS/direct source and playback height feed the player source label; the
  demo HLS/MP4 remains the fallback.
- Progress writes are throttled to 15 seconds and forced on pause/seek/ended;
  failures do not break local playback.
- `/manage` uses `/api/admin/tasks`, `/api/admin/feeds`, and `/api/admin/stats`
  when an admin is signed in; tasks poll every 10 seconds. Create magnet, retry,
  confirm match, and RSS sync call the API. Anonymous/member sessions keep the
  demo queue.

Remaining:

1. Generate and render API subtitle tracks and trickplay thumbnails; the
   response fields exist, but the worker currently leaves them empty.
2. Replace BroadcastChannel room sync with the existing Socket.IO backend at
   `/socket.io` (namespace `/rooms`).
3. Add RSS edit/delete forms and per-feed/subscription preferences; create and
   sync are implemented.
4. Let an operator pick a different anime for a low-confidence task; confirm
   currently uses the task's tentative `animeId`/`matchedEpisode`.
5. Verify the Caddy `forward_auth` profile, TLS, and live deployment in the
   target environment; media auth is verified locally.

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
  shows a review list with anime selection, episode override, bind, and ignore.
- `POST /api/admin/rss/items/:id/bind` creates or updates the download task and
  marks the item `TASK_CREATED`; `DELETE /api/admin/rss/items/:id` ignores an
  item that has no task yet.
- Feed URLs with a `token` query parameter are masked in the UI.

Remaining:

- Bangumi search/import UI for a review item whose anime is not in the local
  catalog yet.
- Edit/delete feed forms and per-anime group/resolution preferences.
- Batch torrent splitting, OVA/SP modeling, and advanced review filtering.

## Non-goals and limits

- No generated OpenAPI client; the controllers are the source of truth and the
  types are maintained beside the frontend modules.
- No offline cache or background sync in these phases.
- No CSRF token: the session cookie is HttpOnly and SameSite=Lax, and mutating
  requests are same-origin JSON. A future cross-site deployment must revisit
  this.
- The client is a thin transport. It does not schema-validate every payload;
  `AuthContext` additionally shape-checks the session user. A malformed API
  response elsewhere is a contract bug to fix at the boundary.
