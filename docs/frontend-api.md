# Frontend API integration

The `web/` app still runs on the demo seed for library/progress and
`BroadcastChannel` for rooms. Catalog list/detail and the login/session UI are
wired to the NestJS API with fallback. This document records the incremental
integration plan and the phase contracts.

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

Status: the login/register page and session-aware shell are implemented. The
library and progress contexts still use `localStorage` until the next slice.

Implemented:

- `/login` offers login and invite-code registration, validates the same
  username/password rules as the API, and shows server errors inline.
- `AuthProvider` bootstraps `GET /api/auth/me` with a 5-second timeout, exposes
  `loading`/`authenticated`/`anonymous`/`unavailable`, and treats non-JSON or
  unreachable responses as unavailable instead of an authenticated user.
- The shell shows the current user, role, a login link when anonymous, and a
  logout action when authenticated. Logout clears local state even if the
  server request fails.
- `apiFetch` rejects successful responses that are not JSON, so a misconfigured
  proxy cannot turn the SPA fallback into a fake API payload.

Remaining:

1. Replace `LibraryContext` localStorage reads/writes with `/api/library` and
   `/api/progress` calls, keeping an explicit demo mode when the API is absent.
2. Send `clientUpdatedAt` on progress writes so stale tabs lose the conditional
   update.
3. Redirect protected pages to `/login?from=...` when the session is
   anonymous/unavailable, without blocking public catalog browsing.
4. Handle session revocation from another tab by refreshing `GET /api/auth/me`
   on focus or after a 401.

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
- The client is a thin transport. It does not schema-validate every payload;
  `AuthContext` additionally shape-checks the session user. A malformed API
  response elsewhere is a contract bug to fix at the boundary.
