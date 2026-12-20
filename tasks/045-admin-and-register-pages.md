# 045 Frontend: admin area and registration page

Status: open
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

- [ ] `formatBytes(0)` → `0 B`, `1536` → `1.5 KB`, `5 * 1024 ** 3` → `5.0 GB`
- [ ] Creating an invite shows its URL; Copy calls `navigator.clipboard.writeText` with it
- [ ] Changing a role sends `PATCH /api/users/{id} {"role": "admin"}`; a 409 `last_admin` shows the translated text
- [ ] The admin's own row has no delete button
- [ ] Update yt-dlp shows the new version and the restart note when `restart_pending`
- [ ] Register with an invalid token shows the invalid-invite message; a valid flow posts and navigates to `/`
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No charts library; the usage bar is a div.

## Report

(written by the implementer)

## Review

(written by the reviewer)
