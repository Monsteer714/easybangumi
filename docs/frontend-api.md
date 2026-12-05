# Frontend API integration

The `web/` app still runs on the demo seed, `localStorage`, and
`BroadcastChannel`. The NestJS API in `server/` is implemented but not wired to
these pages yet. This document records the incremental integration plan and the
phase 0 contract.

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
- Vite dev proxy for `/api` and `/socket.io`; production uses the same paths
  behind Caddy.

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

Status: the browse list, sidebar airing count, global search, and the anime
detail page load API data with the seed as instant/fallback source. The watch
page still uses the seed until playback auth is wired.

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

1. Fetch playback sources on the watch page after login/session support.
2. Keep covers on the local `/covers/` path until media auth and login are
   wired; API `coverPath` values point at the session-guarded `/media/` mount.
3. Add pagination or a cursor for catalogs larger than 48 items.
4. Replace the remaining mock catalog consumers (rooms/home/library) where the
   API shape differs.

## Phase 2 · auth, library, and progress

- Add login/register UI and a session bootstrap via `GET /api/auth/me`.
- Replace `LibraryContext` localStorage reads/writes with `/api/library` and
  `/api/progress` calls, keeping an explicit demo mode when the API is absent.
- Send `clientUpdatedAt` on progress writes so stale tabs lose the conditional
  update.
- Handle logout/revocation by clearing in-memory state; never persist cookies
  manually.

## Phase 3 · playback, rooms, and admin

- Replace demo HLS URLs with `/api/playback/anime/:slug/episodes/:number`.
- Replace BroadcastChannel room sync with Socket.IO at `/socket.io`.
- Replace `/manage` mock tasks and RSS feeds with `/api/admin/*`.

## Non-goals and limits

- No generated OpenAPI client; the controllers are the source of truth and the
  types are maintained beside the frontend modules.
- No offline cache or background sync in these phases.
- No CSRF token: the session cookie is HttpOnly and SameSite=Lax, and mutating
  requests are same-origin JSON. A future cross-site deployment must revisit
  this.
- The client is a thin transport. It does not validate response payloads at
  runtime; a malformed API response is a contract bug to fix at the boundary.
