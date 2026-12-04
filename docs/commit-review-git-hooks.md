# Git-level Commit Review Hooks

The Git-level hooks are a fail-closed backstop for the OpenCode commit review
gate. They validate the same evidence the permission hook produces, but they
run inside Git, so a commit that bypasses the permission hook still needs a
bound review artifact.

## Evidence

The permission hook writes `.agents/state/commit-review/handoff.json` with an
atomic `temp + rename` after a matching PASS dossier. The handoff records:

```json
{
  "schema_version": 1,
  "verdict": "PASS",
  "branch": "main",
  "head": "abc123...",
  "diff_hash": "sha256",
  "command_hash": "sha256",
  "command": "git commit -m ...",
  "files": ["path"],
  "created_at": "2026-12-04T...",
  "expires_at": "2026-12-04T..."
}
```

A handoff is valid for 10 minutes and must never exceed a 15-minute lifetime.
A PASS dossier is valid for 5 hours, measured from both `requested_at` and the
dossier's mtime. The newest matching evidence wins; a newer FAIL blocks an older
PASS.

`commit-msg` writes a receipt under `.agents/state/commit-review/receipts/` with
the parent, tree, subject hash, diff hash, and creation time. The receipt is
intended for a future pre-push check; the Git hooks in this change do not read
it.

## Modes

### pre-commit

- Allows an empty staged diff and documentation-only diffs.
- Otherwise requires a valid handoff or the newest matching PASS dossier.
- Does not consume evidence.
- Denies with the findings when the newest evidence is FAIL.

### commit-msg

- Requires the reviewed command to bind a `-m` or `--message` subject.
- Compares the first line of the message file with that subject.
- Rejects evidence whose reviewed command does not bind `-m`/`--message`
  (for example a handoff for `-F` or `-c`).
- Writes a `PASS` or `DOCS` receipt before consuming exactly one validated
  handoff or PASS dossier.

### prepare-commit-msg

- Rejects editor commits (empty source), amend, merge, squash, cherry-pick, and
  revert commits that Git exposes through a non-`message` source, a source SHA,
  or an in-progress marker (`CHERRY_PICK_HEAD`, `REVERT_HEAD`, `MERGE_HEAD`,
  `AUTO_MERGE`, `sequencer`).
- Allows a plain `-m` commit, which Git reports as source `message`.
- Git reports `-F` as source `message` too, so the permission hook is the
  primary rejection point for `-F`; the Git hook cannot distinguish it from
  `-m`.

## Limitations

- Git reports `git commit --amend -m ...` as source `message` with no marker,
  exactly like a plain `-m` commit. A standard `prepare-commit-msg` hook cannot
  distinguish them. The OpenCode permission hook rejects `--amend` before Git
  runs; a terminal agent that bypasses it is not covered until the pre-push
  check exists.
- Git reports `git commit -F ...` as source `message` as well. A `-F` handoff is
  unusable because it has no reviewed `-m` subject, and the permission hook
  rejects `-F` before Git runs. A terminal agent that bypasses the permission
  hook and supplies a matching subject is not covered until the pre-push check
  exists.
- Editor commits have an empty `prepare-commit-msg` source and are rejected by
  that hook.
- Rebase, reset, filter-branch, fast-import, and other history commands are out
  of scope for these hooks. They must be covered by the future pre-push receipt
  check; this hook layer does not implement or imply that coverage.
- `pre-push` is intentionally not implemented yet. Receipt matching against the
  actual commit objects and push range is separate work.
- A user with filesystem access can edit the hooks, evidence, or plugin. This is
  a workflow check, not a security boundary.
- The hooks only gate commits that Git routes through `core.hooksPath`. The
  permission hook rejects `git -C`, `--git-dir`, `--work-tree`, `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and `core.hooksPath` overrides.

## Install and test

```sh
bash .githooks/install-hooks.sh
node --test scripts/commit-review/lib.test.mjs .opencode/plugins/commit-review/index.test.js scripts/commit-review/hook-smoke.test.mjs
```

The exhaustive `hook.test.mjs` regression suite is added in the follow-up test commit.
