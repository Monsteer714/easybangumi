# Codecov

> Status: configuration and upload steps are in the repository. The Codecov
> GitHub App must be installed for `Monsteer714/easybangumi`, and Codecov status
> names must be verified on a real PR before they become required checks.

## Architecture

```text
Server job
  unit coverage        -> lcov -> Codecov flag: server-unit
  integration coverage -> lcov -> Codecov flag: server-integration
  raw reports kept as GitHub artifacts

Web job
  web coverage         -> lcov -> Codecov flag: web
  raw reports kept as GitHub artifacts

Codecov
  - merges uploads for the same commit
  - project status: overall coverage
  - component server: server/src/** (unit + integration merged)
  - component web: web/src/**
  - patch status: PR changed lines
  - flags: diagnostic views for unit/integration/web
```

Raw coverage artifacts remain the source of truth for local/debug inspection.
Codecov adds automated merging, PR comments, and diff coverage; it does not
replace the Vitest thresholds enforced inside the test commands.

## Flags

| Upload                                  | Flag                 |
| --------------------------------------- | -------------------- |
| `server/coverage/unit/lcov.info`        | `server-unit`        |
| `server/coverage/integration/lcov.info` | `server-integration` |
| `web/coverage/lcov.info`                | `web`                |

`carryforward` is `false` for all flags because every CI run uploads all three
reports. Enable it only if CI later starts running affected/partial suites.

## Status policy

- `project`: `target: auto`, `threshold: 0%`.
- `component server` / `component web`: `target: auto`, `threshold: 0%`.
- `patch`: `target: 80%`, `threshold: 0%`, `only_pulls: true`.

The project/component checks compare with the base commit; Codecov merges
server unit and integration reports for the server component. Do not set a
project status per `server-unit` or `server-integration` flag: each flag alone
legitimately has low coverage.

## Authentication

The repository is public, so CI uses Codecov OIDC:

- Job-level `permissions: contents: read` + `id-token: write`.
- `codecov/codecov-action@v7` with `use_oidc: true`.
- No long-lived `CODECOV_TOKEN` secret is stored.
- Fork pull requests cannot obtain OIDC tokens; Codecov's public-repository
  tokenless flow handles forks. If the repository becomes private, revisit
  Codecov's token/OIDC requirements and pricing.

Upload settings:

- `disable_search: true` so only the explicit `lcov.info` file is uploaded.
- `fail_ci_if_error: false` so an upload outage does not fail the test job;
  required Codecov statuses, when enabled, remain the coverage gate.
- Raw artifacts continue to upload even when tests fail (`if: always()`).

## Rollout

1. Install/authorize the Codecov GitHub App for the repository.
2. Merge the repository configuration and open a test PR.
3. Confirm the three flags, merged server component, project status, and patch
   status names and values.
4. Add the desired Codecov checks (patch and component/project statuses) to
   `main` branch protection only after verification.
5. Keep the existing Server, Web, and Quality required checks unchanged.

## Limits

- Codecov is a third-party service; raw artifacts remain available if it is
  unavailable.
- Codecov coverage is execution coverage, not proof of assertion quality.
- Server integration coverage is not gated by itself; it contributes to the
  merged server component.
