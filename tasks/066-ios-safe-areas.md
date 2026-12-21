# 066 Safe areas, viewport height and input zoom on iPhone and iPad

Status: done
Depends on: 064
Milestone: M5

## Goal

In the installed app nothing is hidden behind the status bar, the notch or the home indicator, in both themes, and Safari no
longer zooms in when an input gets the focus.

## Background

- SPEC §6.1 "Safe areas". `index.html` uses `viewport-fit=cover` and `black-translucent`, so the app draws under the status
  bar, but only `MobileTabBar` respects an inset. iOS always draws white status text, which is invisible on the light theme.
- `ui/StatusBarInset.tsx` (new): `<div aria-hidden="true" className="h-[env(safe-area-inset-top)] shrink-0 bg-[#121212]" />`.
  First child of the `AppLayout` root and of the `FullscreenPlayer` root.
- Exact class changes (everything not listed stays):

  | Where | Change |
  |---|---|
  | `AppLayout` root | `h-screen` → `h-dvh`; add `pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]` |
  | `AppLayout` `<main>` | `pb-28` → `pb-[calc(7rem+env(safe-area-inset-bottom))]` |
  | `AppLayout` `#player-bar` | `h-20` → `h-[calc(5rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)]` |
  | `FullscreenPlayer` controls | `pb-8` → `pb-[calc(2rem+env(safe-area-inset-bottom))]` |
  | `QueuePanel` `<aside>` | add `pb-[env(safe-area-inset-bottom)] md:pb-0 md:pt-[env(safe-area-inset-top)]`; `md:bottom-20` → `md:bottom-[calc(5rem+env(safe-area-inset-bottom))]` |
  | `ToastViewport` | `bottom-24` → `bottom-[calc(8rem+env(safe-area-inset-bottom))] md:bottom-24` |
  | `AuthGate`, `SharePage` | `h-screen` → `h-dvh` |
  | `LoginPage`, `RegisterPage`, `SetupPage` | `min-h-screen` → `min-h-dvh` |

- Input zoom: iOS zooms into focused inputs with a font smaller than 16 px. In `index.css`, outside any `@layer` (so it wins over
  the Tailwind text classes):

  ```css
  @media (hover: none) {
    input,
    select,
    textarea {
      font-size: 16px;
    }
  }
  ```

## Files

- `frontend/src/ui/StatusBarInset.tsx` (new) and the files in the table, `frontend/src/index.css`
- `frontend/src/layout/mobile.test.tsx`, `frontend/src/layout/layout.test.tsx`: class checks

## Acceptance criteria

- [x] `AppLayout` and the open `FullscreenPlayer` start with an element whose class contains `safe-area-inset-top`
- [x] `<main>` and the full-screen controls contain `safe-area-inset-bottom` in their classes
- [x] `grep -rn "h-screen" frontend/src` finds nothing
- [x] The existing swipe tests of `FullscreenPlayer` pass unchanged
- [x] The built CSS contains `env(safe-area-inset-top)` and the `hover: none` rule
- [x] `scripts/check.sh` green

## Manual check (human, after the merge, not part of "done")

iPhone, installed app, dark and light theme: the time and battery are readable, the last list entry can be scrolled above the
mini player, nothing is under the home indicator, focusing the search does not zoom. Also in landscape.

## Check commands

```sh
scripts/check.sh
```

## Do not

- Do not change `index.html` or the manifest.
- No layout redesign; only the listed classes.

## Report

Changed files:
- `frontend/src/ui/StatusBarInset.tsx`: new dark strip sized by `env(safe-area-inset-top)` for the status bar.
- `frontend/src/layout/AppLayout.tsx`: root on `h-dvh` with left/right safe-area padding and the status bar inset as first child; `<main>` and `#player-bar` reserve the bottom inset.
- `frontend/src/player/FullscreenPlayer.tsx`: status bar inset as first child and bottom safe area on the controls.
- `frontend/src/player/QueuePanel.tsx`: bottom safe-area padding on mobile and top/bottom insets on desktop.
- `frontend/src/ui/Toast.tsx`: toast viewport raised above the mini player plus bottom inset, desktop unchanged.
- `frontend/src/auth/AuthGate.tsx`, `frontend/src/auth/LoginPage.tsx`, `frontend/src/auth/RegisterPage.tsx`, `frontend/src/auth/SetupPage.tsx`, `frontend/src/share/SharePage.tsx`: `h-screen`/`min-h-screen` to `h-dvh`/`min-h-dvh`.
- `frontend/src/index.css`: 16 px font size for inputs, selects and textareas under `@media (hover: none)`.
- `frontend/src/layout/layout.test.tsx`, `frontend/src/layout/mobile.test.tsx`: class checks for the safe-area classes in `AppLayout` and `FullscreenPlayer`.

Checks:
- `scripts/check.sh`: green (backend checks green, frontend 38 files / 311 tests passed, build green). One run hit a pre-existing flaky timing failure in `library.test.tsx` (NewPlaylistDialog navigation), which passed on re-run and in isolation.
- Built CSS contains `env(safe-area-inset-top)` and the `(hover:none)` media query.

Acceptance criteria:
- AppLayout/FullscreenPlayer start with a `safe-area-inset-top` element: met.
- `<main>` and full-screen controls contain `safe-area-inset-bottom`: met.
- `grep -rn "h-screen" frontend/src` finds nothing: met.
- Existing swipe tests pass unchanged: met.
- Built CSS contains `env(safe-area-inset-top)` and the hover-none rule: met (minified as `(hover:none)`).
- `scripts/check.sh` green: met.

Deviations/open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green (backend 555 passed, 1 deselected; frontend 38 files / 311 tests passed; build green), `grep -rn "h-screen" frontend/src` empty, built CSS contains `env(safe-area-inset-top)` and `@media (hover:none)`.
- No findings. All acceptance criteria are met: `StatusBarInset` is the first child of `AppLayout` and `FullscreenPlayer`; `<main>` and the full-screen controls include `safe-area-inset-bottom`; the listed class changes match the task table; existing swipe tests are untouched and pass; index.html and manifest are unchanged.
