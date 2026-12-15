# Coverage baseline

> Date: 2026-12-15
> Provider: `@vitest/coverage-v8@5.1.2` (V8)
> Vitest: `5.1.2`

These are the first measured coverage values for the repository. They are a
baseline, not a target. Vitest thresholds guard against regression. Codecov
merges server unit + integration reports and enforces the PR patch check;
Codecov project/component status checks require Codecov Pro.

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

## Enforced thresholds

Server unit (`server/vitest.config.mts`):

- Global: statements 70, branches 65, functions 70, lines 75
- Per-file:
  - `src/acquisitions/identify.service.ts`: lines 95, branches 80
  - `src/acquisitions/release/parser.ts`: lines 85, branches 75
  - `src/playback/playback.service.ts`: lines 95, branches 85
  - `src/library/library.service.ts`: lines 100, branches 85
  - `src/media/subtitles.ts`: lines 95, branches 85
  - `src/media/probe.ts`: lines 95, branches 80
  - `src/worker/pipeline.service.ts`: lines 85, branches 75

Web (`web/vitest.config.ts`):

- Global: statements 30, branches 35, functions 30, lines 35
- Per-file:
  - `src/pages/BrowsePage.tsx`: lines 95, branches 80
  - `src/pages/HomePage.tsx`: lines 90, branches 60
  - `src/pages/LoginPage.tsx`: lines 85, branches 60
  - `src/pages/WatchPage.tsx`: lines 75, branches 65
  - `src/pages/AnimePage.tsx`: lines 65, branches 50
  - `src/pages/LibraryPage.tsx`: lines 75, branches 65
  - `src/pages/ManagePage.tsx`: lines 50, branches 50

Server integration stays report-only; no separate threshold is enforced.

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
2. Raise thresholds only through explicit ratchet changes.
3. Keep server integration report-only; Codecov merges it into the server
   component for visibility.
4. Codecov enforces the required `codecov/patch` PR check. Project/component
   status checks are configured but require Codecov Pro; keep Vitest floors as
   the project/component regression gate unless the plan changes.
5. Do not average the two current percentages; use the merged Codecov server
   component when comparing server coverage.

Do not chase 100%. Coverage indicates which code was executed, not whether the
assertions are meaningful.
