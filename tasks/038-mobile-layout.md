# 038 Frontend: mobile layout with tab bar, mini player and full-screen player

Status: open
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

- [ ] `swipeDirection(300, 200, 40)` → `up`; `(200, 300, 80)` → `down`; `(200, 250, 80)` → null
- [ ] Mini player is not rendered without a current track; tapping it opens the full-screen player; its play button
      toggles without opening
- [ ] Full-screen player closes on the close button and on Escape
- [ ] Profile menu shows Admin only for admins and logs out
- [ ] Tab bar links go to `/`, `/search`, `/library`, `/import`
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No gesture library (not a dependency).
- Do not render two `<audio>` engines; the engine stays mounted once in `AppLayout`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
