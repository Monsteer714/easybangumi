# Runtime OpenAPI response contract (C3-3)

C3-3 verifies that key live API responses match the generated OpenAPI schema at runtime. Normative acceptance: [ci-roadmap.md](./ci-roadmap.md) Phase C3 / C3-3.

## Harness

`server/test/integration/openapi-contract.integration.spec.ts` runs inside the existing required `Server / contract, typecheck, test, build` job:

- Boots the real Nest/Fastify `AppModule` with real PostgreSQL and Redis (integration service containers), Fastify `inject`, global `/api` prefix, cookie plugin, and Prisma exception filter.
- Seeds real fixture rows and logs in through `POST /api/auth/login` to obtain a real session cookie; no controller/service mocking.
- Reads `docs/api/openapi.yaml` (OpenAPI 3.0.3), compiles the corresponding response schema with Ajv + `ajv-formats`, and validates actual response JSON. OpenAPI 3.0 `nullable: true` is normalized to JSON Schema nullability before compilation.
- A negative test mutates a valid response and asserts the validator throws, preventing a silently-passing schema check.

## Covered chains (representative responses)

- Health and auth: `GET /api/health`, `/api/auth/config`, `POST /api/auth/login`, `/api/auth/me`, `/api/auth/verify` (204).
- Catalog: `GET /api/anime`, `/api/anime/{slug}`, `/api/anime/{slug}/episodes`, `/api/anime/calendar`, `/api/anime/genres`.
- Library/progress: `GET /api/library`, `/api/library/continue`, `/api/library/stats`, `PUT /api/library/{animeId}`, `PUT /api/progress/{episodeId}`.
- Playback: `GET /api/playback/anime/{slug}/episodes/{number}` and `/api/playback/episodes/{episodeId}` (ready and processing shapes).
- Rooms: `POST /api/rooms`, `GET /api/rooms`, `GET /api/rooms/{id}`, `POST /api/rooms/{id}/join`, `POST/GET /api/rooms/{id}/messages`, `POST /api/rooms/{id}/leave`.
- Admin/observability/tasks: `GET /api/admin/tasks`, `GET/POST /api/admin/feeds`, `GET /api/admin/rss/items`, `POST /api/admin/rss/items/{id}/bind`, `GET /api/admin/stats`, `GET /api/admin/system/status`.

## Local run

Use a disposable `*_test` PostgreSQL database and dedicated Redis DB, as with other integration tests:

```sh
cd server
npm run prisma:deploy   # with DATABASE_URL pointing at the *_test database
npm run test:integration
```

`docs/api/openapi.yaml` drift remains covered by `npm run openapi:check`; C3-3 adds runtime response serialization validation on top of it.

## Limits

- Covers representative success responses across the listed domains, not every endpoint/error-body matrix, pagination edge case, or performance/concurrency behavior.
- External qBittorrent/Bangumi/ffmpeg behavior, public-beta workspace/private-media paths, staging/TLS, and Socket.IO events are out of scope.
- App boot uses Fastify `inject` (no TCP listener/proxy); network entry/Caddy behavior is covered by C3-4/C3-2/roadmap C5.
