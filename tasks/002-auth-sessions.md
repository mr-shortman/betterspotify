# 002 Passwords, sessions, setup and login

Status: open
Depends on: 001
Milestone: M1

## Goal

The first account can be created via `/api/auth/setup`, users can log in and out, and every protected endpoint can use a
`current_user` dependency. Sessions are cookie based and slide for 30 days.

## Background

- SPEC §8 (Auth) and appendix B "Auth": exact endpoints, status codes and error codes.
- Cookie `bs_session` holds a random token (`secrets.token_urlsafe(32)`); the DB stores only
  `hmac.new(secret, token, sha256).hexdigest()` as `sessions.id`. `secret` is `settings.session_secret`.
- Sliding: if `last_seen_at` is older than 1 hour, set `last_seen_at = now` and `expires_at = now + 30 days` and commit.
- Login with an unknown username must take about as long as with a wrong password: verify against a fixed dummy hash.
- The rate limit and Origin check come in task 003. Create test clients already with the header
  `Origin: http://testserver` so 003 does not have to touch every test.

## Files

- `backend/src/betterspotify/security.py` (new):
  - `SESSION_COOKIE = "bs_session"`, `SESSION_DAYS = 30`
  - `hash_password(password: str) -> str`, `verify_password(password_hash: str, password: str) -> bool` (argon2-cffi
    `PasswordHasher` defaults; mismatch or invalid hash → `False`)
  - `validate_username(username: str) -> str` (strips, regex `^[A-Za-z0-9_.-]{3,32}$`, else
    `AppError(422, "invalid_username", ...)`), `validate_password(password: str) -> None` (`< 8` chars →
    `AppError(422, "password_too_short", ...)`)
  - `session_id_for(token: str, secret: str) -> str`
  - `create_session(db, settings, user, user_agent: str | None) -> str` (returns the token, user agent cut to 300 chars)
  - `set_session_cookie(response, settings, token)`, `clear_session_cookie(response, settings)`: `HttpOnly`,
    `SameSite=Lax`, `Path=/`, `Secure` = `settings.secure_cookies`, `max_age` 30 days
  - dependencies `current_session(request, db=Depends(get_db)) -> UserSession` (missing/unknown/expired →
    `AppError(401, "not_authenticated", ...)`, sliding as above), `current_user(...) -> User`,
    `require_admin(user=Depends(current_user)) -> User` (`AppError(403, "forbidden", ...)`)
  - `delete_user_sessions(db, user_id: int, except_id: str | None = None) -> None`
- `backend/src/betterspotify/api/auth.py` (new): `GET /api/auth/status`, `POST /api/auth/setup` (201, role admin),
  `POST /api/auth/login`, `POST /api/auth/logout` (204), `GET /api/auth/me`; request model `Credentials(username,
  password)`; responses `MeOut` from `schemas.py`
- `backend/tests/conftest.py`: fixtures `app` (from `create_app(settings)`), `client` (uses `app`, header
  `Origin: http://testserver`), `admin_client` (runs setup as `admin` / `adminpass1`), `client_factory` (returns a
  function `make(username: str, role: str = "user") -> TestClient` that creates the user directly in the DB with password
  `password123`, logs in with a new `TestClient(app, headers={"Origin": "http://testserver"})` and returns it)
- `backend/tests/helpers.py` (new): `create_user(db, username, password="password123", role="user") -> User`,
  `db_session(client) -> Session` (opens `client.app.state.sessionmaker()`)
- `backend/tests/test_auth.py` (new): cases below

## Acceptance criteria

- [ ] `GET /api/auth/status` → `{"setup_required": true}` before setup, `false` after
- [ ] Setup → 201, `Me` with role `admin`, `Set-Cookie` contains `bs_session=`, `HttpOnly`, `SameSite=lax`, `Path=/`,
      no `Secure` with `public_url=http://testserver`; with `public_url="https://x.example"` the cookie has `Secure`
- [ ] Second setup → 409 `setup_done`
- [ ] Login with wrong password and with an unknown user → 401 `invalid_credentials`; login as `ADMIN` (other case) works
- [ ] After login `GET /api/auth/me` → 200; after logout → 401 `not_authenticated` and the session row is gone
- [ ] A session with `expires_at` in the past → 401; a session with `last_seen_at` 2 h ago gets `expires_at` ≈ now + 30 d
      after one request
- [ ] Setup with username `a` → 422 `invalid_username`; password `short` → 422 `password_too_short`
- [ ] A test route `Depends(require_admin)` added in the test → 403 `forbidden` for a user, 200 for an admin
- [ ] `sessions.id` is not the cookie token (DB holds the HMAC)
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No JWT, no server-side session cache, no `itsdangerous`.
- Do not store the raw token.
- No register/invite endpoints (task 039), no rate limit (task 003).

## Report

(written by the implementer)

## Review

(written by the reviewer)
