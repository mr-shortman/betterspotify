# 086 Nicer scrollbars

Status: open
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

- [ ] `index.css` contains the scrollbar rules for both engines and both themes (no fixed colours outside the tokens).
- [ ] No component changes; `scripts/check.sh` green (build succeeds).

## Check commands

```sh
scripts/check.sh
```

## Do not

- No JavaScript or new dependencies; CSS only.
- Do not hide scrollbars on scrollable lists that need them (keep them discoverable).

## Report

(written by the implementer)

## Review

(written by the reviewer)
