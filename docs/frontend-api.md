# Frontend API integration

The `web/` app wires catalog list/detail, login/session, library status, and
playback sources to the NestJS API with demo fallback. Playback progress stays
local-first with API write-through, and rooms still use `BroadcastChannel`. This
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
that origin.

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
home page, and room cards load API data with the seed as instant/fallback
source. The watch page still resolves anime metadata from the seed, but its
media source comes from the playback API when authenticated. `/manage` uses the
admin API for tasks/feeds/stats when an admin is signed in (phase 3) and stays
seed-backed in the demo fallback.

Implemented:

1. `CatalogProvider` renders the seed first, then requests
   `/api/anime?pageSize=48&sort=popularity` with a 5-second timeout. On failure
   it keeps the seed and leaves the source as demo.
2. `mapCatalogItems` adapts `ApiAnimeSummary` to the existing `Anime` view
   model. The API is authoritative for title, year, season, status, episode
   counts, rating, rank, votes, weekday, studio, and genres; the seed supplies
   demo-only fields (`synopsis`, `episodes`, `accent`, `popularity`).
3. The detail page requests `/api/anime/:slug` and replaces the synopsis and
   episode list with the response; a failed request keeps the seed view.
4. Browse, search, and detail show a small `API 数据` / `演示数据` indicator, so
   fallback content is never presented as live data.

Remaining:

1. Move watch-page anime/episode metadata to the detail API; the playback source
   is already API-backed.
2. Keep covers on the local `/covers/` path until media auth and login are
   wired; API `coverPath` values point at the session-guarded `/media/` mount.
3. Add pagination or a cursor for catalogs larger than 48 items.
4. Add the remaining `/manage` feed/task management forms and the candidate
   anime picker.

## Phase 2 · auth, library, and progress

Status: the login/register page, session-aware shell, and library-status sync
are implemented. Progress remains local-first, but API playback writes through
to `/api/progress`; there is no bulk progress read yet.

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
  entries to the existing view model, and sends follow/unfollow/status changes
  through the API with optimistic updates and a reload rollback. Logout restores
  the untouched pre-login local demo cache; anonymous/offline sessions keep
  using it.
- API anime IDs are resolved from the loaded catalog or the library response;
  a missing ID falls back to `GET /api/anime/:slug` before a follow/status write.
- `apiFetch` rejects successful responses that are not JSON, so a misconfigured
  proxy cannot turn the SPA fallback into a fake API payload.

Remaining:

1. Add a progress read contract (per-episode or per-anime) and sync
   `LibraryContext` progress instead of only the latest server progress.
2. Merge server progress into the local view after a progress read contract
   exists; API playback already sends `clientUpdatedAt`.
3. Redirect protected pages to `/login?from=...` when the session is
   anonymous/unavailable, without blocking public catalog browsing.
4. Handle session revocation from another tab by refreshing `GET /api/auth/me`
   on focus; library reads already refresh auth after a 401.

## Phase 3 · playback, rooms, and admin

Status: the watch page requests the backend playback source when authenticated.
Ready media uses the API HLS/direct URL; processing, failed, or unavailable
playback keeps the demo source and shows an explicit notice. Progress is still
local-first but is written through to `/api/progress` with the episode ID and
`clientUpdatedAt` when API playback is active. `/manage` reads admin tasks,
feeds, and stats; create-magnet, retry, confirm, and RSS sync are wired.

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

1. Render API subtitle tracks and trickplay thumbnails in the player.
2. Replace BroadcastChannel room sync with Socket.IO at `/socket.io`.
3. Add RSS create/edit/delete forms and task delete to `/manage`; current feed
   management is list + sync only.
4. Let an operator pick a different anime for a low-confidence task; confirm
   currently uses the task's tentative `animeId`/`matchedEpisode`.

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
