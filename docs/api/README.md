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

Source files:

- `server/contract/schemas.ts` — Zod response/request schemas. Each response
  schema is checked against the serialized service return type at compile time.
- `server/contract/openapi.ts` — path registry, auth scheme, and document
  metadata.
- `server/contract/openapi.spec.ts` — controller-route coverage, `$ref`
  resolution, and representative payload parsing.
- `web/src/api/types.ts` — `Api*` aliases over the generated components plus
  Socket.IO event payloads.

Limits: HTTP only (Socket.IO is hand-written), and the generated shapes are not
yet validated against a live Postgres/Redis API. Run `openapi:check` and
`api:check` after changing any controller, DTO, service return shape, or contract
schema.
