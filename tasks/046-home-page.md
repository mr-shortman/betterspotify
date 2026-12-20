# 046 Frontend: home page

Status: in review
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

- [x] `greetingKey(8)` → morning, `(14)` → afternoon, `(22)` and `(3)` → evening
- [x] Rows render the tracks of the API answer; an empty row is not rendered; all empty → welcome card with a link to
      `/import`
- [x] Clicking the second card of "Recently added" plays that row starting at index 1
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No carousel library.

## Report

(written by the implementer)

**Changed files**

- `frontend/src/home/greeting.ts` (new): `greetingKey(hour)` — 5–11 morning, 12–17 afternoon, else evening.
- `frontend/src/home/TrackCard.tsx` (new): 160 px card (cover 600 px source, title, artist), play badge on hover/focus,
  `TrackMenu` button on the card, click calls `onPlay`.
- `frontend/src/home/Row.tsx` (new): heading + horizontally scrolling `snap-x` flex container; desktop-only chevron
  scroll buttons (`hidden md:flex`).
- `frontend/src/home/HomePage.tsx` (new): `GET /api/home` with key `["home"]`, greeting heading from `useMe` username
  and local hour, the four rows (empty rows hidden), welcome card with a button to `/import` when all rows are empty.
- `frontend/src/home/home.test.tsx` (new): tests for the acceptance criteria below.
- `frontend/src/routes.tsx`: index route → `HomePage`.

**Check commands**

- `scripts/check.sh`: green — backend 394 passed, frontend 274 passed (35 files), typecheck and vite build green.

**Acceptance criteria**

- `greetingKey(8)` → morning, `(14)` → afternoon, `(22)` and `(3)` → evening: met (unit tests, including bounds
  5/11/12/17/18/4).
- Rows render the API tracks; empty row hidden; all empty → welcome card linking to `/import`: met (tests render the
  rows, hide empty ones, and the welcome button navigates to `/import`).
- Clicking the second card of "Recently added" plays that row from index 1: met (test asserts queue ids `[2, 3]`,
  `index === 1`, context `{ type: "tracks", id: null }` via the player store).
- Texts in both languages: met (`defineMessages` en/de; German test covers greeting, row headings).
- `scripts/check.sh` green: met.

**Deviations and open questions**

- None. Playlist cards are wrapped in a 160 px snap container so they align with the track cards in the row.

## Review

(written by the reviewer)
