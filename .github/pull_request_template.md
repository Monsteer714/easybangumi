<!--
The PR title must be a Conventional Commit, for example:
feat(player): add hold-to-boost 2x playback

This repository uses Squash and merge, so the PR title becomes the merged commit title.
Delete sections that do not apply, and do not paste full logs or generated file lists.
-->

## Summary

<!-- What changed and why. -->

## Related

<!-- Related issues, design docs, or documentation links; delete this section if none. -->

## Scope

- [ ] server
- [ ] web
- [ ] docs
- [ ] CI / tooling

## Verification

- [ ] `cd server && npm run typecheck`
- [ ] `cd server && npm test`
- [ ] `cd server && npm run build`
- [ ] `cd web && npm run typecheck`
- [ ] `cd web && npm run build`
- [ ] `cd server && npm run openapi:check` (when changing the API contract)
- [ ] `cd web && npm run api:check` (when changing generated types)
- [ ] Database migration / empty-database verification (when changing the schema)
- [ ] Browser check: desktop 1440 / mobile 390 / console

Commands and results:

```text
(Paste key commands and results, not full logs.)
```

Not verified:

- <!-- List anything you did not execute here; do not replace results with guesses. -->

## Risk / rollback

<!-- Risks, compatibility, rollback plan; write None if there are none. -->

## Screenshots

<!-- Include for UI changes; delete this section if there are no UI changes. -->

## Checklist

- [ ] The PR addresses a single concern
- [ ] Behavior/contract/deployment changes update the matching documentation
- [ ] No secrets, `.env` files, tokens, or `.agents/state` are committed
- [ ] New production dependencies have maintainer approval
- [ ] Generated files were updated with their generation commands
