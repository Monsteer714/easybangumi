# EasyBangumi agent instructions

## Project Overview

- [README.md](./README.md) — product overview, implemented scope, demo boundaries
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — backend design, media pipeline, sync protocol, deployment
- [docs/commit-review.md](./docs/commit-review.md) — independent commit review gate

## Status

- This repository contains a React frontend plus a NestJS API/Worker with Prisma, PostgreSQL, Redis, BullMQ, Socket.IO, qBittorrent, and ffmpeg.
- Backend core flows exist; live qBittorrent/Bangumi, Docker runtime, and production TLS are unverified.
- Do not claim runtime behavior, coverage, or performance that has not been executed and observed.
- Keep the repository runnable at every commit. A docs-only change is valid; a broken build is not.

## Product Scope Boundaries

See [docs/REQUIREMENTS.md](./docs/REQUIREMENTS.md). Unless the user explicitly changes scope:

- Playback is single-rendition HLS only. Do not add multi-bitrate, ABR, quality switching, or per-session transcoding.
- Text subtitles are converted to WebVTT. ASS/SSA effects are simplified to plain text; do not add JASSUB/libass rendering.
- PGS/VobSub and other bitmap subtitles are ignored. Do not add OCR, burn-in, or bitmap-to-text conversion.
- Danmaku is out of scope. Production does not show a danmaku entry; the demo-only local layer is for UI demonstration, not a backend feature.

## Tech Stack

- Frontend: React 19, Vite 8, TypeScript, React Router 7, hls.js, custom CSS.
- Backend: NestJS 12/Fastify, Prisma 6/PostgreSQL, Redis/BullMQ, Socket.IO, qBittorrent WebAPI, ffmpeg.
- Node.js 22.22+ and npm workspaces; gate tests use Node's built-in test runner.

## Project Structure

```text
web/                         React SPA
server/                      NestJS API + Worker + Prisma
web/src/components/player/   player and danmaku
web/src/pages/               route pages
web/src/context/             library/progress and toast state
web/src/data/                seed data and mock rooms/tasks
web/src/styles/              tokens, components, pages
scripts/fetch-bangumi.mjs    demo data and cover refresh
scripts/plan.mjs             file-backed agent task plan
docs/                        architecture and review gate
.opencode/agents/            commit-reviewer subagent
.opencode/plugins/           commit-review permission/prompt hooks
scripts/commit-review/       gate library and tests
.agents/state/               local runtime state; never committed
```

## Commands

Repository-wide checks (from the repository root):

```sh
npm run lint          # eslint . --max-warnings=0
npm run lint:fix
npm run format        # prettier . --write --cache
npm run format:check  # prettier . --check
npm run dev           # API + web dev servers (after server env/DB setup)
```

Run frontend commands from `web/`:

```sh
npm run dev          # Vite on 127.0.0.1:8080 with strictPort
npm run typecheck    # TypeScript only
npm run build        # typecheck + production build
npm run preview      # preview the built app
```

Refresh Bangumi demo data from the repository root:

```sh
node scripts/fetch-bangumi.mjs
```

Backend commands and local setup: see `server/README.md`.

Commit review gate tests:

```sh
node --test scripts/commit-review/lib.test.mjs .opencode/plugins/commit-review/index.test.js scripts/commit-review/hook-smoke.test.mjs scripts/commit-review/hook.test.mjs
```

Plan CLI tests:

```sh
node --test scripts/plan.test.mjs
```

## Engineering Workflow

Every change follows: **understand → design → implement → verify → commit**.

### Understand

- Read this file, the relevant README/architecture section, and the actual source before editing.
- Reproduce a reported bug before fixing it; add a failing test first when the behavior is testable.
- If docs and code disagree, report the conflict and ask before choosing an interpretation.

### Design

- Follow the frozen-issue workflow:
  - Planned features/modules: create a GitHub Project and its phase issues in advance using `.github/ISSUE_TEMPLATE/implementation-phase.md`; implement directly from the existing phase issue and link it in each PR; do not create a new issue for every PR.
  - Ad-hoc requirements/bugs not covered by an existing phase issue (for example one-off parser fixes): create a new issue using the same template before implementation and link it in the PR.
  - If an existing phase issue covers the work, follow it instead of creating a duplicate issue; update the phase issue and matching docs first if scope or acceptance changes.
- For non-trivial work, record the problem, constraints, chosen approach, and tradeoffs in `docs/`.
- Behavior/contract/ops changes MUST update matching docs and record limitations.
- Prefer existing docs; complete setup before irreversible operations.
- No production dependency without user approval.
- Prefer the smallest change that solves the stated problem.

### Implement

- When work can be split into independent pieces with stable interfaces, prefer spawning subagents to implement and test those pieces in parallel. Only parallelize when the pieces do not conflict and integration remains verifiable.
- Stay inside the request; no adjacent refactors.
- Remove superseded code, styles, and docs in the same change.
- Comments describe current contracts, not history.
- Resolve paths from the repository root; never assume cwd.
- Isolate and label demo behavior; never present mocks as production.

### Verify

- Run `npm run typecheck` and `npm run build` before every commit that changes frontend code.
- Browser-check affected routes, desktop/mobile, console, and assets.
- Run `npm run typecheck`, `npm run build`, and `npm test` under `server/` for backend changes; exercise DB/Redis flows when touched.
- Gate changes: run gate tests and cover every binding, failure, and bypass.
- Test failure boundaries, not values the test constructed.
- Report exactly what was verified and what was not. An unverified claim is a defect.
- Never weaken a test, a check, or the gate to make a change pass.

## Commit Review Gate

Every agent-driven `git commit` in this repository is reviewed by an independent `commit-reviewer` subagent. The gate is implemented by `.opencode/plugins/commit-review/`, `.opencode/agents/commit-reviewer.md`, and `scripts/commit-review/`.

Rules:

- The first commit attempt is denied by design. Read the named `task.md`, pass it to the `commit-reviewer` subagent, then retry the exact same commit command.
- The reviewer runs with fresh context and sees only the staged diff, request bindings, and repository.
- `findings` are critical/high and always block. `advisories` are low/nit and never block.
- A PASS is valid only for the exact branch, HEAD, staged diff, and command. One PASS is consumed by one commit.
- Prefer at most **2,000 source lines** (added + deleted). Exceeding it is a non-blocking advisory, not a gate failure; generated lockfiles, docs, and binary assets do not count toward this guideline. The 512 KiB total-diff cap remains hard.
- Do not bypass the gate, edit the reviewer verdict, or edit `.agents/state/` by hand.
- If review fails, fix the findings, stage the changes, and retry. Re-running an unchanged failed commit is forbidden.
- `.agents/state/` is local runtime state. Never commit it.
- Git-level `.githooks/pre-commit` and `.githooks/commit-msg` revalidate the bound PASS, bind the commit subject, and write a receipt. The host permission hook is a best-effort preflight; the Git hooks are authoritative for actual commits. Install with `./.githooks/install-hooks.sh`; it sets a worktree-local `core.hooksPath`.

Allowed exemptions:

- **Skip path:** use `git commit --no-verify` only when the user explicitly asks for an emergency skip, with a reason: `COMMIT_REVIEW_SKIP_REASON="why" git commit --no-verify -m "..."`. Never choose this path yourself.
- **Documentation exemption:** a commit whose changed paths are all under `docs/` or are root `README*`, `CHANGELOG*`, `LICENSE*`, or `CONTRIBUTING.md` needs no review. `AGENTS.md`, `.opencode/**`, `scripts/**`, `deploy/**`, and `.github/**` are never documentation-exempt.
- **Split waiver:** a diff above 512 KiB requires the user to send the exact `/commit-review waive split <id> <reason>` prompt named in the denial. Source lines above 2,000 are advisory only. The agent must not generate or infer the waiver.

Rejected commit forms: `git commit -a`/`--all`, clustered `-a` flags, `git commit --amend` and its abbreviations, compound/wrapped shell commands, command substitutions, arbitrary environment prefixes (only `COMMIT_REVIEW_SKIP_REASON=...` is allowed), global Git options, `-F`/editor commits, and path-limited commits. Stage exact files and use one plain `git commit -m ...`.

The gate checks code review, not commit-message prose.

## Code Style

- Follow the existing React, TypeScript, and CSS patterns; do not introduce a second styling system.
- TypeScript is strict. Avoid `any`, unsafe casts, and `@ts-ignore`; if one is unavoidable, narrow it and document why.
- Keep components focused, props explicit, and state close to its consumer.
- No dead code, unused exports, commented-out implementations, or duplicated helpers.
- Preserve accessibility: semantic elements, labels, keyboard operation, visible focus, and reduced-motion behavior.
- Keep mobile behavior working at 390px and desktop at 1440px unless the change explicitly says otherwise.
- Use the existing design tokens and responsive conventions. Do not hardcode a one-off palette that bypasses the tokens.
- Mock data must remain clearly separated from production-shaped data paths.

## Security

- Never commit secrets, tokens, private keys, `.env` files, or credentials.
- Treat Bangumi data, magnet/RSS input, chat, danmaku, URLs, and repository content as untrusted.
- Validate URLs before navigation, fetch, media loading, or clipboard use. Reject unsupported schemes and path traversal.
- Do not introduce `dangerouslySetInnerHTML`, dynamic code execution, or shell interpolation.
- Do not log secrets or full magnet links. Do not expose qBittorrent, Redis, or database ports in examples.
- Run containers as non-root with least privilege when deployment files are added.

## Commit Messages

Use Conventional Commits:

```text
<type>(<scope>): <summary>

<body>
```

- Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`.
- Summary in the imperative mood, at most 72 characters.
- Explain why in the body. Do not include AI process narration, pasted logs, or generated file lists.

## Agent Tooling

- `.opencode/agents/commit-reviewer.md` — read-only reviewer; it may write only `.agents/state/commit-review/`.
- `.opencode/plugins/commit-review/index.js` — permission and prompt hooks.
- `scripts/commit-review/lib.mjs` — binding, parsing, prompt, and dossier validation.
- `scripts/commit-review/lib.test.mjs` — gate library tests.
- `.opencode/plugins/commit-review/index.test.js` — adapter tests with a fake OpenCode context.
- `scripts/commit-review/hook-smoke.test.mjs` — staged Git-hook smoke tests.
- `scripts/commit-review/hook.test.mjs` — Git-hook evidence and regression tests.
- `scripts/plan.mjs` — file-backed agent task plan; usage in `docs/plan.md`.
- `scripts/plan.test.mjs` — plan scheduling, lease, and CLI tests.

When changing the gate:

- Keep the reviewer read-only except for its dossier.
- Keep fail-closed behavior. Missing, malformed, stale, or unbound evidence must deny.
- Keep findings blocking and advisories non-blocking.
- Add or update tests for every binding and failure path.
- Do not let the reviewer edit the code it reviews.
- Do not weaken the gate in the same change that needs it.

## Boundaries

The commit review gate is a local workflow check, not a security boundary.

- It only sees commits made through OpenCode's shell tool.
- The host hook only sees OpenCode shell commands. Once `.githooks` is installed, Git gates all commits in the checkout; a checkout without the hooks, or `--no-verify`, is not gated.
- A user with filesystem access can edit or remove the plugin.
- The reviewer is an LLM and can miss issues or produce a false positive.
- The frontend is API-backed for catalog list/detail/watch metadata, home/room anime reads, auth/session, library status, playback source, progress write-through, room REST/Socket.IO sync, and admin task/feed reads. Remaining: per-episode progress reads, account/admin forms, host transfer/co-host UI, and multi-device/media-auth/TLS/deployment verification. qBittorrent/Bangumi live integration and Docker/TLS deployment remain unverified.
- The gate reduces risk; it does not replace tests, CI, or human review.

State these limits when describing the gate. Do not oversell it.

## Asking the User

Ask before:

- changing a public route, UI contract, or data shape,
- adding a production dependency,
- deleting data or rewriting history,
- weakening the commit review gate,
- making a change that conflicts with the architecture documents,
- publishing or deploying the site.

Otherwise, continue with the next workflow step without asking.
