# 086 Nicer scrollbars

Status: done
Depends on: –
Milestone: M6

## Goal

Scrollbars match the app's dark/light surface styling: thin, subtle, rounded, consistent across Chromium and Firefox.

## Background

The app currently uses native scrollbars. Tailwind 4 is configured via `frontend/src/index.css` with theme tokens
(`--color-surface`, `--color-surface-hover`, `--color-text-muted`, `--color-accent`). Style scrollbars globally so they
are thin with a surface-hover thumb and a transparent/surface track, and adapt to the light theme (`.light`).

## Files

- `frontend/src/index.css`: add global scrollbar styles — `::-webkit-scrollbar` (width ~8 px),
  `::-webkit-scrollbar-track`, `::-webkit-scrollbar-thumb` (rounded, `--color-surface-hover`, hover slightly lighter)
  and Firefox `scrollbar-width: thin` + `scrollbar-color` on `html`/`body`; make the light theme use the same tokens
  (no hard-coded light values).

## Acceptance criteria

- [x] `index.css` contains the scrollbar rules for both engines and both themes (no fixed colours outside the tokens).
- [x] No component changes; `scripts/check.sh` green (build succeeds).

## Check commands

```sh
scripts/check.sh
```

## Do not

- No JavaScript or new dependencies; CSS only.
- Do not hide scrollbars on scrollable lists that need them (keep them discoverable).

## Report

### Changed files

- `frontend/src/index.css`: added global scrollbar styles (8 px `::-webkit-scrollbar` with transparent track, rounded
  `--color-surface-hover` thumb and a hover shade mixed from `--color-surface-hover` and `--color-text`; Firefox
  `scrollbar-width: thin` and `scrollbar-color` on `html`/`body` using the same tokens).
- `tasks/086-scrollbars.md`: status, acceptance criteria and report.

### Check commands

- `scripts/check.sh`: green, backend 555 passed (1 network deselected), frontend 430 passed, typecheck and build ok.

### Acceptance criteria

- Met: `index.css` contains rules for WebKit (Chromium) and Firefox, using only theme tokens, so they follow the
  dark default and the `.light` token overrides automatically. No fixed colours outside the tokens.
- Met: only `frontend/src/index.css` (and the task file) changed; no components or JS touched; full check green.

### Deviations and open questions

- None. Scrollbar thumb hover uses `color-mix()` of the existing tokens rather than a new token, keeping both themes
  token-driven.


## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 network deselected), frontend 430 passed, typecheck and build ok

No findings.
