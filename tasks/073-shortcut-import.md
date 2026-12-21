# 073 Endpoint for the iOS shortcut

Status: open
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

- [ ] Client without cookie and without `Origin`, valid token, `{url: "https://youtu.be/<known fake id>"}` → 201 with the title,
      `kind: "video"`, `already_in_library: false`; the job belongs to the token's user; `job` and `track` events are
      published and the worker is woken
- [ ] The same link again after the import → `already_in_library: true`
- [ ] A video link with a list parameter → `kind: "video"`; a playlist link → `kind: "playlist"` and a new playlist
- [ ] `{url: "Look at this: https://youtu.be/dQw4w9WgXcQ."}` imports `dQw4w9WgXcQ`
- [ ] No or wrong token → 401, also with a valid session cookie; `https://example.com` → 400 `unsupported_url`; unknown video → 422
      `video_unavailable`
- [ ] `POST /api/import` without `Origin` is still refused with 403 `bad_origin`, and so is `POST /api/shortcut/import/x`
- [ ] The existing import tests pass unchanged
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No CORS headers.
- No Spotify links (SPEC §3.8).
- Do not accept the token as a query parameter (it would end up in logs).

## Report

(written by the implementer)

## Review

(written by the reviewer)
