# 074 Settings: API tokens and iOS shortcut instructions

Status: done
Depends on: 058, 071, 073
Milestone: M5

## Goal

In the settings a user creates a token, copies it once, deletes old ones, and finds step-by-step instructions for the iOS shortcut.

## Background

- SPEC §3.8, §6.2 "Settings", appendix B "API tokens and shortcut". Query key `["tokens"]`.
- Types in `lib/types.ts`: `ApiToken {id, name, created_at, last_used_at: string | null}`, `ApiTokenCreated extends ApiToken {token}`.
- `errors.ts`: `token_not_found` EN "Token not found." / DE "Token nicht gefunden."
- `settings/ShortcutSection.tsx` (new), last section of `SettingsPage`, shown on every device (the token may be created on a PC):
  - Heading EN "Share from the iPhone" / DE "Teilen vom iPhone"; text EN "With a shortcut you import a YouTube link from the share
    menu." / DE "Mit einem Kurzbefehl importierst du einen YouTube-Link aus dem Teilen-Menü."
  - Form: name input (label EN "Token name" / DE "Token-Name", default "iPhone") and button EN "Create token" / DE "Token
    erstellen".
  - After creating: a box with a read-only input holding the token, a copy button and EN "Copy it now. It is not shown again." / DE
    "Kopiere ihn jetzt. Er wird nicht noch einmal angezeigt." The token lives only in component state, never in the
    query cache or storage.
  - Address `{window.location.origin}/api/shortcut/import` in a read-only input with a copy button.
  - Token list: name, "Last used {when}" / "Zuletzt genutzt {when}" (`formatRelative`) or "Never used" / "Nie genutzt", delete button with
    `ConfirmDialog` (EN "Shortcuts with this token stop working." / DE "Kurzbefehle mit diesem Token funktionieren dann
    nicht mehr.").
  - Copy buttons: same behavior and fallback as `handleCopy` in `admin/InvitesSection.tsx`.
- Instructions in a `<details>` element, summary EN "How to build the shortcut" / DE "So baust du den Kurzbefehl", as an `<ol>`:

  | # | EN | DE |
  |---|---|---|
  | 1 | Open the Shortcuts app on the iPhone and create a new shortcut named "betterspotify". | Öffne auf dem iPhone die App „Kurzbefehle“ und erstelle einen neuen Kurzbefehl namens „betterspotify“. |
  | 2 | In its details turn on "Show in Share Sheet" and accept only URLs and text. | Schalte in den Details „Im Share-Sheet anzeigen“ ein und akzeptiere nur URLs und Text. |
  | 3 | Add the action "Get Contents of URL" and enter the address above. Method: POST. | Füge die Aktion „Inhalte von URL abrufen“ hinzu und trage die Adresse von oben ein. Methode: POST. |
  | 4 | Add a header: key "Authorization", value "Bearer", a space, then your token. | Füge einen Header hinzu: Schlüssel „Authorization“, Wert „Bearer“, ein Leerzeichen, dann dein Token. |
  | 5 | Request body: JSON, with a text field "url" whose value is "Shortcut Input". | Haupttext der Anfrage: JSON, mit einem Textfeld „url“ und dem Wert „Kurzbefehleingabe“. |
  | 6 | Add "Get Dictionary Value" for the key "title", then "Show Notification" with that value. | Füge „Wörterbuchwert abrufen“ für den Schlüssel „title“ hinzu, danach „Mitteilung anzeigen“ mit diesem Wert. |
  | 7 | In YouTube tap Share, then betterspotify. The iPhone must be connected to Tailscale. | Tippe in YouTube auf Teilen und dann auf betterspotify. Das iPhone muss mit Tailscale verbunden sein. |

- All texts via `defineMessages`.

## Files

- New: `frontend/src/settings/ShortcutSection.tsx`, `frontend/src/settings/shortcut.test.tsx`
- `frontend/src/settings/SettingsPage.tsx`, `frontend/src/lib/types.ts`, `frontend/src/i18n/errors.ts`

## Acceptance criteria

- [x] Creating a token posts `{name}` to `/api/me/tokens`, shows the token once and refreshes the list; after leaving and reopening the
      page it is gone
- [x] Copy writes the token to the clipboard; without `navigator.clipboard` the text is selected and the fallback hint appears
- [x] The list shows "Never used" for `last_used_at: null`; delete asks first, then sends `DELETE /api/me/tokens/{id}`
- [x] The address input contains the current origin
- [x] All 7 steps are shown in EN and DE
- [x] The existing settings tests pass unchanged
- [x] `scripts/check.sh` green

## Manual check (human, after the merge, not part of "done")

Build the shortcut on an iPhone with these steps; correct names that differ in the current iOS version. A finished shortcut can be
shared with the others as an iCloud link (each person enters their own token).

## Check commands

```sh
scripts/check.sh
```

## Do not

- No token in the URL, in `localStorage` or in the query cache.
- No QR code, no download of a finished shortcut file (iOS only accepts signed ones).

## Report

## Report

- `frontend/src/settings/ShortcutSection.tsx` (new): API token form/list with one-time token display, copy behavior with fallback, confirm delete, shortcut address, and EN/DE instructions.
- `frontend/src/settings/shortcut.test.tsx` (new): component tests for creating/copying/deleting tokens, address origin, token cache/state hygiene, and all instructions in EN and DE.
- `frontend/src/settings/SettingsPage.tsx`: renders `ShortcutSection` as the last section.
- `frontend/src/lib/types.ts`: adds `ApiToken` and `ApiTokenCreated`.
- `frontend/src/i18n/errors.ts`: adds `token_not_found` in EN and DE.

Checks:
- `scripts/check.sh`: green, backend 555 passed (1 deselected), frontend 425 passed, build green.

Acceptance criteria:
- [x] Creating a token posts `{name}` to `/api/me/tokens`, shows the token once and refreshes the list; after leaving and reopening the page it is gone — verified in tests; token kept only in local component state.
- [x] Copy writes the token to the clipboard; without `navigator.clipboard` the text is selected and the fallback hint appears — same behavior as `InvitesSection`.
- [x] The list shows "Never used" for `last_used_at: null`; delete asks first, then sends `DELETE /api/me/tokens/{id}` — verified with `ConfirmDialog`.
- [x] The address input contains the current origin — uses `window.location.origin`.
- [x] All 7 steps are shown in EN and DE — exact texts in `<details><ol>`.
- [x] The existing settings tests pass unchanged.
- [x] `scripts/check.sh` green.

Deviations: added small unspecified UI labels ("Token", "Address"/"Adresse", "No tokens yet."/"Noch keine Tokens.", dialog title "Delete token"/"Token löschen") via `defineMessages`. Used `"Address"`/"`Adresse`" as the label for the shortcut address input.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 555 passed (1 deselected), frontend 425 passed (47 files), build green
No findings. All acceptance criteria are met and covered by tests; copy behavior matches `admin/InvitesSection.tsx`, token stays in component state only, all UI texts are in `defineMessages` EN/DE, changes are limited to the named files.
