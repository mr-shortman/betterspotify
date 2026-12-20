# 047 PWA: manifest, service worker, share target

Status: done
Depends on: 046, 022
Milestone: M3

## Goal

betterspotify is installable as a PWA (manifest, icons, service worker with an offline app shell), and on Android
"Share → betterspotify" from the YouTube app opens the import with the shared link.

## Background

- SPEC §6.4. Icons already exist in `frontend/public/icons/` (`icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png`, `apple-touch-icon.png`) and `frontend/public/icon.svg`.
- `vite-plugin-pwa` (`VitePWA`) with `registerType: "autoUpdate"`, `strategies: "generateSW"`, `injectRegister: "auto"`,
  `includeAssets: ["icon.svg", "icons/apple-touch-icon.png"]`, manifest: `name` and `short_name` "betterspotify",
  `description`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`, `background_color` and `theme_color`
  `"#121212"`, icons (192, 512 with `purpose: "any"`, maskable 512 with `purpose: "maskable"`), `share_target:
  {action: "/share", method: "GET", params: {title: "title", text: "text", url: "url"}}`. Workbox:
  `navigateFallback: "/index.html"`, `navigateFallbackDenylist: [/^\/api\//]`, `globPatterns:
  ["**/*.{js,css,html,svg,png,woff2}"]`, no `runtimeCaching` (API stays network only).
- `index.html`: `<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`,
  `<meta name="apple-mobile-web-app-capable" content="yes">`, `<meta name="apple-mobile-web-app-status-bar-style"
  content="black-translucent">`.
- `/share` page (inside `AuthGate`, so a logged-out user logs in first and comes back via `next`): take the first
  YouTube URL found in `url`, then `text`, then `title` (`extractYoutubeUrl`: first match of
  `https?://\S*(youtube\.com|youtu\.be)\S*`, trailing punctuation `.,)` removed), then `navigate("/import?url=…",
  {replace: true})`; none found → message "No YouTube link found in the shared content." with a link to `/import`.
- The backend already serves every non-API path with `index.html` and real files from `dist/` (including `sw.js` and
  `manifest.webmanifest`), so no backend change is needed. Check that the service worker file is served with
  `Cache-Control: no-cache` — if not, add that header for `sw.js` and `registerSW.js` in `_mount_frontend` (the one
  allowed backend change).

## Files

- `frontend/vite.config.ts`: `VitePWA(...)`
- `frontend/index.html`: meta/link tags
- `frontend/src/share/SharePage.tsx`, `frontend/src/share/extractYoutubeUrl.ts` (new)
- `frontend/src/routes.tsx`: `/share`
- `frontend/src/share/share.test.ts` (new)
- `backend/src/betterspotify/main.py` and `backend/tests/test_spa.py`: only if the `no-cache` header is missing

## Acceptance criteria

- [x] `pnpm build` produces `dist/manifest.webmanifest` (with `share_target` and three icons) and `dist/sw.js`
- [x] `extractYoutubeUrl({url: "", text: "Check this https://youtu.be/dQw4w9WgXcQ.", title: ""})` →
      `https://youtu.be/dQw4w9WgXcQ`; `{url: "https://www.youtube.com/watch?v=x", text: "…"}` → the `url` value; nothing →
      null
- [x] `/share?text=…youtu.be…` navigates to `/import?url=…` (replace)
- [x] `GET /sw.js` from the backend serving a built `dist` returns the file with `Cache-Control: no-cache`
- [x] Texts in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No offline playback / audio caching (SPEC §10, later).
- No push notifications.

## Report

(written by the implementer)

### Changed files

- `frontend/vite.config.ts`: `VitePWA` with generateSW/autoUpdate, manifest (icons, share_target) and Workbox config.
- `frontend/index.html`: apple-touch-icon link and the two apple-mobile-web-app meta tags.
- `frontend/src/share/extractYoutubeUrl.ts` (new): first YouTube URL from `url`, then `text`, then `title`, trailing
  punctuation stripped.
- `frontend/src/share/SharePage.tsx` (new): navigates to `/import?url=…` (replace) or shows a message with a link to
  `/import`.
- `frontend/src/routes.tsx`: `/share` route inside `AuthGate` (so logged-out users return via `next`).
- `frontend/src/share/share.test.ts` (new): unit tests for `extractYoutubeUrl` and component tests for the
  navigation and the no-link message.
- `backend/src/betterspotify/main.py`: `_mount_frontend` serves `sw.js` and `registerSW.js` with
  `Cache-Control: no-cache` (the header was missing; the one allowed backend change).
- `backend/tests/test_spa.py`: assertions for the `no-cache` header on `sw.js`/`registerSW.js` and its absence on
  other files.

### Check commands

- `scripts/check.sh`: green — backend 98 passed, mypy clean, ruff clean, frontend typecheck clean, frontend 278
  passed, frontend build ok.

### Acceptance criteria

- All met; see the checked boxes. The build produces `dist/manifest.webmanifest` (share_target, three icons) and
  `dist/sw.js` + `dist/registerSW.js` (injected into `dist/index.html`). The `no-cache` header was verified against a
  built `dist` served by the backend before the change was made.

### Deviations and open questions

- `share.test.ts` is a `.ts` file as the task lists it, so it uses `createElement` instead of JSX (`.tsx` would have
  been the idiomatic choice; kept the listed filename).
- No other deviations; `vite-plugin-pwa` was already in `frontend/package.json` devDependencies, no dependency change.

### Rework 1 (response to review round 1)

Changed files: `frontend/src/share/share.test.ts` — `LocationProbe` also renders `useNavigationType()` and the replace
navigation test additionally asserts `"REPLACE"`, so it now fails if `SharePage` used a push; the existing location
assertion is kept. Check commands: `scripts/check.sh` green — backend tests, mypy/ruff, frontend typecheck and 278
tests in 36 files, frontend build. No other finding was open.

## Review

(written by the reviewer)

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), mypy/ruff clean, frontend typecheck clean, frontend 278 passed in 36 files, vite build green; `dist/manifest.webmanifest` has `share_target` and the three icons, `dist/sw.js` uses the `/index.html` fallback with denylist `/^\/api\//` and no runtime caching route.
- [x] `frontend/src/share/share.test.ts:45` `navigates to /import with the extracted url (replace)`: the test only asserts the resulting location, so it also passes if `SharePage` uses a push instead of `{ replace: true }`; the criterion explicitly requires replace. Expected: prove the replace navigation, e.g. make `LocationProbe` also render `useNavigationType()` and assert `"REPLACE"`, or start `MemoryRouter` with `initialEntries: ["/start", "/share?..."]` and `initialIndex: 1`, then call `navigate(-1)` after the redirect and assert the location is `/start`, not `/share?...`. Keep the existing location assertion. — Fixed: `LocationProbe` now also renders `useNavigationType()` and the test asserts `"REPLACE"`; the location assertion is kept.

### Round 2 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 394 passed (1 deselected), mypy/ruff clean, frontend typecheck clean, frontend 278 passed in 36 files, vite build green
- No new findings; round 1 finding is fixed (the replace navigation test now asserts `useNavigationType() === "REPLACE"` in addition to the location).
