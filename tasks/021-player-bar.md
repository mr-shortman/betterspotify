# 021 Frontend: player bar, Media Session, keyboard shortcuts

Status: done
Depends on: 020
Milestone: M1

## Goal

Tracks can be played from the track list; the player bar shows the current track with play/pause, previous/next, a seek
bar and volume; lock screen and hardware keys work through the Media Session API; desktop keyboard shortcuts work.

## Background

- SPEC §5 (Media Session, shortcuts) and §6.1 (player bar).
- Player bar (in the `#player-bar` slot of `AppLayout`, 80 px): left: cover 56 px, title, artist (link); center: buttons
  previous / play-pause / next (lucide `SkipBack`, `Play`/`Pause`, `SkipForward`), below them a seek slider
  (`<input type="range">`, value in ms, `onChange` → `seek`) with elapsed and total time; right: volume slider and a mute
  toggle (mute remembers the previous volume). Empty queue: the bar renders with disabled controls and no track info.
- Media Session (if `"mediaSession" in navigator`): on track change set `navigator.mediaSession.metadata = new
  MediaMetadata({title, artist, album, artwork: [120 and 600 px cover URLs with sizes and type image/jpeg]})`; action
  handlers `play`, `pause`, `previoustrack`, `nexttrack`, `seekto` (`details.seekTime` seconds), `seekbackward`/
  `seekforward` (10 s); `playbackState` follows `isPlaying`; `setPositionState({duration, position, playbackRate: 1})`
  at most once per second, only when duration > 0 (wrap in try/catch, some browsers throw).
- Shortcuts (window `keydown`, ignored when `event.target` is an input, textarea, select or contenteditable, or when
  Ctrl/Meta/Alt is pressed): Space → toggle (preventDefault), ArrowLeft/ArrowRight → seek ∓10 s (clamped),
  Shift+ArrowLeft/Right → previous/next, `/` → navigate to `/search` and focus the element with id `search-input` (the
  search page comes in task 037).
- `AllTracksPage` plays with `playContext(loadedTracks, index, {type: "tracks", id: null})`; `TrackTable` gets
  `currentTrackId` from the store.

## Files

- `frontend/src/player/PlayerBar.tsx` (new)
- `frontend/src/player/mediaSession.ts` (new): `useMediaSession()`
- `frontend/src/player/shortcuts.ts` (new): pure `shortcutAction(e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" |
  "metaKey" | "altKey"> & { targetIsEditable: boolean }): ShortcutAction | null` with
  `ShortcutAction = "toggle" | "back10" | "forward10" | "previous" | "next" | "search"`, and `useKeyboardShortcuts()`
- `frontend/src/layout/AppLayout.tsx`: mount `useAudioEngine()`, `useMediaSession()`, `useKeyboardShortcuts()`,
  render `PlayerBar` in the slot
- `frontend/src/library/AllTracksPage.tsx`: wire `onPlay` and `currentTrackId`
- `frontend/src/player/shortcuts.test.ts`, `frontend/src/player/PlayerBar.test.tsx`,
  `frontend/src/player/mediaSession.test.ts` (new; stub `navigator.mediaSession` and `MediaMetadata`)

## Acceptance criteria

- [x] `shortcutAction` table: Space → toggle; ArrowLeft → back10; Shift+ArrowRight → next; `/` → search; Space with
      `targetIsEditable` → null; Ctrl+ArrowLeft → null
- [x] PlayerBar with a current track shows title and artist; clicking play/pause toggles `isPlaying`; next/previous call
      the store; the seek slider calls `seek` with the slider value
- [x] Mute sets volume 0, unmute restores the previous volume
- [x] Media Session metadata has the title, artist and two artwork entries with `sizes` `120x120` and `600x600`; the
      `nexttrack` handler calls `next()`
- [x] Double-click on a ready row in All tracks starts playback of that track with the loaded list as context
- [x] Texts (aria labels, tooltips) in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No shuffle/repeat/queue buttons yet (task 035).
- No full-screen or mobile player (task 038).

## Report

- Changed files:
  - `frontend/src/player/shortcuts.ts`: pure shortcut mapping and global keyboard handler.
  - `frontend/src/player/PlayerBar.tsx`: player bar with cover, track info, controls, seek, volume and mute.
  - `frontend/src/player/mediaSession.ts`: Media Session metadata, action handlers, playback state and throttled position state.
  - `frontend/src/layout/AppLayout.tsx`: mounts audio engine, media session, shortcuts and renders `PlayerBar` in the slot.
  - `frontend/src/library/AllTracksPage.tsx`: wires playback context and current track highlight.
  - `frontend/src/library/AllTracksPage.test.tsx`: added double-click playback test (existing test file, needed for the acceptance criterion).
  - `frontend/src/player/shortcuts.test.ts`, `frontend/src/player/PlayerBar.test.tsx`, `frontend/src/player/mediaSession.test.ts`: new tests.
- Checks: `scripts/check.sh`: green (backend 253 passed, frontend 77 passed, build green).
- Acceptance criteria:
  - [x] `shortcutAction` table: Space → toggle; ArrowLeft → back10; Shift+ArrowRight → next; `/` → search; Space with `targetIsEditable` → null; Ctrl+ArrowLeft → null
  - [x] PlayerBar with a current track shows title and artist; clicking play/pause toggles `isPlaying`; next/previous call the store; the seek slider calls `seek` with the slider value
  - [x] Mute sets volume 0, unmute restores the previous volume
  - [x] Media Session metadata has the title, artist and two artwork entries with `sizes` `120x120` and `600x600`; the `nexttrack` handler calls `next()`
  - [x] Double-click on a ready row in All tracks starts playback of that track with the loaded list as context
  - [x] Texts (aria labels, tooltips) in both languages
  - [x] `scripts/check.sh` green
- Deviations: extended the existing `AllTracksPage.test.tsx` for the double-click acceptance criterion.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed, frontend 77 passed (16 files), build green
- No findings.
