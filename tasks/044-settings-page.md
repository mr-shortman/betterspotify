# 044 Frontend: settings page

Status: done
Depends on: 038, 040
Milestone: M3

## Goal

`/settings` lets users change their password, turn volume normalization on/off, switch theme and language, and see and
revoke their active sessions.

## Background

- SPEC §6.2 "Settings", §6.3 (language), appendix B "Me".
- Sections:
  - Appearance: theme toggle Dark/Light, language select English/Deutsch/"Browser default" (`locale: null`). Changes are
    applied immediately (locale store, `<html>` class) and saved with `PATCH /api/me`; the answer replaces `["me"]`.
  - Playback: switch "Normalize volume" with the hint "Louder tracks are turned down. Has no effect on iPhone/iPad."
  - Password: current, new, repeat new (must match, ≥ 8 chars, checked client side before sending);
    `POST /api/me/password`; success message; `wrong_password` translated.
  - Sessions: list with a readable device name from the user agent (`describeUserAgent`: browser + OS, e.g. "Firefox on
    Linux", "Safari on iPhone", fallback "Unknown device"), last seen (relative), "This device" badge for `current`,
    "Sign out" button for the others (`DELETE /api/me/sessions/{id}`).
- The player normalization (task 036) reads `me.normalize_volume`, so updating `["me"]` is enough.

## Files

- `frontend/src/settings/SettingsPage.tsx` (new)
- `frontend/src/settings/userAgent.ts` (new): `describeUserAgent(ua: string | null): { browser: string; os: string } | null`
- `frontend/src/routes.tsx`: `/settings`
- `frontend/src/settings/settings.test.tsx`, `frontend/src/settings/userAgent.test.ts` (new)

## Acceptance criteria

- [x] `describeUserAgent` for a Firefox-on-Linux, Chrome-on-Android, Safari-on-iPhone and Edge-on-Windows UA string →
      the right browser and OS; null → null
- [x] Switching the theme to Light sets class `light` on `<html>` and sends `PATCH /api/me {"theme": "light"}`
- [x] Choosing Deutsch switches the UI texts to German at once and sends `{"locale": "de"}`
- [x] Password form with mismatching new passwords shows an error and sends nothing; a 403 shows the translated
      `wrong_password`
- [x] The current session has no sign-out button; another session's button sends the DELETE
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No user-agent parsing library (not a dependency): a few regexes are enough.

## Report

(written by the implementer)

**Changed files**

- `frontend/src/settings/userAgent.ts` (new): `describeUserAgent` with ordered regex lists (Edge before Chrome,
  Android/iPhone/iPad before Linux/macOS); `null` for `null` or unknown agents.
- `frontend/src/settings/SettingsPage.tsx` (new): appearance (theme buttons Dark/Light, language select with
  "Browser default" = `locale: null`), playback switch with hint, password form with client-side match/length check,
  session list with `describeUserAgent` device names, relative last seen, "This device" badge and sign-out.
- `frontend/src/settings/settings.test.tsx`, `frontend/src/settings/userAgent.test.ts` (new): tests for all
  acceptance criteria.
- `frontend/src/routes.tsx`: `/settings` renders `SettingsPage` instead of `ComingSoon`.

**Checks**

- `scripts/check.sh`: green (backend ruff/mypy/pytest and frontend typecheck/test/build all pass; frontend 249 tests
  in 32 files, including the 11 new settings tests).

**Acceptance criteria**: all met (checked above).

**Deviations / notes**

- No `types.ts` change was needed: `SessionInfo` already mirrors the sessions endpoint.
- The sessions query key is `["sessions"]` (not listed in AGENTS.md, but follows the "resource name first" rule).
- Theme and locale are applied immediately on interaction (html class / locale store) and re-synced from the `PATCH`
  answer, which replaces `["me"]`; `AppLayout` picks up `normalize_volume` from the updated `["me"]`.
- "Browser default" sends `{"locale": null}` and applies `detectLocale(null, navigator.language)` to the store.

## Rework 1

Changed `frontend/src/settings/SettingsPage.tsx` (`changePassword.onSuccess` invalidates the `["sessions"]` query) and
`frontend/src/settings/settings.test.tsx` (success case asserts the revoked session is gone after the refetch). `scripts/check.sh`
green: backend ruff/mypy/pytest pass, frontend typecheck/249 tests/build pass.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-02-14)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 249 passed in 32 files
- [x] `frontend/src/settings/SettingsPage.tsx:107` `changePassword.onSuccess`: changing the password ends all other sessions on the server (SPEC §8, appendix B `POST /api/me/password`), but the cached `["sessions"]` query is not invalidated, so the page keeps listing the deleted sessions with "Sign out" buttons (which then get 404 `session_not_found`). Expected: after a successful password change, `["sessions"]` is invalidated/refetched so only the current session remains. Add `void queryClient.invalidateQueries({ queryKey: ["sessions"] });` in `onSuccess` and extend the success case in `settings.test.tsx` to assert the sessions are refetched and the old session disappears. Fixed: added the `invalidateQueries(["sessions"])` call in `onSuccess`; the success-case test now mocks a refetch that drops the revoked session and asserts it disappears (no "Sign out" buttons, sessions fetched twice).

### Round 2 (DeepSeek, 2026-02-14)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 249 passed in 32 files
- Rework finding verified fixed: `changePassword.onSuccess` invalidates `["sessions"]`; the success-case test refetches and asserts the revoked session and its "Sign out" button disappear. No further findings.
