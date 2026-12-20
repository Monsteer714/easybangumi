---
name: Implementation issue
about: Freeze the scope, normative references, and acceptance criteria for a phase issue or an ad-hoc requirement
assignees: Monsteer714
---

<!--
Use this template for:
- a phase issue planned in a GitHub Project before implementation; or
- an ad-hoc requirement or bug fix that has no existing phase issue (for example, a one-off parser fix).

Each issue freezes a contract, not a task checklist.
The docs/ files are the single normative source of truth; this issue freezes only the scope boundary and acceptance, without duplicating full docs.
If scope, acceptance criteria, or dependencies change after freeze, explain why in the issue and update the matching docs first.
The title is free-form; do not add a required prefix.
-->

## Goal

<!-- What verifiable outcome this issue delivers. -->

## Normative docs

<!-- Document sections this issue follows; these docs remain the source of truth. -->

- `docs/REQUIREMENTS.md` §
- `docs/ARCHITECTURE.md` §
- `docs/engineering/gaps.md` G-

## Scope

<!-- What this issue implements, changes, or verifies. -->

## Non-goals

<!-- What is explicitly out of scope for this issue to prevent scope creep. -->

## Dependencies and blockers

<!-- Prerequisite issues, external credentials, environments, or other blockers; write None if none. -->

- Related project / phase: None (ad-hoc requirement)
- Depends on: None
- External blocker: None

## Acceptance criteria

<!-- Verifiable outcomes for behavior, API/contracts, data, docs, and tests. -->

- [ ]

## Test matrix

| Layer                | Command / scenario | Expected result |
| -------------------- | ------------------ | --------------- |
| Server unit          |                    |                 |
| Web unit             |                    |                 |
| Integration / manual |                    |                 |

## Unverified boundaries

<!-- What this issue does not verify or can verify only after external conditions are met; never replace evidence with guesses. -->

-

## Definition of done

- [ ] Code, tests, and matching docs/generated contracts are consistent
- [ ] Actually run verification commands and results are recorded in the PR
- [ ] Unverified items are stated explicitly
