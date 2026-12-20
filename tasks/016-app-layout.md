# 016 Frontend: desktop layout, navigation, UI primitives

Status: done
Depends on: 015
Milestone: M1

## Goal

Logged-in users see the desktop layout of SPEC §6.1: sidebar left, content in the middle, a fixed slot for the player bar
at the bottom. Shared UI primitives (button, dialog, menu, spinner) exist for all later tasks.

## Background

- SPEC §6.1 and §7.2. Routes of later tasks already exist and show a "coming soon" page until their task replaces them:
  `/` (Home), `/search`, `/library/:tab?`, `/import`, `/settings`, `/admin` (admin only: non-admins are redirected to `/`).
- Sidebar: app name + icon; nav links Home, Search, Library, Import (lucide icons `Home`, `Search`, `Library`,
  `Download`); bottom: Settings, Admin (only `role === "admin"`), Log out. Active link highlighted (`NavLink`).
  A section "Playlists" is added by task 032.
- Log out: `POST /api/auth/logout`, `queryClient.clear()`, navigate to `/login`.
- Player slot: `<div id="player-bar">` area, 80 px high, empty until task 021.
- The mobile layout comes in task 038; until then the same layout is used on small screens.
- Dialog: modal with backdrop, closes on Escape and backdrop click, focus moves into the dialog and back to the trigger,
  `role="dialog"`, `aria-modal`, title. Menu: button opens a popover list, closes on Escape/outside click/selection,
  keyboard up/down.

## Files

- `frontend/src/ui/Button.tsx` (new): `Button` with variants `primary | secondary | ghost | danger`, sizes `sm | md`,
  `IconButton` (icon only, required `label` used as `aria-label` and `title`)
- `frontend/src/ui/Dialog.tsx` (new): `Dialog({open, onClose, title, children, footer?})`, `ConfirmDialog({open, title,
  message, confirmLabel, danger?, onConfirm, onClose})`
- `frontend/src/ui/Menu.tsx` (new): `Menu({trigger: (props) => ReactNode, items: MenuItem[]})` with
  `MenuItem = {label, icon?, onSelect, danger?, disabled?} | {separator: true}`
- `frontend/src/ui/Spinner.tsx` (new)
- `frontend/src/layout/AppLayout.tsx`, `frontend/src/layout/Sidebar.tsx` (new)
- `frontend/src/pages/ComingSoon.tsx` (new), `frontend/src/pages/Placeholder.tsx` (delete)
- `frontend/src/routes.tsx`: protected routes inside `AppLayout`, admin guard for `/admin`
- `frontend/src/ui/ui.test.tsx`, `frontend/src/layout/layout.test.tsx` (new)

## Acceptance criteria

- [x] Sidebar shows Home, Search, Library, Import, Settings, Log out; Admin only for an admin `me`
- [x] A user navigating to `/admin` ends on `/`
- [x] Clicking Log out calls `POST /api/auth/logout` and shows the login route
- [x] `Dialog` closes on Escape and backdrop click, not on a click inside; `ConfirmDialog` calls `onConfirm` once
- [x] `Menu` opens on click, selecting an item calls `onSelect` and closes the menu, Escape closes it
- [x] Labels in English and German
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No UI component library (Radix, Headless UI …): not a dependency.
- No mobile tab bar yet (task 038).

## Report

- Changed files:
  - `frontend/src/ui/Button.tsx`: `Button` variants/sizes and `IconButton` with accessible label/title.
  - `frontend/src/ui/Dialog.tsx`: `Dialog` modal with focus handling, Escape/backdrop close; `ConfirmDialog`.
  - `frontend/src/ui/Menu.tsx`: `Menu` popover with selection, outside click, Escape and arrow key navigation.
  - `frontend/src/ui/Spinner.tsx`: localized accessible spinner.
  - `frontend/src/layout/AppLayout.tsx`, `frontend/src/layout/Sidebar.tsx`: desktop layout, navigation, admin link, logout.
  - `frontend/src/pages/ComingSoon.tsx`: localized placeholder for upcoming routes; removed `Placeholder.tsx`.
  - `frontend/src/routes.tsx`: protected routes under `AppLayout`, admin guard for `/admin`.
  - `frontend/src/ui/ui.test.tsx`, `frontend/src/layout/layout.test.tsx`: primitive and layout tests.
- Checks: `scripts/check.sh`: green (backend all passed, frontend 24 passed, build green).
- Acceptance criteria:
  - [x] Sidebar shows Home, Search, Library, Import, Settings, Log out; Admin only for an admin `me`
  - [x] A user navigating to `/admin` ends on `/`
  - [x] Clicking Log out calls `POST /api/auth/logout` and shows the login route
  - [x] `Dialog` closes on Escape and backdrop click, not on a click inside; `ConfirmDialog` calls `onConfirm` once
  - [x] `Menu` opens on click, selecting an item calls `onSelect` and closes the menu, Escape closes it
  - [x] Labels in English and German
  - [x] `scripts/check.sh` green
- Deviations: none.
- Rework 1: fixed `Menu` keyboard focus with separators by using compact indices consistently; extended the menu test with a separator.

## Review

### Round 1 (DeepSeek, 2026-12-20)

Checks: `scripts/check.sh` green, backend 253 passed, frontend 24 passed

- [x] `frontend/src/ui/Menu.tsx:37` and `frontend/src/ui/Menu.tsx:68-81` (`focusEnabled`): item refs are stored by compact index (separators skipped, lines 94/109-116), but `focusEnabled` and the initial focus lookup use raw `items` indexes including separators. With a separator in `items`, initial focus is skipped when the separator precedes the first item, and ArrowUp/ArrowDown jump to `undefined` refs and do not move focus. Expected: keyboard navigation and initial focus work with separators, e.g. items `[{label:"First",…}, {separator:true}, {label:"Second",…}]`: opening focuses "First", ArrowDown focuses "Second", ArrowUp focuses "First". Fix by using the same compact non-separator index everywhere (e.g. compute `position` for enabled items in `focusEnabled` and for `firstEnabled`).

### Round 2 (DeepSeek, 2026-12-20)
Checks: `scripts/check.sh` green, backend 253 passed, frontend 24 passed, build green

- No findings. Round 1 finding is fixed: `Menu` initial focus and ArrowUp/ArrowDown navigation now use compact non-separator indexes consistently, covered by the menu test with separator, disabled item and wrap-around navigation.
