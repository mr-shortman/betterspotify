# 037 Frontend: search page, link detection, global paste

Status: open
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

- [ ] Typing "hal" sends one request `/api/search?q=hal` after 200 ms (fake timers), not one per key
- [ ] Track results play with context `{type: "search", id: null}`
- [ ] A `youtube` answer shows the import card; its button navigates to `/import?url=…`
- [ ] Empty result shows the no-results text with the query
- [ ] Paste of `https://youtu.be/dQw4w9WgXcQ` on the body navigates to `/import?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ`;
      paste into an input does nothing; paste of plain text does nothing
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No search request for an empty query.

## Report

(written by the implementer)

## Review

(written by the reviewer)
