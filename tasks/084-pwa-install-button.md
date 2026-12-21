# 084 PWA install button

Status: open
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

- [ ] The hook captures `beforeinstallprompt` and calls `prompt()` on `install()` (fake event test).
- [ ] `appinstalled` clears the prompt so the button hides.
- [ ] When no prompt is available the section shows the iOS instructions (not a dead button).
- [ ] Texts in both languages; `scripts/check.sh` green.

## Check commands

```sh
scripts/check.sh
```

## Do not

- No new dependencies.
- Do not auto-show the prompt on load (only on the user's click).

## Report

(written by the implementer)

## Review

(written by the reviewer)
