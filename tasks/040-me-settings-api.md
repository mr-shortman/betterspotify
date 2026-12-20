# 040 Settings API: preferences, password, sessions

Status: done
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

- [x] `PATCH /api/me {"locale": "de", "theme": "light"}` → `Me` with both; `{"locale": null}` resets the locale;
      `{"theme": "blue"}` → 422
- [x] Password change with the wrong current password → 403 `wrong_password`; with the right one → 204, login with the
      new password works, the old one fails; a second logged-in client of the same user gets 401 afterwards, the
      changing client stays logged in
- [x] Sessions list shows two sessions for a user logged in twice, exactly one with `current: true`
- [x] Deleting the other session → that client gets 401; deleting another user's session id → 404 `session_not_found`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No username change, no account self-deletion (not in the spec).

## Report

(written by the implementer)

**Changed files**

- `backend/src/betterspotify/api/me.py` (new): `PATCH /api/me` (only present fields; `locale: null` resets; theme and
  normalize_volume reject explicit null), `POST /api/me/password` (403 `wrong_password`, 422 `password_too_short`,
  `delete_user_sessions` except the current one), `GET /api/me/sessions` (unexpired, newest `last_seen_at` first,
  `current` flag), `DELETE /api/me/sessions/{id}` (own only, else 404 `session_not_found`; current allowed).
- `backend/tests/test_me.py` (new): 9 tests covering all acceptance criteria plus `locale: "fr"`, `theme: null`,
  short new password and deleting the current session.

**Check commands**

- `scripts/check.sh`: green — backend 361 passed, 1 deselected (network), mypy clean, ruff clean, frontend 238 passed, build ok.

**Acceptance criteria**: all met (checked above).

**Deviations / notes**

- The spec does not say what `{"theme": null}` or `{"normalize_volume": null}` should do; both are rejected with 422
  `validation_error` (only `locale` has a documented null reset). `GET /api/me/sessions` breaks `last_seen_at` ties
  by id descending so the order is deterministic.
- No frontend types were added: `frontend/src/lib/types.ts` has no `Me` session types yet; task 044 (settings page)
  can add them when it consumes the API.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 361 passed (1 deselected), frontend 238 passed (30 files), mypy/ruff clean, build green
- No findings. All acceptance criteria are met and covered by tests; only the named files were added/changed, no new dependencies, error codes and response shapes match SPEC appendix B/C, and the documented deviations (`theme`/`normalize_volume` null rejected with 422, deterministic tie-break on `last_seen_at`) are sensible.
