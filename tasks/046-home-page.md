# 046 Frontend: home page

Status: open
Depends on: 045, 043
Milestone: M3

## Goal

`/` shows the four home rows: recently played, recently added, your playlists and "Haven't heard in a while", each as a
horizontally scrollable row of cards.

## Background

- SPEC §6.2 "Home", appendix B `GET /api/home` (key `["home"]`).
- Greeting heading by time of day ("Good morning/afternoon/evening, {username}"; German "Guten Morgen/Tag/Abend").
- Track cards (160 px): cover 600 px source, title, artist; hover/focus shows a play button; click plays the row as
  context (`playContext(row, index, {type: "tracks", id: null})`); the `TrackMenu` is available on the card (button).
- Playlist cards: `PlaylistCard` from task 032, link to the playlist.
- Rows with no items are hidden; all empty (new server) → a welcome card with a button to `/import`.
- Row: heading + horizontally scrolling flex container with `snap-x`, scroll buttons (chevrons) on desktop.

## Files

- `frontend/src/home/HomePage.tsx`, `frontend/src/home/TrackCard.tsx`, `frontend/src/home/Row.tsx` (new)
- `frontend/src/home/greeting.ts` (new): `greetingKey(hour: number): "morning" | "afternoon" | "evening"` (5–11 morning,
  12–17 afternoon, else evening)
- `frontend/src/routes.tsx`: index → `HomePage`
- `frontend/src/home/home.test.tsx` (new)

## Acceptance criteria

- [ ] `greetingKey(8)` → morning, `(14)` → afternoon, `(22)` and `(3)` → evening
- [ ] Rows render the tracks of the API answer; an empty row is not rendered; all empty → welcome card with a link to
      `/import`
- [ ] Clicking the second card of "Recently added" plays that row starting at index 1
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No carousel library.

## Report

(written by the implementer)

## Review

(written by the reviewer)
