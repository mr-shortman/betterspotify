# 084 PWA install button

Status: done
Depends on: –
Milestone: M6

## Goal

The settings page gets an "Install app" section: on Chromium/Edge it shows an Install button that opens the browser's
install prompt; on iOS (no prompt) it shows "Add to Home Screen" instructions instead.

## Background

The PWA is already installable (task 047: manifest + service worker). Chromium browsers fire `beforeinstallprompt`,
which must be captured once and can then call `prompt()`; after install they fire `appinstalled`. iOS Safari has no
such event — installation is manual via the share sheet. No new dependency is allowed.

## Files

- `frontend/src/lib/installPrompt.ts` (new): capture `beforeinstallprompt`, keep the event, expose a small hook
  `useInstallPrompt(): { canInstall: boolean; install: () => Promise<void> }`; `install()` calls `prompt()` and clears
  on `appinstalled`.
- `frontend/src/settings/InstallSection.tsx` (new): section with the Install button (when `canInstall`) or the iOS
  instruction text; texts via `defineMessages` (en + de).
- `frontend/src/settings/SettingsPage.tsx`: render `<InstallSection />` (next to `DownloadsSection`).
- `frontend/src/settings/install.test.tsx` (new).

## Acceptance criteria

- [x] The hook captures `beforeinstallprompt` and calls `prompt()` on `install()` (fake event test).
- [x] `appinstalled` clears the prompt so the button hides.
- [x] When no prompt is available the section shows the iOS instructions (not a dead button).
- [x] Texts in both languages; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new dependencies.
- Do not auto-show the prompt on load (only on the user's click).

## Report

- `frontend/src/lib/installPrompt.ts` (new): captures `beforeinstallprompt` once at module level, prevents the default browser prompt, tracks the event via `useSyncExternalStore`, exposes `useInstallPrompt()` with `canInstall` and `install()`, and clears the prompt on `appinstalled` (also after `prompt()` consumes it).
- `frontend/src/settings/InstallSection.tsx` (new): settings section with the Install button while a prompt is available, otherwise the "Add to Home Screen" instructions; English and German texts via `defineMessages`.
- `frontend/src/settings/SettingsPage.tsx`: renders `<InstallSection />` next to `<DownloadsSection />`.
- `frontend/src/settings/install.test.tsx` (new): tests hook capture and `prompt()`, `appinstalled` clearing, button click, fallback instructions and German texts.
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 435 passed, typecheck and build green.
- Acceptance criteria: all met (hook capture/prompt, `appinstalled` clears, fallback instructions without a prompt, both languages, check green).
- Deviations: install clears its captured prompt after `prompt()` resolves (and on `appinstalled`) so a consumed prompt is not left as a dead button; no new dependencies.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 435 passed, typecheck and build green
No findings. Acceptance criteria met and covered by tests.
