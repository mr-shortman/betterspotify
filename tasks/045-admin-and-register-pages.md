# 045 Frontend: admin area and registration page

Status: done
Depends on: 044, 041, 039
Milestone: M3

## Goal

Admins manage users and invites, see storage, all import jobs, yt-dlp version and cookies on `/admin`; invited people
create their account on `/register?token=…`.

## Background

- SPEC §2, §3.5, §6.2 "Admin", appendix B "Invites and users", "Admin", register endpoints.
- `/admin` sections (key prefix `["admin", …]`):
  - Users: table username, role, tracks, created; role select (User/Admin, `PATCH`), delete (`ConfirmDialog` that says
    playlists/likes/history are deleted and tracks stay); own row without delete; `last_admin`/`cannot_delete_self`
    translated.
  - Invites: "Create invite" → shows the link in a read-only input with a "Copy" button
    (`navigator.clipboard.writeText`, on failure select the input text and show "Press Ctrl+C to copy"); list of open
    invites with expiry and a revoke button.
  - Storage: audio, covers, database, backups, disk free/total as human-readable sizes (`formatBytes`: B, KB, MB, GB,
    TB with 1 decimal, base 1024) and a simple usage bar; track counts by status.
  - yt-dlp: version, last check, last update, last successful download, "Update yt-dlp" button
    (`POST /api/admin/ytdlp/update`, shows old → new and, if `restart_pending`, "The server restarts when running
    downloads are finished."), restart pending badge.
  - Cookies: present/uploaded at, upload (`<input type="file" accept=".txt,text/plain">` → `PUT` as `FormData`), remove;
    hint why cookies help (age restriction, bot check).
  - Jobs: `JobList` (from task 018) with `scope=all`, showing the user name per job.
  - Server: `max_parallel_downloads`, `public_url`, last backup.
- Register page (public route): `GET /api/auth/invite/{token}`; invalid → message `invite_invalid` with a link to
  `/login`; valid → username/password/repeat form → `POST /api/auth/register?token=` → set `["me"]` and navigate to `/`.

## Files

- `frontend/src/admin/AdminPage.tsx`, `frontend/src/admin/UsersSection.tsx`, `InvitesSection.tsx`,
  `StorageSection.tsx`, `YtdlpSection.tsx`, `CookiesSection.tsx` (new)
- `frontend/src/import/JobList.tsx`: prop `scope: "mine" | "all"`, shows the user name when `all`
- `frontend/src/lib/format.ts`: `formatBytes(n: number): string`
- `frontend/src/auth/RegisterPage.tsx` (new)
- `frontend/src/routes.tsx`: `/admin` → `AdminPage` (admin guard stays), `/register` public
- `frontend/src/admin/admin.test.tsx`, `frontend/src/auth/register.test.tsx` (new); extend `frontend/src/lib/format.test.ts`

## Acceptance criteria

- [x] `formatBytes(0)` → `0 B`, `1536` → `1.5 KB`, `5 * 1024 ** 3` → `5.0 GB` — implemented in `lib/format.ts`, tested in `format.test.ts`
- [x] Creating an invite shows its URL; Copy calls `navigator.clipboard.writeText` with it — tested in `admin.test.tsx` (incl. fallback when the clipboard rejects)
- [x] Changing a role sends `PATCH /api/users/{id} {"role": "admin"}`; a 409 `last_admin` shows the translated text — tested in `admin.test.tsx`
- [x] The admin's own row has no delete button — tested in `admin.test.tsx`; delete asks via `ConfirmDialog` first
- [x] Update yt-dlp shows the new version and the restart note when `restart_pending` — tested in `admin.test.tsx`
- [x] Register with an invalid token shows the invalid-invite message; a valid flow posts and navigates to `/` — tested in `register.test.tsx`
- [x] Texts in both languages — every component uses `defineMessages` with en and de keys
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No charts library; the usage bar is a div.

## Report

**Changed files**

- `frontend/src/lib/format.ts`: added `formatBytes` (base 1024, one decimal above bytes, clamped at 0).
- `frontend/src/lib/format.test.ts`: added `formatBytes` cases (`0 B`, `512 B`, `1.0 KB`, `1.5 KB`, `5.0 GB`, `3.0 TB`).
- `frontend/src/import/JobList.tsx`: new required prop `scope: "mine" | "all"`; query key `["jobs", scope]`, fetch `?scope=…`, retry invalidates the same key; shows `job.user.username` when `all` (the `Job` type already had `user`).
- `frontend/src/import/ImportPage.tsx`: passes `scope="mine"`.
- `frontend/src/admin/AdminPage.tsx` (new): fetches `["admin", "stats"]` from `/api/admin/stats`; renders Users, Invites, Storage, yt-dlp, Cookies, all jobs (`JobList scope="all"`) and an inline Server section (max parallel downloads, public URL, last backup).
- `frontend/src/admin/UsersSection.tsx` (new): user table (username, role select, tracks, created); role change via `PATCH /api/users/{id}`, delete via `ConfirmDialog` explaining playlists/likes/history are deleted and tracks stay; own row has no delete button; `last_admin`/`cannot_delete_self` shown translated.
- `frontend/src/admin/InvitesSection.tsx` (new): create invite shows the URL in a read-only input; Copy uses `navigator.clipboard.writeText`, on failure selects the input text and shows "Press Ctrl+C to copy"; open invites listed with expiry and revoke.
- `frontend/src/admin/StorageSection.tsx` (new): audio/covers/database/backups sizes via `formatBytes`, disk free/total, usage bar as a div (no chart library), track counts by status.
- `frontend/src/admin/YtdlpSection.tsx` (new): version, last check/update, last successful download, update button showing `{old} → {new}` plus the restart note when `restart_pending`, restart-pending badge.
- `frontend/src/admin/CookiesSection.tsx` (new): status and uploaded-at, `<input type="file" accept=".txt,text/plain">` uploaded as `FormData` via `PUT`, remove button, hint about age restriction and bot check.
- `frontend/src/auth/RegisterPage.tsx` (new): checks `GET /api/auth/invite/{token}`; invalid (or missing) token shows the translated `invite_invalid` message with a link to `/login`; valid shows username/password/repeat form, posts to `/api/auth/register?token=…`, sets `["me"]` and `["auth-status"]` and navigates to `/`.
- `frontend/src/routes.tsx`: `/admin` renders `AdminPage` inside the existing `AdminGuard`; `/register` added as a public route.
- `frontend/src/admin/admin.test.tsx`, `frontend/src/auth/register.test.tsx` (new): cover the acceptance criteria.

**Check results**

- `scripts/check.sh`: green — backend ruff/mypy/pytest passed, frontend typecheck, 264 tests passed (34 files), build ok.

**Deviations and notes**

- None from the task. Small choices: the register page also checks password match and minimum length client-side (like the settings page); API 422s are still translated via `errors.ts`. `formatBytes` clamps negative input to `0 B` (stats never go negative). The Server section lives inline in `AdminPage` because the task lists no separate file for it.
- No backend or dependency changes were needed; `AdminStats`, `AdminUser` and `Invite` types already existed.

**Rework 1**

Fixed both review findings from round 1 in `frontend/src/admin/InvitesSection.tsx` and `frontend/src/admin/admin.test.tsx`:
`handleCopy` now guards against a missing `navigator.clipboard` (synchronous `TypeError` on insecure origins) by wrapping
the call in `try`/`catch` and routing both failure paths through a shared `showCopyFallback` that selects the input and
shows "Press Ctrl+C to copy"; a failed revoke is now shown via `errorMessage` in an alert. Two new tests cover the
missing-clipboard fallback (asserts the fallback message and selected text) and a `404 invite_invalid` on revoke
(asserts the translated text in an alert). `scripts/check.sh` green: backend ruff/mypy/pytest passed, frontend typecheck,
266 frontend tests passed (34 files), build ok.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 264 passed in 34 files
- [x] `frontend/src/admin/InvitesSection.tsx:73` `handleCopy`: `navigator.clipboard.writeText(...)` is called unconditionally, but in an insecure origin `navigator.clipboard` is `undefined`, so it throws a synchronous `TypeError` instead of entering `.catch`; the input is not selected and "Press Ctrl+C to copy" is never shown (the comment even names insecure origins). Expected: when `navigator.clipboard` is absent (or `writeText` throws), select the link input and show the fallback message. Fix: guard with `if (!navigator.clipboard) { select + fallback; return; }` (or wrap in `try` and route both paths through the same fallback function), and add a test in `admin.test.tsx` that deletes `navigator.clipboard`, clicks Copy, and asserts "Press Ctrl+C to copy" and the selected text.
  → Fixed: `handleCopy` wraps the call in `try`/`catch` and routes both the sync throw (missing `navigator.clipboard`) and the rejected promise through a shared `showCopyFallback`; new test deletes `navigator.clipboard` and asserts the fallback message and selection.
- [x] `frontend/src/admin/InvitesSection.tsx:62` `revokeInvite`: a failed revoke (e.g. `404 invite_invalid` when the invite expired meanwhile) is silently ignored — `revokeInvite.isError` is never rendered, so the invite stays listed and the admin gets no feedback. Expected: render `errorMessage(revokeInvite.error, locale)` in an alert like the create error, and cover it with a test (stub `DELETE /api/invites/tok123` returning `404 invite_invalid`, click Revoke, assert the translated `invite_invalid` text appears).
  → Fixed: `revokeInvite.isError` renders `errorMessage(...)` in a `role="alert"` paragraph; new test stubs `DELETE /api/invites/tok123` with `404 invite_invalid` and asserts the translated text.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 266 passed in 34 files
- Rework findings verified fixed: `handleCopy` wraps `navigator.clipboard.writeText(...)` in `try`/`catch` and routes both the sync `TypeError` and rejected promise through `showCopyFallback` (selects input, shows "Press Ctrl+C to copy"); `revokeInvite.isError` renders `errorMessage(...)` in a `role="alert"`; tests cover both (missing clipboard API fallback and `404 invite_invalid` on revoke). No further findings.
