# 078 Vertical-only drag & drop for queue and playlist reordering

Status: done
Depends on: –
Milestone: M6

## Goal

Reordering the queue and playlist tracks only ever moves items vertically: no horizontal drag and no horizontal
scrollbar while dragging.

## Background

`frontend/src/player/QueuePanel.tsx` and `frontend/src/playlists/SortableTrackTable.tsx` use dnd-kit
(`PointerSensor` + `verticalListSortingStrategy`) but no axis restriction, so a diagonal drag can move the item
horizontally / trigger horizontal scrolling. Add a local vertical-axis modifier — `@dnd-kit/modifiers` is **not**
installed and no new dependency may be added, so write it ourselves.

A dnd-kit modifier is `(args: { transform: Transform }) => Transform | null`. `restrictToVerticalAxis` returns
`{ ...transform, x: 0 }`.

## Files

- `frontend/src/lib/dndModifiers.ts` (new): `restrictToVerticalAxis` (typed against `@dnd-kit/core`'s `Modifier`).
- `frontend/src/player/QueuePanel.tsx`: pass `modifiers={[restrictToVerticalAxis]}` to its `DndContext`.
- `frontend/src/playlists/SortableTrackTable.tsx`: same for its `DndContext`.
- `frontend/src/lib/dndModifiers.test.ts` (new): unit test.

## Acceptance criteria

- [x] `restrictToVerticalAxis` keeps `y`/`scaleX`/`scaleY` and zeroes `x` (unit test).
- [x] QueuePanel and SortableTrackTable both pass the modifier to `DndContext`.
- [x] Reordering still works (existing QueuePanel / playlist reorder tests stay green).
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new npm dependencies.
- Do not change the drag handle or reorder logic (`moveInQueue`, `usePlaylistReorder`).

## Report

Changed files:
- `frontend/src/lib/dndModifiers.ts` (new): local `restrictToVerticalAxis` dnd-kit modifier that keeps `y`/scale and zeroes `x`.
- `frontend/src/lib/dndModifiers.test.ts` (new): unit test for `restrictToVerticalAxis`.
- `frontend/src/player/QueuePanel.tsx`: passes `modifiers={[restrictToVerticalAxis]}` to its `DndContext`.
- `frontend/src/playlists/SortableTrackTable.tsx`: passes `modifiers={[restrictToVerticalAxis]}` to its `DndContext`.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 431 passed.

Acceptance criteria:
- `restrictToVerticalAxis` keeps `y`/`scaleX`/`scaleY` and zeroes `x` (unit test): met.
- QueuePanel and SortableTrackTable both pass the modifier to `DndContext`: met.
- Reordering still works (existing QueuePanel / playlist reorder tests stay green): met.
- `scripts/check.sh` green: met.

Deviations: none. `Modifier` in the installed dnd-kit version returns `Transform` (non-nullable); the implementation returns the spread transform with `x: 0`.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, frontend 431 passed
- No findings. All acceptance criteria met; modifier keeps y/scale and zeroes x, wired into both `DndContext`s, unit test meaningful, no out-of-scope changes or new dependencies.
