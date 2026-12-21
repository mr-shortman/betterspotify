# 085 Mobile track list: show only the essential columns plus the menu

Status: done
Depends on: –
Milestone: M6

## Goal

On mobile (below the `md` breakpoint) a track row shows only cover, title/artist and the ⋮ (MoreHorizontal) menu; the
Like (heart) and duration columns are hidden on mobile and remain on desktop. The like action stays available via the
⋮ menu (it already has a like/unlike entry).

## Background

`frontend/src/tracks/TrackTable.tsx` already hides the number, album and added columns on mobile
(`hidden … md:table-cell`). The Like button `<td>` and the duration `<td>` are rendered unconditionally. This duplicates
the menu's like action and clutters the row on small screens.

## Files

- `frontend/src/tracks/TrackTable.tsx`: add `hidden md:table-cell` to the Like-button `<td>` and the duration `<td>`
  (keep the ⋮ actions column visible on mobile).
- `frontend/src/tracks/TrackTable.test.tsx`: adjust/add assertions for the responsive classes.

## Acceptance criteria

- [x] On mobile the Like button and duration cells carry `hidden md:table-cell` (or equivalent) and the actions column
      does not.
- [x] Desktop rendering is unchanged (like and duration still shown).
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not remove the like action from the menu or the store.
- Do not change playback/touch behaviour.

## Report

- `frontend/src/tracks/TrackTable.tsx`: added `hidden md:table-cell` to the Like-button and duration `<td>` cells; the
  actions column stays visible on mobile.
- `frontend/src/tracks/TrackTable.test.tsx`: updated the responsive-column test to expect five hidden cells and assert
  the Like and duration cells hide below `md` while the actions cell remains visible.
- `scripts/check.sh`: green (backend: 555 passed, 1 deselected; frontend: 430 passed; build succeeded).
- Acceptance criteria:
  - On mobile the Like button and duration cells carry `hidden md:table-cell` and the actions column does not: met.
  - Desktop rendering is unchanged (like and duration still shown): met.
  - `scripts/check.sh` green: met.
- Deviations from the task: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 430 passed, build succeeded
- No findings. Like and duration cells carry `hidden md:table-cell`, actions cell stays visible; test asserts it and desktop markup unchanged.
