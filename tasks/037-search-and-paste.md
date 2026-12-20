# 037 Frontend: search page, link detection, global paste

Status: done
Depends on: 036, 026
Milestone: M2

## Goal

`/search` searches as you type over tracks, artists, albums and playlists; a pasted YouTube link is recognized and can be
imported directly. Pressing Ctrl+V with a YouTube link anywhere outside a text field opens the import with it.

## Background

- SPEC §6.2 "Search", "Import" (Ctrl+V anywhere), appendix B `GET /api/search`.
- Input `id="search-input"`, autofocus, debounced 200 ms, query in the URL (`/search?q=…`, replace history entry) so
  back/forward works. Key `["search", q]`, `placeholderData: keepPreviousData`.
- Results: Tracks (`TrackTable`, top 20, play context `{type: "search", id: null}`), Artists (chips/links), Albums
  (cards), Playlists (cards). Sections without results are hidden; nothing found → "No results for "q"".
- `youtube` result: a card "YouTube link detected" with the kind and a button "Import" → navigate to
  `/import?url=<encoded q>`.
- Global paste (`usePasteImport` in `AppLayout`): `paste` event on `window`; ignore when the target is editable; read
  `clipboardData.getData("text")`; if `looksLikeYoutubeUrl` → navigate to `/import?url=<encoded>`.

## Files

- `frontend/src/search/SearchPage.tsx` (new)
- `frontend/src/import/usePasteImport.ts` (new)
- `frontend/src/layout/AppLayout.tsx`: mount `usePasteImport()`
- `frontend/src/routes.tsx`: `/search`
- `frontend/src/search/search.test.tsx`, `frontend/src/import/usePasteImport.test.tsx` (new)

## Acceptance criteria

- [x] Typing "hal" sends one request `/api/search?q=hal` after 200 ms (fake timers), not one per key
- [x] Track results play with context `{type: "search", id: null}`
- [x] A `youtube` answer shows the import card; its button navigates to `/import?url=…`
- [x] Empty result shows the no-results text with the query
- [x] Paste of `https://youtu.be/dQw4w9WgXcQ` on the body navigates to `/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ`;
      paste into an input does nothing; paste of plain text does nothing
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No search request for an empty query.

## Report

### Changed files

- `frontend/src/search/SearchPage.tsx` (new): debounced (200 ms) search page with `id="search-input"`, autofocus,
  query in the URL (replaced history entry), `keepPreviousData`, sections for tracks (top 20, `TrackTable`, play
  context `{type: "search", id: null}`), artists (chips), albums and playlist cards; YouTube card with kind and
  Import button → `/import?url=…`; no-results text with the query; empty sections hidden; no request for empty query.
- `frontend/src/import/usePasteImport.ts` (new): `paste` listener on `window`, ignores editable targets, uses
  `looksLikeYoutubeUrl`, navigates to `/import?url=<encoded>`.
- `frontend/src/layout/AppLayout.tsx`: mounts `usePasteImport()`.
- `frontend/src/routes.tsx`: `/search` renders `SearchPage` instead of `ComingSoon`.
- `frontend/src/search/search.test.tsx` (new): 7 tests (debounce with fake timers, no request for empty query,
  play context, sections shown/hidden, YouTube card navigation, no-results text).
- `frontend/src/import/usePasteImport.test.tsx` (new): 3 tests (body paste navigates, input paste ignored, plain
  text ignored).

### Check commands

- `scripts/check.sh`: green — backend 339 passed, frontend 215 passed (28 files), mypy and ruff clean, frontend
  build ok.

### Acceptance criteria

All met (checked above). Debounce verified with fake timers: three keystrokes produce zero requests until 200 ms
elapse, then exactly one request with `q=hal`; further typing within the window resets the timer. Paste test asserts
the exact encoded URL `/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ`.

### Rework 1

Changed `frontend/src/search/SearchPage.tsx` (result is undefined when the trimmed URL query is empty, so no result
sections or YouTube card stay visible after clearing the input; German placeholder "throughsuchen" → "durchsuchen") and
`frontend/src/search/search.test.tsx` (new test: search "hal" shows "Song 1", clearing the input removes it and the
"Tracks" section). `scripts/check.sh`: green — backend 339 passed, frontend 216 passed (28 files), mypy and ruff clean,
frontend build ok.

### Deviations and open questions

- The task says the query goes into the URL with a *replaced* history entry "so back/forward works"; replaced
  entries do not create back/forward steps between queries, but the task explicitly asked for `replace`, so that is
  what is implemented. Back/forward still works for other page transitions.
- The track section slices to 20 client-side as a safety net although the backend already caps each group at 20.
- Error display on a failed search request uses `errorMessage` (not required by the task, but consistent with other
  pages).

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 215 passed (28 files), build green
- [x] `frontend/src/search/SearchPage.tsx:81` `placeholderData: keepPreviousData`: after clearing the search input (query becomes empty, e.g. from `/search?q=hal` to `/search`), the disabled `["search", ""]` query still receives the previous query's data through `keepPreviousData`, so the old track/artist/album/playlist sections stay visible with an empty input. Expected: when `urlQuery.trim()` is empty, no result sections (and no YouTube card) are rendered. Concrete test: render `/search`, search "hal" with track result "Song 1", clear the input, advance 200 ms, assert "Song 1"/"Tracks" is gone. Fix: treat result as undefined when `urlQuery.trim().length === 0` (e.g. `const result = urlQuery.trim() ? query.data : undefined;`). Fixed: result is now undefined for an empty query, so no sections or YouTube card render; added the requested test (search "hal", clear input, assert "Song 1"/"Tracks" gone).
- [x] `frontend/src/search/SearchPage.tsx:32` German placeholder: `"Titel, Künstler, Alben und Playlists throughsuchen"` contains the non-word "throughsuchen". Expected: `"Titel, Künstler, Alben und Playlists durchsuchen"`. Fixed: placeholder corrected to "durchsuchen".

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 216 passed (28 files), mypy/ruff clean, build green
- [x] `frontend/src/search/SearchPage.tsx:84` `placeholderData: keepPreviousData`: old results stayed visible after clearing the input. Fixed: `result` is now `undefined` when `urlQuery.trim()` is empty, and the new test "clears results when the input is emptied" covers "hal" → clear → "Song 1"/"Tracks" gone.
- [x] `frontend/src/search/SearchPage.tsx:32` German placeholder typo "throughsuchen". Fixed: now "durchsuchen".
No remaining findings. Acceptance criteria met.
