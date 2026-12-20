# 039 Invites, registration and user management API

Status: done
Depends on: 026, 029
Milestone: M3

## Goal

Admins create single-use invite links that expire after 7 days; invited people register with them; admins list users,
change roles and delete users with the data rules of SPEC §2.

## Background

- SPEC §2 (invites, last admin, deleting users), §8 (rate limit also on register), appendix B "Auth" (invite/register),
  "Invites and users", decisions 12 and 20.
- Token: `secrets.token_urlsafe(24)`; `url = settings.public_url.rstrip("/") + "/register?token=" + token`.
- Valid invite = exists, `used_by IS NULL` and `used_at IS NULL`, `expires_at > now`. Anything else → 404
  `invite_invalid` (same answer for unknown, used and expired).
- Register: rate limited like login (`login_rate_limit`); validates username/password like setup; username taken →
  409 `username_taken`; creates role `user`, marks the invite used (`used_by`, `used_at`), creates a session + cookie,
  201 `Me`. Use one transaction so an invite cannot be used twice.
- Users list: `User + track_count` (tracks with `added_by` = user), by username case-insensitive.
- `PATCH /api/users/{id}` `{role}`: demoting the last admin → 409 `last_admin`.
- `DELETE /api/users/{id}`: self → 409 `cannot_delete_self`; last admin → 409 `last_admin`; unknown → 404
  `user_not_found`. Foreign keys do the rest (appendix A); delete their open invites too (cascade on `created_by`).
  Publish nothing.
- Expired/used invites are not listed (cleanup of old rows comes in task 042).

## Files

- `backend/src/betterspotify/api/invites.py` (new): `POST/GET /api/invites`, `DELETE /api/invites/{token}`
- `backend/src/betterspotify/api/users.py` (new): `GET /api/users`, `PATCH/DELETE /api/users/{id}`
- `backend/src/betterspotify/api/auth.py`: `GET /api/auth/invite/{token}`, `POST /api/auth/register?token=`
- `backend/src/betterspotify/schemas.py`: `InviteOut`, `AdminUserOut`
- `backend/tests/test_invites_users.py` (new)

## Acceptance criteria

- [x] Admin creates an invite → 201 with `url` ending in `/register?token=<token>` and `expires_at` ≈ now + 7 days; a
      user → 403 `forbidden`
- [x] `GET /api/auth/invite/{token}` without login → 200 `{expires_at}`; after use, after expiry (set `expires_at` in the
      past) and for an unknown token → 404 `invite_invalid`
- [x] Register → 201 `Me` with role `user` and a session cookie; second register with the same token → 404
      `invite_invalid`; taken username → 409 `username_taken` and the invite stays unused
- [x] Register is rate limited (6th attempt per minute → 429)
- [x] `GET /api/invites` lists only open invites; `DELETE` removes one; unknown → 404 `invite_invalid`
- [x] Promote a user → `role: "admin"`; demote the only admin → 409 `last_admin`
- [x] Delete user B (with a playlist, a like, a job, an imported track): B's playlist, like and job are gone; the track
      stays with `added_by` null; B's sessions are gone (B's client gets 401)
- [x] Admin deletes self → 409 `cannot_delete_self`; unknown id → 404 `user_not_found`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No e-mail sending. No open registration.

## Report

(written by the implementer)

### Rework 1 (2026-12-20)

- Changed files: `backend/tests/test_invites_users.py` only. `test_invite_lookup_public_and_invalid_cases` now does the
  200 invite lookup with a fresh unauthenticated `TestClient` built from the `app` fixture (with the `Origin` header),
  so the "without login" part of the acceptance criterion is actually covered; all other assertions unchanged.
- `scripts/check.sh`: green — backend ruff format/check clean, mypy clean, pytest 352 passed (1 deselected); frontend
  typecheck, vitest 238 passed (30 files), build green.

### Changed files

- `backend/src/betterspotify/api/auth.py`: added `GET /api/auth/invite/{token}` (public, `{expires_at}`, 404
  `invite_invalid` for unknown/used/expired) and `POST /api/auth/register?token=` (rate limited like login, validates
  username/password like setup, 409 `username_taken` if taken, creates role `user`, consumes the invite with a
  conditional update so it cannot be used twice, user + invite + session commit in one transaction, 201 `Me` + cookie).
- `backend/src/betterspotify/api/invites.py` (new): admin-only `POST /api/invites` (single-use token via
  `secrets.token_urlsafe(24)`, `url` = `PUBLIC_URL/register?token=…`, expires in 7 days), `GET /api/invites` (open
  invites only, with `created_by` UserRef, newest first), `DELETE /api/invites/{token}` (204; 404 `invite_invalid`).
- `backend/src/betterspotify/api/users.py` (new): admin-only `GET /api/users` (`User + track_count`, ordered by
  username case-insensitive via the NOCASE collation), `PATCH /api/users/{id}` (`{role}`, 409 `last_admin` when demoting
  the only admin, 404 `user_not_found`), `DELETE /api/users/{id}` (409 `cannot_delete_self` for self, 409 `last_admin`
  guard, 404 `user_not_found`; foreign keys cascade sessions/playlists/likes/history/player state/jobs/invites and set
  `tracks.added_by` to null; nothing is published).
- `backend/src/betterspotify/schemas.py`: added `InviteOut`, `AdminInviteOut` (see deviations) and `AdminUserOut`.
- `backend/tests/test_invites_users.py` (new): 13 tests covering every acceptance criterion plus validation, ordering,
  admin-only access and invalid roles.

### Check commands

- `scripts/check.sh`: green — backend ruff format/check clean, mypy clean, pytest 352 passed (26 files, 1 network test
  deselected); frontend typecheck, vitest 238 passed (30 files) and build green.

### Acceptance criteria

All nine met; see the checked boxes above and the tests in `backend/tests/test_invites_users.py`.

### Deviations and open questions

- `schemas.py` got a third model, `AdminInviteOut(InviteOut)` with `created_by`, because appendix B gives the POST
  response (`{token, url, created_at, expires_at}`) and the GET list items (which additionally carry `created_by:
  UserRef`) different shapes; the task only names `InviteOut` and `AdminUserOut`.
- `DELETE /api/invites/{token}` only removes open invites; used or expired tokens get 404 `invite_invalid`, following
  the task's rule "anything else → 404 `invite_invalid` (same answer for unknown, used and expired)". Cleanup of old
  rows stays with task 042.
- The `last_admin` guard in `DELETE /api/users/{id}` is unreachable through the API (the requester is always an admin,
  so a different admin target implies at least two admins; self-deletion is caught earlier by `cannot_delete_self`).
  It is kept as a defensive check per the Background section.
- Register checks the invite before validating username/password, so an invalid token gets 404 without hashing the
  password. The acceptance criteria do not fix the order.
- Deleting a user does not unlink playlist cover files on disk (foreign keys remove the rows only, per "foreign keys do
  the rest"); orphaned cover files would need cleanup in task 042 if that matters.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 352 passed (1 deselected), frontend 238 passed (30 files), mypy/ruff clean, build green
- [x] `backend/tests/test_invites_users.py:42` `test_invite_lookup_public_and_invalid_cases`: the test does not prove the "without login" part of the second acceptance criterion. It takes `admin_client` and `client`, which pytest resolves to the same `TestClient` already logged in as admin by the `/api/auth/setup` call in the `admin_client` fixture, so a regression that required authentication on `GET /api/auth/invite/{token}` would still pass. Expected: do the 200 lookup with an unauthenticated client, e.g. `anon = TestClient(admin_client.app, headers={"Origin": "http://testserver"})` and `anon.get(f"/api/auth/invite/{token}")`, or clear the cookies after creating the invite, and assert 200 with `{expires_at}`. The implementation itself is public (verified manually with a fresh client), this is a test fix only.
  Fixed: the 200 lookup now runs on a fresh unauthenticated `TestClient(app, headers={"Origin": …})`, so a regression that required authentication would fail; the remaining 404 cases still use the admin `client`.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 352 passed (1 deselected), frontend 238 passed (30 files), mypy/ruff clean, build green
- No findings. `test_invite_lookup_public_and_invalid_cases` now performs the 200 lookup with a fresh unauthenticated `TestClient(app, ...)`, so the "without login" part of the criterion is actually covered; all acceptance criteria remain met.
