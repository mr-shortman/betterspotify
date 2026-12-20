# 028 Custom playlist covers

Status: done
Depends on: 027
Milestone: M2

## Goal

Playlist owners can upload a custom cover image, which is stored as a 600 px square JPEG, served behind login and can be
removed again (back to the collage).

## Background

- SPEC §4 (file layout `covers/playlist_{id}.jpg`), appendix B cover endpoints.
- Upload: multipart field `file`, max 5 MB (read at most 5 MB + 1 byte; more → 413 `too_large`). Accept only JPEG
  (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`) or WebP (`RIFF` + 4 bytes + `WEBP`) by magic bytes, independent of the
  declared content type; else 400 `invalid_image`. Write to `paths.tmp_dir(settings) / f"upload_{uuid}"`, run
  `media.square_jpeg(tmp, dest, 600)`, delete the temp file; a `MediaError` → 400 `invalid_image`. Set
  `cover_path = paths.playlist_cover_rel_path(id)`, `touch`, return `Playlist`.
- GET: visible playlists only; no custom cover → 404 `cover_not_found`; `image/jpeg`, `Cache-Control: private, no-cache`
  (the file can change).
- DELETE: owner; removes the file (ignore missing) and sets `cover_path = None`, `touch`, 204.
- Deleting a playlist also deletes its cover file.

## Files

- `backend/src/betterspotify/api/playlists.py`: `GET/PUT/DELETE /api/playlists/{id}/cover`; delete the cover file in
  `DELETE /api/playlists/{id}`
- `backend/tests/test_playlist_cover.py` (new): images from `media_helpers.make_image` (png and jpg)

## Acceptance criteria

- [x] Upload a 800×400 PNG → 200 `has_custom_cover: true`; the stored file is a 600×600 JPEG
- [x] Upload a text file named `x.png` with content type `image/png` → 400 `invalid_image`
- [x] Upload of 5 MB + 1 byte → 413 `too_large`
- [x] Non-owner (collaborator) upload → 403 `forbidden`; others' private playlist → 404
- [x] GET returns `image/jpeg` for a visible playlist; 404 `cover_not_found` without cover
- [x] DELETE cover → file gone, `has_custom_cover: false`; DELETE playlist → cover file gone
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Pillow; ffmpeg via `media.square_jpeg` only.
- Do not trust the client's content type or file name.

## Report

(written by the implementer)

### Changed files

- `backend/src/betterspotify/api/playlists.py`: added `GET/PUT/DELETE /api/playlists/{id}/cover` (magic-byte image check,
  5 MB limit read in chunks, `media.square_jpeg` to a 600 px JPEG in `covers/playlist_{id}.jpg`, temp upload file
  removed in `finally`); `DELETE /api/playlists/{id}` now also deletes the custom cover file.
- `backend/tests/test_playlist_cover.py` (new): 9 tests from the acceptance criteria, images via
  `media_helpers.make_image`/`image_size`.

### Check commands

- `scripts/check.sh`: green — backend format/lint/mypy clean, 311 backend tests passed, frontend typecheck and 77 tests passed, build ok.

### Acceptance criteria

All met (checked above):

- Upload 800×400 PNG → 200 with `has_custom_cover: true`, stored file is a 600×600 JPEG (`test_upload_png_becomes_600px_jpeg`).
- Text file named `x.png` with `image/png` → 400 `invalid_image` (`test_upload_rejects_non_image_despite_png_name`).
- 5 MB + 1 byte → 413 `too_large` (`test_upload_rejects_too_large`); exactly 5 MB passes the size check and then fails the magic check with 400 (`test_upload_accepts_exactly_5mb_prefix_of_jpeg_magic`).
- Collaborator upload → 403 `forbidden`; others' private playlist GET/PUT/DELETE → 404 `playlist_not_found` (`test_upload_permission_matrix`).
- GET returns `image/jpeg` + `Cache-Control: private, no-cache` for a visible playlist; 404 `cover_not_found` without cover.
- DELETE cover removes the file and sets `has_custom_cover: false`; DELETE playlist removes the cover file.

### Deviations and open questions

- The upload endpoint is `async` because `UploadFile.read` is async; all other playlist endpoints stay sync.
- No deviations from the task otherwise.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-02-19)
Checks: scripts/check.sh green, backend 311 passed, frontend 77 passed
- No findings.
