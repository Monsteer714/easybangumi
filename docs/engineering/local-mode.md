# Local mode

> Status: local authentication/capability mode is implemented. Local one-command
> Compose startup and source build override are a separate follow-up; this file
> documents the auth mode contract from issue #28.

## Mode guard

- `APP_MODE=local|production`, default `production`.
- `APP_MODE=local` requires `NODE_ENV` to be `development` or `test` and
  `COOKIE_SECURE=false`; invalid combinations fail env parsing/startup.
- `APP_MODE=production` keeps the existing invite/admin auth flow and
  production cookie rules (`NODE_ENV=production` requires `COOKIE_SECURE=true`).
- Host development defaults to `APP_MODE=production` with normal invite/admin
  semantics.

## Local authentication

- Keep the login page and normal HttpOnly session cookies; there is no auth
  bypass or auto-login.
- In local mode, fixed `admin` / `admin` credentials work and ensure a real
  `admin` user (role `ADMIN`, Argon2id hash) exists. `ADMIN_PASSWORD` is not
  required in local mode; an existing local admin password is normalized to the
  fixed local credential and active admin sessions are revoked.
- Local mode disables `/api/auth/register`, `/api/auth/invites`, and
  `/api/auth/change-password` with 403. Existing non-admin users are not deleted
  and can still log in with their own passwords using the normal 8+ character
  policy.
- Production password/registration/invite behavior is unchanged (minimum 8
  characters; explicit admin bootstrap).

## Capability config and frontend

- Public `GET /api/auth/config` returns only non-secret capability flags:

```json
{
  "mode": "local",
  "registrationEnabled": false,
  "inviteCreationEnabled": false,
  "passwordChangeEnabled": false
}
```

- Production returns `mode: "production"` and all flags `true`.
- The web app fetches this config; `LoginPage` hides the register tab/copy when
  registration is disabled and allows the fixed local `admin/admin` login while
  keeping the 8-character rule for other local accounts. Backend guards remain
  authoritative.

## Boundaries

- Local mode uses fixed weak credentials only behind the explicit mode guard;
  it must default to loopback-only publishing in the local distribution
  Compose. Never enable `APP_MODE=local` in production.
- The public multi-tenant workspace model and registration/OAuth flows are not
  part of this local-mode implementation.
