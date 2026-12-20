# 044 Frontend: settings page

Status: in review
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

## Review

(written by the reviewer)
