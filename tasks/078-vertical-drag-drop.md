# 078 Vertical-only drag & drop for queue and playlist reordering

Status: open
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

- [ ] `restrictToVerticalAxis` keeps `y`/`scaleX`/`scaleY` and zeroes `x` (unit test).
- [ ] QueuePanel and SortableTrackTable both pass the modifier to `DndContext`.
- [ ] Reordering still works (existing QueuePanel / playlist reorder tests stay green).
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new npm dependencies.
- Do not change the drag handle or reorder logic (`moveInQueue`, `usePlaylistReorder`).

## Report

(written by the implementer)

## Review

(written by the reviewer)
