# 066 Safe areas, viewport height and input zoom on iPhone and iPad

Status: open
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

- [ ] `AppLayout` and the open `FullscreenPlayer` start with an element whose class contains `safe-area-inset-top`
- [ ] `<main>` and the full-screen controls contain `safe-area-inset-bottom` in their classes
- [ ] `grep -rn "h-screen" frontend/src` finds nothing
- [ ] The existing swipe tests of `FullscreenPlayer` pass unchanged
- [ ] The built CSS contains `env(safe-area-inset-top)` and the `hover: none` rule
- [ ] `scripts/check.sh` green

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

(written by the implementer)

## Review

(written by the reviewer)
