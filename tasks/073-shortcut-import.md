# 073 Endpoint for the iOS shortcut

Status: done
Depends on: 056, 072
Milestone: M5

## Goal

`POST /api/shortcut/import` with an API token imports the YouTube link that the iOS share sheet sends and answers with the title
for the notification.

## Background

- SPEC §3.8, §8 "CSRF", appendix B "API tokens and shortcut".
- `api/shortcut.py` (new), prefix `/api/shortcut`, `POST /import`, status 201, body `{url: str}` (1–2000 characters), user from
  `token_user`.
- `find_youtube_url(text: str) -> str` in `youtube_url.py`: the first `https?://` run without whitespace that contains
  `youtube.com` or `youtu.be`, without trailing `.,)`; none → the stripped text (so `parse_youtube_url` decides). Same rule as
  `extractYoutubeUrl` in the frontend.
- Mode: `parse_youtube_url` → kind `playlist` → `"playlist"`, else (`video`, `needs_choice`) → `"video"`. `UrlError` → 400 with its code.
  Then `create_import(...)` as `POST /api/import` does.
- `api/imports.py`: move the event publishing and `worker.wake()` out of `create_import_job` into
  `publish_import(request: Request, job: ImportJob, tracks: list[Track], user: User) -> None` and use it in both places.
- Response `{title, kind, already_in_library}`: `job.title`; `job.type`; true only for a video whose single item is `reused`.
- `OriginCheckMiddleware`: the path `/api/shortcut/import` (exact match) is not checked. That is safe because the endpoint ignores
  cookies and a foreign page cannot know the token. A constant `_TOKEN_PATHS = frozenset({"/api/shortcut/import"})` with a
  short comment why.

## Files

- New: `backend/src/betterspotify/api/shortcut.py`, `backend/tests/test_shortcut.py`
- `backend/src/betterspotify/api/imports.py`, `backend/src/betterspotify/middleware.py`,
  `backend/src/betterspotify/youtube_url.py`
- `backend/tests/test_youtube_url.py`: cases for `find_youtube_url`

## Acceptance criteria

- [x] Client without cookie and without `Origin`, valid token, `{url: "https://youtu.be/<known fake id>"}` → 201 with the title,
      `kind: "video"`, `already_in_library: false`; the job belongs to the token's user; `job` and `track` events are
      published and the worker is woken
- [x] The same link again after the import → `already_in_library: true`
- [x] A video link with a list parameter → `kind: "video"`; a playlist link → `kind: "playlist"` and a new playlist
- [x] `{url: "Look at this: https://youtu.be/dQw4w9WgXcQ."}` imports `dQw4w9WgXcQ`
- [x] No or wrong token → 401, also with a valid session cookie; `https://example.com` → 400 `unsupported_url`; unknown video → 422
      `video_unavailable`
- [x] `POST /api/import` without `Origin` is still refused with 403 `bad_origin`, and so is `POST /api/shortcut/import/x`
- [x] The existing import tests pass unchanged
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No CORS headers.
- No Spotify links (SPEC §3.8).
- Do not accept the token as a query parameter (it would end up in logs).

## Report

- `backend/src/betterspotify/youtube_url.py`: added `find_youtube_url` extracting the first YouTube URL from free text and stripping trailing `.,)`, falling back to the stripped text.
- `backend/src/betterspotify/api/imports.py`: extracted `publish_import(request, job, tracks, user)` with the job/track event publishing and `worker.wake()`, used by `create_import_job`.
- `backend/src/betterspotify/api/shortcut.py`: new `POST /api/shortcut/import` endpoint authenticating via `token_user`, parsing the extracted link, delegating to `create_import` based on its kind, publishing through `publish_import`, and returning `{title, kind, already_in_library}`.
- `backend/src/betterspotify/middleware.py`: exempted the exact path `/api/shortcut/import` from the Origin check via `_TOKEN_PATHS`, with a comment explaining why it is safe.
- `backend/tests/test_shortcut.py`: covers token auth, job ownership, events and worker wake, repeated link, video-with-list and playlist modes, URL extraction from text, error codes, body validation and Origin checks.
- `backend/tests/test_youtube_url.py`: added `find_youtube_url` cases matching the frontend extraction rule.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), mypy and ruff clean, frontend 291 passed, typecheck and build green.

Acceptance criteria:
- Client without cookie/Origin and a valid token gets 201 with title, `kind: "video"`, `already_in_library: false`; the job belongs to the token user; job and track events are published and the worker is woken — met.
- The same link again reports `already_in_library: true` — met.
- A video link with a list parameter yields `kind: "video"`; a playlist link yields `kind: "playlist"` and creates a new private playlist — met.
- Text containing `https://youtu.be/dQw4w9WgXcQ.` imports that video — met.
- Missing or wrong token gives 401 even with a valid session cookie; `https://example.com` gives 400 `unsupported_url`; unknown video gives 422 `video_unavailable` — met.
- `POST /api/import` without Origin and `POST /api/shortcut/import/x` without Origin are both refused with 403 `bad_origin` — met.
- Existing import tests pass unchanged — met.
- `scripts/check.sh` is green — met.

Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 291 passed (37 files)
No findings. All acceptance criteria met and covered by tests in `backend/tests/test_shortcut.py` and
`backend/tests/test_youtube_url.py`; endpoint, `publish_import`, middleware exemption and `find_youtube_url` match the task and
SPEC §3.8, §8, appendix B. Changes are limited to the named files; existing import tests unchanged.

