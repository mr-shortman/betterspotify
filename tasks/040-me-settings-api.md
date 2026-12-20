# 040 Settings API: preferences, password, sessions

Status: open
Depends on: 039
Milestone: M3

## Goal

Users change their language, theme and normalization setting, their password (which ends all other sessions), and see
and revoke their active sessions.

## Background

- SPEC §6.2 "Settings", §8 (password change ends other sessions), appendix B "Me".
- `PATCH /api/me`: `locale` in `en`/`de`/null, `theme` in `dark`/`light`, `normalize_volume` bool; only fields present
  are applied; returns `Me`.
- `POST /api/me/password`: wrong `current_password` → 403 `wrong_password`; new password validated (422
  `password_too_short`); store the new hash, `delete_user_sessions(db, user.id, except_id=current_session.id)`, 204.
- Sessions list: the user's sessions (not expired), newest `last_seen_at` first, `current` = the request's session.
  `DELETE /api/me/sessions/{id}`: only own sessions, else 404 `session_not_found`; deleting the current session is allowed
  (= logout without clearing the cookie; the next request is 401).

## Files

- `backend/src/betterspotify/api/me.py` (new)
- `backend/tests/test_me.py` (new)

## Acceptance criteria

- [ ] `PATCH /api/me {"locale": "de", "theme": "light"}` → `Me` with both; `{"locale": null}` resets the locale;
      `{"theme": "blue"}` → 422
- [ ] Password change with the wrong current password → 403 `wrong_password`; with the right one → 204, login with the
      new password works, the old one fails; a second logged-in client of the same user gets 401 afterwards, the
      changing client stays logged in
- [ ] Sessions list shows two sessions for a user logged in twice, exactly one with `current: true`
- [ ] Deleting the other session → that client gets 401; deleting another user's session id → 404 `session_not_found`
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No username change, no account self-deletion (not in the spec).

## Report

(written by the implementer)

## Review

(written by the reviewer)
