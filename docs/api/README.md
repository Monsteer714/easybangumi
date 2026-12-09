# API contract

`openapi.yaml` is generated; do not edit it by hand.

```sh
# server/
npm run openapi:generate   # write docs/api/openapi.yaml
npm run openapi:check      # fail when the committed file is stale

# web/
npm run api:types          # regenerate web/src/api/schema.d.ts
npm run api:check          # fail when the committed schema is stale
```

Source files, split by domain:

- `server/contract/context.ts` — schema registration, `$ref` helpers, auth/error
  response constants.
- `server/contract/openapi.ts` — assembles the domain registrars into a document.
- `server/contract/schemas/common.ts` — `Wire<T>`, `responseSchema<T>()`, enums,
  error/queue/heartbeat schemas.
- `server/contract/schemas/<domain>.ts` — response/request schemas for auth,
  catalog, catalog-admin, library, playback, observability, acquisitions-tasks,
  acquisitions-rss, rooms, and health.
- `server/contract/routes/<domain>.ts` — path registration for the same domains.
- `server/contract/openapi.spec.ts` — controller-route coverage, `$ref`
  resolution, and representative payload parsing.
- `web/src/api/types.ts` — `Api*` aliases over the generated components plus
  Socket.IO event payloads.

Limits: HTTP only (Socket.IO is hand-written), and the generated shapes are not
yet validated against a live Postgres/Redis API. CI runs `openapi:check` and
`api:check` in `.github/workflows/ci.yml`; run the same commands locally after
changing any controller, DTO, service return shape, or contract schema.
