# Coverage baseline

> Date: 2026-12-15
> Provider: `@vitest/coverage-v8@5.1.2` (V8)
> Vitest: `5.1.2`

These are the first measured coverage values for the repository. They are a
baseline, not a target. No CI threshold is enforced yet.

## Scope

### Server unit

```sh
cd server
npm run test:coverage
```

- Include: `server/src/**/*.ts`
- Exclude: `*.spec.ts`, `*.test.ts`, `*.d.ts`
- Report: `server/coverage/unit`
- Tests: 557 unit tests

| Metric     | Coverage |
| ---------- | -------- |
| Statements | 74.44%   |
| Branches   | 67.32%   |
| Functions  | 71.09%   |
| Lines      | 77.11%   |

### Server integration

```sh
cd server
npm run test:integration:coverage
```

- Include/exclude: same as server unit
- Report: `server/coverage/integration`
- Tests: 18 PostgreSQL/Redis integration tests

| Metric     | Coverage |
| ---------- | -------- |
| Statements | 11.94%   |
| Branches   | 4.47%    |
| Functions  | 10.26%   |
| Lines      | 13.17%   |

Unit and integration coverage are intentionally reported separately. They are
not merged yet, so neither number represents the combined server coverage.

### Web

```sh
cd web
npm run test:coverage
```

- Include: `web/src/**/*.{ts,tsx}`
- Exclude: tests, `src/test/**`, `src/api/schema.d.ts`, `src/vite-env.d.ts`
- Report: `web/coverage`
- Tests: 95 Vitest tests

| Metric     | Coverage |
| ---------- | -------- |
| Statements | 33.61%   |
| Branches   | 35.74%   |
| Functions  | 32.03%   |
| Lines      | 35.14%   |

## CI artifacts

The existing Server and Web jobs run coverage instead of plain `npm test`:

- `server-coverage-unit`
- `server-coverage-integration`
- `web-coverage`

Each artifact contains `text`, `json-summary`, `lcov`, and `html` reports.
Artifacts upload even when tests fail, when files exist. No coverage-specific
required check is added; the existing Server and Web checks remain the gate.

## Interpretation

The web baseline is low because the current suite focuses on data mapping,
contexts, and selected page behavior. `RoomPage`, `RoomsPage`, socket sync,
and large parts of `ManagePage` are not covered yet. That is a known gap, not a
reason to exclude those files from the denominator.

The server unit baseline is higher because the suite covers most services.
Integration coverage is narrower by design: the 18 tests exercise selected
PostgreSQL/Redis flows.

## Next steps

1. Keep these numbers stable and compare CI artifacts across changes.
2. Set global floors near the baseline after a few stable runs.
3. Add per-file floors for core modules: release parser, acquisitions,
   playback, auth, library, and transcode orchestration.
4. Add ratchet updates only through explicit changes.
5. Add PR diff coverage after the global baseline is stable.
6. Consider merging server unit and integration coverage once the report
   tooling is chosen; do not average the two current percentages.

Do not chase 100%. Coverage indicates which code was executed, not whether the
assertions are meaningful.
