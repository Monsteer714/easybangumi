---
name: Implementation phase
about: Freeze the scope, normative references, and acceptance criteria for one vertical implementation phase
title: '[Phase] '
labels: enhancement
assignees: Monsteer714
---

<!--
Each issue is a phase contract, not a task checklist.
The docs/ files are the single normative source of truth; this issue freezes only the phase boundary and acceptance, without duplicating full docs.
If scope, acceptance criteria, or dependencies change after freeze, explain why in the issue and update the matching docs first.
-->

## Goal

<!-- What verifiable outcome this phase delivers. -->

## Normative docs

<!-- Document sections this phase follows; these docs remain the source of truth. -->

- `docs/REQUIREMENTS.md` §
- `docs/ARCHITECTURE.md` §
- `docs/engineering/gaps.md` G-

## Scope

<!-- What this phase implements, changes, or verifies. -->

## Non-goals

<!-- What is explicitly out of scope for this phase to prevent scope creep. -->

## Dependencies and blockers

<!-- Prerequisite issues, external credentials, environments, or other blockers; write None if none. -->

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

<!-- What this phase does not verify or can verify only after external conditions are met; never replace evidence with guesses. -->

-

## Definition of done

- [ ] Code, tests, and matching docs/generated contracts are consistent
- [ ] Actually run verification commands and results are recorded in the PR
- [ ] Unverified items are stated explicitly
