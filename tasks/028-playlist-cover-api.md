# 028 Custom playlist covers

Status: open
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

- [ ] Upload a 800×400 PNG → 200 `has_custom_cover: true`; the stored file is a 600×600 JPEG
- [ ] Upload a text file named `x.png` with content type `image/png` → 400 `invalid_image`
- [ ] Upload of 5 MB + 1 byte → 413 `too_large`
- [ ] Non-owner (collaborator) upload → 403 `forbidden`; others' private playlist → 404
- [ ] GET returns `image/jpeg` for a visible playlist; 404 `cover_not_found` without cover
- [ ] DELETE cover → file gone, `has_custom_cover: false`; DELETE playlist → cover file gone
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Pillow; ffmpeg via `media.square_jpeg` only.
- Do not trust the client's content type or file name.

## Report

(written by the implementer)

## Review

(written by the reviewer)
