# Agent task plan

`scripts/plan.mjs` is a small file-backed task plan for coordinating parallel
agent work. It tracks dependencies, declared file touches, exclusive resources,
and time-limited claims. It is a local workflow tool, not a scheduler or a
security boundary.

The default plan lives at `.agents/state/plan.json`, which is ignored by Git.
Keep it out of commits. The default path is resolved from the repository root,
even when the CLI is invoked from a subdirectory. Point the CLI at another file
with `--file <path>` when isolating a phase.

## Setup

```sh
node scripts/plan.mjs init
```

`init` refuses to overwrite an existing plan. Pass `--force` only when you
intend to discard it.

## Commands

```sh
# Add tasks. Dependencies refer to task ids.
node scripts/plan.mjs add --id api-auth --title "Wire auth API" \
  --touches server/src/auth,web/src/api --parallel-safe
node scripts/plan.mjs add --id api-auth-tests --title "Test auth API" \
  --depends api-auth --read-only

# Inspect.
node scripts/plan.mjs list
node scripts/plan.mjs ready
node scripts/plan.mjs parallel --limit 3
node scripts/plan.mjs graph
node scripts/plan.mjs validate

# Claim work with a lease, then finish or release it.
node scripts/plan.mjs claim api-auth --owner worker-a --ttl 30m
node scripts/plan.mjs done api-auth --result "PR #12"
node scripts/plan.mjs release api-auth --owner worker-a
node scripts/plan.mjs block api-auth --reason "waiting for credentials"
node scripts/plan.mjs unblock api-auth

# Machine-readable output.
node scripts/plan.mjs ready --json
```

## Scheduling rules

- A task is **ready** when it is `pending`, none of its dependencies are
  unresolved (`done` or `cancelled` count as resolved), and it has no active
  lease.
- `parallel` returns at most `--limit` tasks (default 3).
- A `parallel_safe` writer must declare at least one `touches` path. Two writers
  conflict when their paths are equal or one is a parent directory of the other.
  `validate` rejects a `parallel_safe` writer with no touches.
- A task without `parallel_safe` runs alone in both directions: it is only
  selected when nothing is already active, and no other task is selected while
  it is active or accepted.
- `read_only` tasks may join a parallel batch without blocking writers.
- A task with `exclusive` resources cannot run alongside another task declaring
  the same resource.

Path matching is lexical. It normalizes `\` to `/`, strips a leading `./` and
trailing slashes, and rejects `..` segments. It does not resolve symlinks or
prove that an agent stayed inside the declared paths.

## Leases

`claim` sets `owner` and `lease_until` (default 30 minutes). Re-claiming with the
same owner renews the lease; another owner is rejected until it expires. A
crashed agent can leave a stale lease, but it stops blocking once
`lease_until` passes. `release` clears the claim; `done` and `block` also clear
it.

The JSON update uses a directory lock with a 5-second timeout and an atomic
rename. This is single-host coordination only. It does not provide distributed
locking, heartbeats, or automatic reassignment.

## Tests

```sh
node --test scripts/plan.test.mjs
```
