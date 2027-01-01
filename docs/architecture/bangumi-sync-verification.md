# Bangumi OAuth and v0 sync live verification

- Date observed: 2027-01-01 (local dev environment; PostgreSQL/Redis loopback, real credentials supplied outside git)
- API host: `https://api.bgm.tv` (default)
- OAuth token host: `https://bgm.tv/oauth/access_token` (default; no endpoint override)
- Scope of this record: observed live OAuth binding/refresh behavior and real v0 collection/episode writes. No tokens, client secrets, encryption keys, emails, or raw authorization responses are recorded here.

## Evidence summary

### OAuth binding, routes, and token encryption

- Existing linked account (`BangumiAccount`) is `ACTIVE`; tokens are `v1:` AES-256-GCM ciphertext and decrypt with the local key to non-empty access/refresh tokens.
- `GET /api/auth/bangumi/status` (local admin session): `200` with `enabled: true`, `linked: true`, `pendingCount: 3`, `failedCount: 0`, `needsReauth: false`.
- `POST /api/auth/bangumi/start` while already linked `ACTIVE`: `409` (`already linked; unbind first`).
- `GET /api/auth/bangumi/callback` with an invalid/missing state: `302` to `/?bangumi=error&bangumiError=state`; state lookup fails before any session/token handling.
- `POST /api/auth/bangumi/retry` with no `FAILED` rows: `200` `{ "requeued": 0 }`; it enqueued the existing `PENDING` outbox rows (`bangumi-sync-1..3` visible in Redis with `attempts: 1`).
- The observed linked account came from a completed browser OAuth callback on 2026-12-31: one stored OAuth state was created at `15:28:08Z`, consumed at `15:28:10Z`, and the account row was created at `15:28:15Z` with `ACTIVE` status and encrypted tokens. The interactive Bangumi authorization page itself was completed by the local user; it was not automated by this verification.

### Proactive refresh rotation

The local account expiry was moved to `now + 30s` to trigger the service's `<= 60s` proactive refresh path, then `BangumiSyncService` was asked for a valid access token:

- Refresh succeeded in `5747 ms` (proxy latency included) using the stored refresh token.
- Both access and refresh ciphertext changed (`refresh_token` rotation observed); both decrypt with the configured key; new access token length was 40 characters (value not recorded).
- Old expiry `2027-01-07T15:28:15.956Z` became `2027-01-08T11:35:39.959Z`, exactly `604800000 ms` (7 days) after the refresh attempt; observed `expires_in` behavior is therefore 7 days for this response.
- Account remained `ACTIVE` with `lastError: null`; the rotated access token returned `200` from `GET /v0/me` (numeric `id` and string `username` shape matched the stored binding).

### Live v0 endpoints and writes

All calls used the configured `BANGUMI_USER_AGENT`, Bearer access token, JSON payloads only, and were spaced by at least ~1.3s. No `429` responses occurred; observed response latencies ranged from ~0.07s to ~8.1s including proxy variance.

| Call                                                                                            | Observed result                       | Notes                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v0/me`                                                                                    | `200` JSON                            | Numeric `id`, string `username`/nickname present; identity matched stored account; email/nickname not recorded.                                                                                           |
| `GET /v0/subjects/337459`                                                                       | `200` JSON                            | Subject read/pagination basics work; collection episodes endpoint returned `total: 28` (main + specials).                                                                                                 |
| `POST /v0/users/-/collections/337459` body `{ "type": 2 }`                                      | `202`, empty body                     | Before/after collection: `type: 2`, `ep_status: 24`, `vol_status: 0`, `rate: 7`, `private: false`, comment length `0`, 8 tags preserved (same tags), `updated_at` changed to `2027-01-01T19:35:01+08:00`. |
| `POST /v0/users/-/collections/572435` body `{ "type": 1 }`                                      | `202`, empty body                     | Before/after: `type: 1`, `ep_status: 0`, `vol_status: 0`, `rate: 0`, `private: false`, comment length `0`, 7 tags preserved; `updated_at` changed.                                                        |
| `POST /v0/users/-/collections/555605` body `{ "type": 3 }`                                      | Worker accepted as 2xx; outbox `DONE` | `GET /v0/users/<username>/collections/555605`: `200` with `type: 3`, `ep_status: 0`, `vol_status: 0`. Exact response code was not separately captured from the worker.                                    |
| `PATCH /v0/users/-/collections/337459/episodes` body `{ "episode_id": [1110107], "type": 2 }`   | `204`, empty body                     | Episodes `1110107`/`1110108` remained `type: 2`; collection `ep_status` stayed `24` (both episodes were already watched before verification, so ep_status recomputation from a change was not observed).  |
| `PATCH /v0/users/-/collections/337459/episodes` body `{ "episode_id": [999999999], "type": 2 }` | `400` JSON                            | `description`: `invalid input: episode 999999999 is not episodes of subject 337459`; episode ownership/validation error behavior confirmed.                                                               |
| `GET /v0/users/-/collections/337459`                                                            | `404` JSON                            | `-` is not accepted for this read path (description `user doesn't exist or has been removed`); `GET /v0/users/<username>/collections/337459` returns `200`. The app does not use this read path.          |

Other observed behavior:

- The worker (`bangumi` queue consumer, startup sweep, real Bangumi client) processed the 4 due outbox rows (`seq 1..4`: three episode/collection events on subject `337459`, one collection `WATCHING` event on `555605`) to `DONE`, `attempts: 0`, `lastError: null`. Account `lastSyncAt` became `2027-01-01T11:35:02.009Z` and `lastError` stayed `null`.
- An out-of-order wake-up for `seq 4` was observed completing while earlier rows were still `PENDING`; it was processed after `seq 1..3` once it was due, consistent with the per-account seq ordering guard (no remote write occurred before earlier rows).
- `npm run bangumi:backfill-episodes -- --dry-run --limit 1` ran live against `api.bgm.tv`: `processed=1 updated=0 replaced=0 alreadyMapped=12 unmatched=0 failedAnime=0 skippedNoBangumiId=0 skippedNoLocalEpisodes=0`. The full all-anime backfill was not re-run in this verification.

## Not exercised live (explicit limits)

- Interactive Bangumi authorization page/denial states, missing/mismatched session callback, same-account reauthorization token update, different-account/other-user conflict, and unbind were not re-run live (unbind/delete is destructive and was avoided; these remain fake-client/route tests).
- Scope-missing (`write:collection` absent) failure behavior, `429`/`Retry-After` throttling, and 5xx/timeout recovery were not forced against the real API; they remain fake-client/unit/integration tested.
- Creating a collection on a subject with no existing collection and writing an episode to a subject without a collection were not forced, to avoid unrecoverable real-account state changes (`v0` has no collection delete endpoint). The worker always performs collection ensure before episode PATCH; live tests covered updates to existing collections and acceptance of all three type values (`1`, `2`, `3`).
- `ep_status` recomputation was not observed changing because the target account's episodes were already marked watched; no unmark/downgrade request was sent.
- No personal access token was present in the local environment, so the v0 endpoint verification used the token obtained through the live OAuth binding instead. No production personal-token auth path was added.

## Safe reproduction runbook

Do not commit env files or print environment values/tokens. Prefer a dedicated test Bangumi account and test subject because collection writes affect the real account and cannot be deleted through v0.

1. Provide `BANGUMI_OAUTH_CLIENT_ID`, `BANGUMI_OAUTH_CLIENT_SECRET`, `BANGUMI_OAUTH_REDIRECT_URI` (must match the registered app callback, locally `http://127.0.0.1:8080/api/auth/bangumi/callback`), and a valid 32-byte base64 `BANGUMI_TOKEN_ENCRYPTION_KEY` only in an uncommitted local env file. Keep the feature disabled otherwise.
2. Log in locally (`admin/admin` in local mode), open the account menu, complete `POST /api/auth/bangumi/start` authorization and the callback; verify `GET /api/auth/bangumi/status` shows `linked`, `ACTIVE`, and expected counts. Never log the callback URL state/token contents.
3. Inspect `BangumiAccount` only as redacted fields (status, ciphertext prefix/length, expiry); confirm ciphertext decrypts with the configured key and decrypt values are never printed.
4. Run the worker so the startup sweep enqueues due rows and the `bangumi` queue consumer writes them; check outbox rows reach `DONE` and account `lastSyncAt`/`lastError` update. Inspect remote state only with redacted `GET /v0/users/<username>/collections/<subject_id>` summaries and `GET /v0/users/-/collections/<subject_id>/episodes` summaries.
5. To verify proactive refresh, set the test account's local `tokenExpiresAt` to `now + 30s` in the local DB, invoke a worker/delivery, and assert the ciphertexts changed, expiry is extended, and `/v0/me` accepts the new token. Do not log tokens or raw OAuth responses.
6. Keep request pacing conservative (`>= 1.1s`) and respect `RateLimit`/`Retry-After`; if a request fails, record only status code/redacted error fields and stop rather than retrying blindly.

## Related contracts

- [ARCHITECTURE.md §3.7](../ARCHITECTURE.md#37-bangumi-account-linking-and-one-way-progress-sync-phases-0-5-implemented-live-verification-recorded)
- [REQUIREMENTS.md §4.8](../REQUIREMENTS.md)
- [gaps.md §2.7](../engineering/gaps.md#27-bangumi-account-linking-and-progress-export-phases-0-5-implemented-live-verification-recorded)
