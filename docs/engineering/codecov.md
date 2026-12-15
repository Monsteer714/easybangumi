# Codecov

> Status: the Codecov GitHub App is installed and CI uploads all three coverage
> flags. `codecov/patch` is verified and required on `main`. The current
> Codecov Developer plan does not include Project Coverage, so the configured
> `codecov/project` and component project statuses are not emitted. Vitest
> thresholds in required CI remain the project/component regression gate.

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
  - flags: diagnostic views for server-unit, server-integration, web
  - component server: server/src/** (unit + integration merged)
  - component web: web/src/**
  - patch status: PR changed lines -> required `codecov/patch` check
  - project and component project statuses: configured, Pro plan required
```

Raw coverage artifacts remain the source of truth for local/debug inspection.
Codecov adds automated merging, flags, components, PR comments, and diff
coverage; it does not replace the Vitest thresholds enforced inside the test
commands.

## Flags

| Upload                                  | Flag                 |
| --------------------------------------- | -------------------- |
| `server/coverage/unit/lcov.info`        | `server-unit`        |
| `server/coverage/integration/lcov.info` | `server-integration` |
| `web/coverage/lcov.info`                | `web`                |

`carryforward` is `false` for all flags because every CI run uploads all three
reports. Enable it only if CI later starts running affected/partial suites.

## Status policy

- `patch`: `target: 80%`, `threshold: 0%`, `only_pulls: true`. Emitted as the
  GitHub check `codecov/patch` (Codecov app) and required on `main`.
- `project`: `target: auto`, `threshold: 0%`. Configured in `codecov.yml` for a
  future Codecov Pro plan; not emitted on the current Developer plan.
- `component server` / `component web`: project statuses with `target: auto`,
  `threshold: 0%`. Component coverage data is computed (server merges unit +
  integration), but these status checks are also not emitted on the current
  plan.

Codecov pricing does not include Project Coverage on the free Developer plan
even for public repositories. Vitest's global and core per-file floors in the
required Server and Web jobs enforce project/component coverage regression in
the meantime. Do not set a project status per `server-unit` or
`server-integration` flag: each flag alone legitimately has low coverage.

## Required checks on `main`

- `Server / contract, typecheck, test, build` (GitHub Actions)
- `Web / generated types, typecheck, build` (GitHub Actions)
- `Quality / lint, format` (GitHub Actions)
- `codecov/patch` (Codecov app)

The existing Server, Web, and Quality checks are unchanged.

## Authentication

The repository is public, so CI uses Codecov OIDC:

- Job-level `permissions: contents: read` + `id-token: write`.
- `codecov/codecov-action@v7` with `use_oidc: true`.
- No long-lived `CODECOV_TOKEN` secret is stored.
- Fork pull requests cannot obtain OIDC tokens; Codecov's documented
  public-repository tokenless flow is relied on for forks. This has not yet
  been exercised on this repository. If the repository becomes private, revisit
  Codecov's token/OIDC requirements and pricing.

Upload settings:

- `disable_search: true` so only the explicit `lcov.info` file is uploaded.
- `fail_ci_if_error: false` so an upload outage does not fail the test job. A
  missing upload leaves the required `codecov/patch` check pending, which blocks
  merging until CI is rerun or the upload is fixed.
- Raw artifacts continue to upload even when tests fail (`if: always()`).

## Verification

Verified on real PRs after installing the Codecov GitHub App:

- Codecov processed `server-unit`, `server-integration`, and `web` uploads for
  the same commit.
- The merged `server` component equals server unit + integration; component
  coverage data is present.
- `codecov/patch` is posted as a Codecov GitHub check (app `Codecov`, app id
  `254`), appears on PRs, and passes on coverage-neutral changes.
- `codecov/patch` is now in `main` branch protection bound to the Codecov app.

Not yet verified:

- A deliberately failing `codecov/patch` PR (the target is configured at 80%).
- Fork pull request uploads and required-check behavior.

## Limits

- Codecov is a third-party service; raw artifacts remain available if it is
  unavailable.
- Project Coverage and project/component status checks require Codecov Pro on
  the current pricing; upgrading requires re-verifying the exact check names
  and adding them to branch protection separately.
- Codecov coverage is execution coverage, not proof of assertion quality.
- Server integration coverage is not gated by itself; it contributes to the
  merged server component.
