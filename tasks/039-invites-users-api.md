# 039 Invites, registration and user management API

Status: open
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

- [ ] Admin creates an invite → 201 with `url` ending in `/register?token=<token>` and `expires_at` ≈ now + 7 days; a
      user → 403 `forbidden`
- [ ] `GET /api/auth/invite/{token}` without login → 200 `{expires_at}`; after use, after expiry (set `expires_at` in the
      past) and for an unknown token → 404 `invite_invalid`
- [ ] Register → 201 `Me` with role `user` and a session cookie; second register with the same token → 404
      `invite_invalid`; taken username → 409 `username_taken` and the invite stays unused
- [ ] Register is rate limited (6th attempt per minute → 429)
- [ ] `GET /api/invites` lists only open invites; `DELETE` removes one; unknown → 404 `invite_invalid`
- [ ] Promote a user → `role: "admin"`; demote the only admin → 409 `last_admin`
- [ ] Delete user B (with a playlist, a like, a job, an imported track): B's playlist, like and job are gone; the track
      stays with `added_by` null; B's sessions are gone (B's client gets 401)
- [ ] Admin deletes self → 409 `cannot_delete_self`; unknown id → 404 `user_not_found`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No e-mail sending. No open registration.

## Report

(written by the implementer)

## Review

(written by the reviewer)
