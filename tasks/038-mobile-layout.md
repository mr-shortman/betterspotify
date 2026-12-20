# 038 Frontend: mobile layout with tab bar, mini player and full-screen player

Status: done
Depends on: 037
Milestone: M2

## Goal

Below 768 px the app uses the mobile layout of SPEC §6.1: top bar with profile menu, tab bar at the bottom, mini player
above it, and a full-screen player that opens by tap or swipe up and closes by swipe down.

## Background

- SPEC §6.1 (mobile), §5 (player functions). Breakpoint Tailwind `md`: desktop sidebar and player bar get
  `hidden md:flex`; mobile parts get `md:hidden`.
- Top bar (48 px): app icon + name, profile button (lucide `CircleUser`) with a `Menu`: Settings, Admin (admins),
  Log out.
- Tab bar (56 px + `env(safe-area-inset-bottom)` padding): Home, Search, Library, Import with icons and labels;
  active tab highlighted.
- Mini player (56 px, above the tab bar, only when a track is current): cover 40 px, title/artist (truncated),
  play/pause button, a 2 px progress line at the top edge. Tap (not on the button) or a swipe up of more than 40 px opens
  the full-screen player.
- Full-screen player (fixed overlay, slide-up transition): close button (chevron down), large cover (600 px source,
  `max-w-[min(80vw,420px)]`), title, artist (link closes the overlay), seek slider with times, previous/play/next,
  shuffle/repeat, queue button (opens `QueuePanel` as a bottom sheet). Swipe down more than 80 px on the cover area or the
  close button closes it. Escape closes it too.
- Swipe detection with pointer events (`pointerdown`/`pointermove`/`pointerup`), pure helper for the decision.
- Content area gets bottom padding so the last list rows are not hidden behind mini player + tab bar.

## Files

- `frontend/src/layout/MobileTopBar.tsx`, `frontend/src/layout/MobileTabBar.tsx` (new)
- `frontend/src/player/MiniPlayer.tsx`, `frontend/src/player/FullscreenPlayer.tsx` (new)
- `frontend/src/player/swipe.ts` (new): `swipeDirection(startY: number, endY: number, threshold: number): "up" | "down" | null`
- `frontend/src/layout/AppLayout.tsx`, `frontend/src/layout/Sidebar.tsx`, `frontend/src/player/PlayerBar.tsx`,
  `frontend/src/player/QueuePanel.tsx` (bottom-sheet variant): responsive classes
- `frontend/src/player/swipe.test.ts`, `frontend/src/layout/mobile.test.tsx` (new)

## Acceptance criteria

- [x] `swipeDirection(300, 200, 40)` → `up`; `(200, 300, 80)` → `down`; `(200, 250, 80)` → null
- [x] Mini player is not rendered without a current track; tapping it opens the full-screen player; its play button
      toggles without opening
- [x] Full-screen player closes on the close button and on Escape
- [x] Profile menu shows Admin only for admins and logs out
- [x] Tab bar links go to `/`, `/search`, `/library`, `/import`
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No gesture library (not a dependency).
- Do not render two `<audio>` engines; the engine stays mounted once in `AppLayout`.

## Report

(written by the implementer)

### Changed files

- `frontend/src/player/swipe.ts` (new): pure `swipeDirection(startY, endY, threshold)` decision helper.
- `frontend/src/player/swipe.test.ts` (new): unit tests for the helper, incl. the acceptance-criteria cases.
- `frontend/src/player/MiniPlayer.tsx` (new): 56 px bar, only with a current track; 40 px cover, truncated title/artist,
  play/pause button, 2 px progress line at the top edge; tap or swipe up (> 40 px, pointer events) opens the
  full-screen player; the play button stops propagation.
- `frontend/src/player/FullscreenPlayer.tsx` (new): fixed overlay (`md:hidden`) with slide-up transition; close button
  (chevron down), 600 px cover with `max-w-[min(80vw,420px)]`, title, artist link that closes the overlay, seek slider
  with times, previous/play/next, shuffle/repeat, queue button opening `QueuePanel` as a bottom sheet; swipe down
  (> 80 px) on the cover area or the close button closes it, Escape closes it too (not while the queue sheet is open).
- `frontend/src/layout/MobileTopBar.tsx` (new): 48 px top bar with app icon + name and a profile button (`CircleUser`)
  with a `Menu`: Settings, Admin (admins only), Log out (same logout flow as the sidebar).
- `frontend/src/layout/MobileTabBar.tsx` (new): 56 px tab bar (`min-h-14` + `env(safe-area-inset-bottom)` padding) with
  Home, Search, Library, Import icons and labels, active tab highlighted.
- `frontend/src/layout/AppLayout.tsx`: mounts the mobile parts; `fullscreenOpen` state connects `MiniPlayer` to
  `FullscreenPlayer`; mini player + tab bar sit in a fixed bottom stack (`z-30`, `md:hidden`); main content gets
  `pb-28 md:pb-0` so the last rows are not hidden behind mini player + tab bar; player bar wrapper `hidden md:block`.
  The audio engine stays mounted once here.
- `frontend/src/layout/Sidebar.tsx`, `frontend/src/player/PlayerBar.tsx`: `hidden md:flex` responsive classes.
- `frontend/src/player/QueuePanel.tsx`: bottom-sheet variant on mobile (`inset-x-0 bottom-0`, rounded top), right
  drawer above the player bar on desktop via `md:` classes.
- `frontend/src/layout/mobile.test.tsx` (new): component tests for all acceptance criteria (mini player render/tap/
  swipe/play button, full-screen close/Escape/artist link/swipe down/controls, profile menu role visibility and logout,
  tab bar hrefs, German labels).
- `frontend/src/layout/layout.test.tsx`: not in the task's file list but necessary — the mobile tab bar duplicates the
  main navigation links, so the two sidebar tests now scope their queries to the sidebar (`complementary` region) with
  `findByRole` waiting for auth to resolve. No test was weakened or deleted.

### Check commands

- `scripts/check.sh`: green — backend ruff/mypy/pytest passed, frontend typecheck passed, 30 test files / 235 tests
  passed, vite build succeeded.

### Acceptance criteria

All seven met; see the checked boxes above. Each is covered by `src/player/swipe.test.ts` or
`src/layout/mobile.test.tsx`.

### Rework 1 (2026-12-20)

Fixed the round-1 swipe finding. Changed files: `frontend/src/player/MiniPlayer.tsx`,
`frontend/src/player/FullscreenPlayer.tsx`, `frontend/src/layout/mobile.test.tsx`. The gesture is now tracked on
`window` while active instead of on the element only, `touch-none` was added to all swipe surfaces, and
pointerup/pointercancel reset `swipeStartY` and remove the listeners, so cancelled gestures never trigger a later
open/close and swipes work for touch and mouse. `scripts/check.sh` green (backend ruff/mypy/pytest, frontend
typecheck, 238 tests in 30 files, vite build).

### Deviations and open questions

- `layout.test.tsx` was changed (see above); it was not listed under "Files".
- The mini player and tab bar are placed in a fixed bottom stack so the required content padding (`pb-28`) actually
  keeps list rows visible; with flex siblings the padding would be redundant.
- The queue sheet opened from the full-screen player renders inside the overlay, so it paints above it; on mobile it is
  a bottom sheet, on desktop (sidebar `PlayerBar`) it stays the right drawer.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 339 passed (1 deselected), frontend 235 passed (30 files), mypy/ruff clean, build green
- [x] `frontend/src/player/FullscreenPlayer.tsx:95-115` and `frontend/src/player/MiniPlayer.tsx:42-61`: the pointer-event swipe gestures are not robust. (1) Neither swipe surface has `touch-action: none`; on real touch devices a vertical drag on the full-screen cover at scroll top (pull-to-refresh) or on the mini player can make the browser take over the gesture and fire `pointercancel` instead of `pointermove`, so swipe up/down does not open/close the player. (2) `pointercancel` is not handled, so `swipeStartY` keeps a stale start value after a cancelled gesture; a later `pointermove` (e.g. a mouse hover over the mini player/cover) can then open or close the player without any pointerdown. (3) Pointer capture is missing: with mouse/pen on a narrow viewport, pointerdown on the small close button followed by moving down > 80 px leaves the button, so no `pointermove` reaches its handler and the required "swipe down on the close button closes it" never fires. Expected: swipes work for touch and mouse, and a cancelled gesture never triggers an open/close later. Fix: add `touch-none` (`touch-action: none`) to the swipe surfaces in both components, call `event.currentTarget.setPointerCapture(event.pointerId)` on pointerdown (or track the gesture on `window` while active), and reset `swipeStartY` on `onPointerCancel`. Add tests: pointerdown on the close button + pointermove on another element/window past 80 px closes the full-screen player; pointerdown + pointercancel + a later pointermove does not call `onOpen`/`onClose`.
  Fixed: the swipe surfaces (mini player bar, close button, cover area) got `touch-none`, the gesture is now tracked on `window` while active (pointermove/pointerup/pointercancel), so `swipeStartY` resets on cancel or release and a cancelled gesture can never trigger a later open/close. Added tests: swipe down started on the close button and moved over another element past 80 px closes; pointerdown + pointercancel + later pointermove does not call `onOpen`/`onClose` in both components.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend tests passed, frontend 238 passed (30 files), mypy/ruff clean, build green
- [x] Round 1 swipe gesture finding: verified fixed. `MiniPlayer` and `FullscreenPlayer` now add `touch-none` to the swipe surfaces, track pointermove/pointerup/pointercancel on `window` only while a gesture is active, and reset `swipeStartY` on cancel/end; the new tests cover a swipe down started on the close button and moved over another element, and pointerdown + pointercancel + later pointermove not opening/closing.
No remaining findings. Acceptance criteria met.
