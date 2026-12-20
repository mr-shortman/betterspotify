# 046 Frontend: home page

Status: done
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

**Rework 1 (review round 1)**

- `frontend/src/home/HomePage.tsx`: the four rows are now built as one list in SPEC §6.2 order — Recently played,
  Recently added, Your playlists, Haven't heard in a while — and rendered from that single list; the playlist wrapper
  lost the fixed `w-40` (kept `shrink-0 snap-start`) so the flex item matches the 184 px `PlaylistCard` width.
- `frontend/src/home/home.test.tsx`: the "renders the four rows" test asserts the DOM order of the four level-2
  headings; a new test with only `recently_added` filled proves the other three rows and the welcome card stay hidden;
  the German greeting test freezes `Date` at 08:00 and asserts "Guten Morgen, ada" exactly.
- `scripts/check.sh`: green — backend 394 passed (1 deselected), frontend 275 passed (35 files), typecheck and vite
  build green.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 274 passed in 35 files, typecheck and vite build green
- [x] `frontend/src/home/HomePage.tsx:62-109` row order: the playlists row is rendered after `rediscover`, so the order is Recently played, Recently added, Haven't heard in a while, Your playlists. Goal and SPEC §6.2 list the four rows as Recently played, Recently added, Your playlists, Haven't heard in a while. Expected: render "Your playlists" between "Recently added" and "Haven't heard in a while". Fix the render order (keep the `rows` order or render the playlist row after the `recentlyAdded` row and before `rediscover`) and extend the "renders the four rows" test to assert the DOM order of the four headings. — Fixed: rows are built as one list in SPEC order (yourPlaylists between recentlyAdded and rediscover); the test asserts the DOM order of the four headings.
- [x] `frontend/src/home/HomePage.tsx:104` playlist wrapper: the wrapper has `w-40` (160 px) around `PlaylistCard`, whose own `p-3` (24 px) plus `PlaylistCover` `size={160}` make the card 184 px wide. The cover overflows the card background by 12 px on the right and sits flush against the next card's background instead of the 12 px gap. Expected: the flex item is as wide as the card (184 px), e.g. remove the fixed `w-40` and keep `shrink-0 snap-start`, so covers and cards align with a uniform gap. — Fixed: removed `w-40`, kept `shrink-0 snap-start`; the flex item now sizes to the 184 px card.
- [x] `frontend/src/home/home.test.tsx:142` `hides rows without items`: the test only covers the all-empty case, so the criterion "an empty row is not rendered" is not proven when other rows have content. Expected: add a test with e.g. `recently_added: [track(2)]` and the other rows empty that asserts "Recently added" and "Song 2" are rendered while "Recently played", "Your playlists" and "Haven't heard in a while" are not, and that the welcome card is not rendered. — Fixed: added the test with only `recently_added: [track(2)]` filled, asserting the other three headings and the welcome card are absent.
- [x] `frontend/src/home/home.test.tsx:188` German greeting test: `/Guten (Morgen|Tag|Abend), ada/` accepts every German greeting, so swapped time-of-day texts (e.g. "Guten Abend" at 08:00) would still pass. Expected: freeze `Date` at 08:00 with `vi.useFakeTimers({ toFake: ["Date"] })` like the English greeting test and assert `getByText("Guten Morgen, ada")`; ideally also check afternoon/evening or rely on the mapping test plus one exact German assertion. — Fixed: `Date` frozen at 08:00, exact assertion `getByText("Guten Morgen, ada")`; the greetingKey mapping tests cover the other time slots.

### Round 2 (DeepSeek, 2026-12-22)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), frontend 275 passed in 35 files, typecheck and vite build green
- No findings. All Round 1 findings verified fixed: row order is Recently played, Recently added, Your playlists, Haven't heard in a while with a DOM-order test; playlist wrapper sizes to the 184 px card; the partial-empty test proves empty rows and welcome card stay hidden when one row has items; the German greeting test freezes Date and asserts "Guten Morgen, ada" exactly.
