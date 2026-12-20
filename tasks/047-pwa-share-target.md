# 047 PWA: manifest, service worker, share target

Status: open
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

- [ ] `pnpm build` produces `dist/manifest.webmanifest` (with `share_target` and three icons) and `dist/sw.js`
- [ ] `extractYoutubeUrl({url: "", text: "Check this https://youtu.be/dQw4w9WgXcQ.", title: ""})` →
      `https://youtu.be/dQw4w9WgXcQ`; `{url: "https://www.youtube.com/watch?v=x", text: "…"}` → the `url` value; nothing →
      null
- [ ] `/share?text=…youtu.be…` navigates to `/import?url=…` (replace)
- [ ] `GET /sw.js` from the backend serving a built `dist` returns the file with `Cache-Control: no-cache`
- [ ] Texts in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No offline playback / audio caching (SPEC §10, later).
- No push notifications.

## Report

(written by the implementer)

## Review

(written by the reviewer)
