# Contributing Guide

EasyBangumi is a private self-hosted project for tracking anime, media ingestion,
transcoding, and synchronized watch parties. Bug fixes, documentation
improvements, and small features are welcome; before submitting, confirm the
change stays within the current project boundaries.

## Read these first

- [README.md](./README.md) — features, startup, and demo mode
- [docs/REQUIREMENTS.md](./docs/REQUIREMENTS.md) — product boundaries
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — API, worker, data model, and deployment
- [AGENTS.md](./AGENTS.md) — repository rules for automated agents

## Local development

Requires Node.js **22.22+** (Node 22 LTS or 24 LTS recommended) and npm.

### Web

```sh
npm ci          # install workspace dependencies from the repository root
cd web
npm run dev    # http://127.0.0.1:8080 (strictPort)
```

From the repository root, `npm run dev` runs the API and web dev servers together once
`server/.env` and migrations are ready; the worker stays a separate process.
Common checks:

```sh
npm run typecheck
npm run build
npm run api:check   # after changing the API contract or generated types
```

### Server

Requires PostgreSQL 16 and Redis 7; the full media pipeline also needs
qBittorrent, ffmpeg, and ffprobe. Unit tests alone do not require these
services.

```sh
npm ci          # install workspace dependencies from the repository root
cd server
cp .env.example .env
npm run prisma:generate
npm run prisma:deploy
npm run prisma:seed
npm run dev
```

From the repository root, `npm run dev` runs the API and web dev servers together;
the worker remains `cd server && npm run start:worker`.

Common checks:

```sh
npm run lint            # repository root; eslint . --max-warnings=0
npm run format:check    # repository root; prettier . --check
npm run typecheck
npm test
npm run build
npm run openapi:check   # after changing a controller / DTO / contract
```

See [server/README.md](./server/README.md) for full environment details.

## Branches and commits

`main` is the stable branch and only accepts changes through pull requests.
Prefer short-lived branches:

```text
feat/<slug>
fix/<slug>
docs/<slug>
ci/<slug>
refactor/<slug>
```

Use Conventional Commits for commit messages:

```text
<type>(<scope>): <summary>

<body>
```

Allowed types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`,
`chore`. Use the imperative mood in the summary and keep it at most 72
characters; explain **why** in the body, without AI process narration, pasted
logs, or generated file lists.

One PR addresses one problem. For larger features or refactors, open an issue
or write a design note in `docs/` first, confirm the direction, and then commit
code.

## Issues and project phases

Use issues to freeze scope before implementation, but do not create a new issue for every PR.

### Planned features and modules (GitHub Project + phase issues)

- For a larger feature or module, create a GitHub Project and create its phase issues in advance using
  [.github/ISSUE_TEMPLATE/implementation-phase.md](./.github/ISSUE_TEMPLATE/implementation-phase.md).
- Each phase issue is a frozen contract: state the goal, referenced `docs/` sections, scope/non-goals,
  dependencies and blockers, acceptance criteria/test matrix, and unverified boundaries.
- Implement directly from the existing phase issue. Each PR links that phase issue (for example, every
  `connect-into-bangumi` PR links the relevant phase issue) instead of creating a new issue per PR.
- If scope, acceptance criteria, or dependencies change after freeze, explain why in the phase issue first
  and update the matching docs.
- Track phases in the GitHub Project and reference prerequisite issues in phase order and in PR descriptions.

### Ad-hoc requirements and bugs (one issue per requirement/PR)

- When a requirement or bug appears outside any planned project/phase—for example parser fixes discovered
  one at a time—create a new issue using the same template before implementing it.
- Ad-hoc issues may exist with or without an existing GitHub Project; link the issue in the PR description
  (`Closes #...` or `Related #...`).
- If an ad-hoc fix belongs to an existing frozen phase issue, link that phase issue instead of creating a
  duplicate issue.

The template title is free-form; do not add a required prefix. The normative source of truth remains
`docs/REQUIREMENTS.md`, `docs/ARCHITECTURE.md`, and `docs/engineering/gaps.md`; do not duplicate full docs
in the issue—freeze only this work's boundary and acceptance.

## Pull requests

The PR title must be a Conventional Commit title because the repository uses
**Squash and merge**; the PR title becomes the merged commit title.

Use [.github/pull_request_template.md](./.github/pull_request_template.md) for
the PR description and include at least:

- What changed and why
- Impact scope
- Verification commands actually run and their results
- Anything not verified
- Risks and rollback plan
- Screenshots for UI changes

Do not paste full logs, generated file lists, or unrelated commit history.

### Merge requirements

- `main` only accepts changes through a PR
- Required checks must pass:
  - `Server / contract, typecheck, test, build`
  - `Web / generated types, typecheck, build`
- The branch must be based on the latest `main`
- Only Squash and merge is allowed; delete the branch after merging
- Force pushes and deleting `main` are forbidden

This solo project does not require additional approvals; the PR author may merge
after CI passes. The repository currently allows only squash merge to keep
`main` history linear.

## Verification matrix

Writing "tests pass" is not enough; state the commands and results in the PR.

| Change             | Minimum verification                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Server code        | `cd server && npm run typecheck && npm test && npm run build`                                                      |
| Web code           | `cd web && npm run typecheck && npm test && npm run build`                                                         |
| Any code change    | Repository root `npm run lint && npm run format:check`                                                             |
| API contract / DTO | `cd server && npm run openapi:check`; `cd web && npm run api:check`                                                |
| Database schema    | `cd server && npm run prisma:validate`; run `npm run prisma:deploy` on an empty database; verify migrations repeat |
| Migration drift    | `cd server && npm run prisma:diff`                                                                                 |
| Playback / media   | Play in a real browser; HLS/direct requests return 200; Range returns 206                                          |
| UI                 | Desktop 1440 and mobile 390; check the console and asset loading                                                   |
| Documentation      | Links work; behavior, contract, and deployment changes update the matching docs                                    |

For anything you cannot execute, explicitly write "not verified" instead of
replacing results with guesses.

## Code style

- TypeScript strict; avoid `any`, unsafe casts, and `@ts-ignore`
- Reuse existing React, CSS, design tokens, and responsive conventions; do not introduce a second styling system
- Preserve semantic elements, keyboard operation, visible focus, and reduced-motion behavior
- Do not introduce `dangerouslySetInnerHTML` or dynamic code execution in the frontend
- Do not interpolate shell strings in the backend; treat external URLs, RSS, magnets, and chat content as untrusted
- Run `npm run lint` and `npm run format:check` from the repository root before committing
- Do not commit secrets, tokens, `.env` files, media files, or `.agents/state`

## Documentation

Behavior, API contract, data shape, deployment, or operational changes must
update `docs/` in the same change. Common locations:

- `docs/ARCHITECTURE.md` — system design, API, deployment
- `docs/parser-engine.md` — parsing, matching, episode offsets
- `docs/frontend-api.md` — frontend API integration and limitations
- `docs/engineering/` — engineering gaps and CI roadmap
- `docs/api/` — generated OpenAPI contract

Do not hand-edit the generated files `docs/api/openapi.yaml` and
`web/src/api/schema.d.ts`; after changing `server/contract/`, run the
generation commands and commit the results.

## Security

- Do not open public issues for security problems; contact the maintainer privately, or use private vulnerability reporting if enabled on the GitHub repository.
- Do not log passwords, tokens, full magnet links, or qBittorrent credentials.
- Validate scheme, host, and redirects for new external requests to avoid SSRF.
- Production dependency changes require maintainer approval.

## Agent / automated contributions

Automated agents must also follow [AGENTS.md](./AGENTS.md):

- Non-documentation commits go through an independent `commit-reviewer` before retrying the same commit command
- Do not modify `.agents/state/`, and do not forge or bypass a review verdict
- Documentation commits may use the documentation exemption; `.github/**` and `scripts/**` are not exempt
- PR descriptions must also include verification results and unverified items

## License

The repository does not have a LICENSE file yet. Until a license is explicit, do
not assume the repository contents may be redistributed, relicensed, or
published for other projects; contact the maintainer first if in doubt.
