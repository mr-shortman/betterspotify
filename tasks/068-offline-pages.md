# 068 Library pages without a connection: service worker cache

Status: open
Depends on: 066
Milestone: M5

## Goal

Without a connection the app still opens: the user stays logged in and the playlist and liked tabs, already loaded playlists
and covers show their last state. When the connection returns, everything on screen refreshes.

## Background

- SPEC §6.4 "Runtime caching", §5.1 "Pages without a connection". Audio is added in tasks 069/070; its route is already part of
  the config below.
- New file `frontend/pwaCaching.ts` with exactly this content (tried out: type check, build and offline playback with seeking
  in Chromium work):

  ```ts
  import type { VitePWAOptions } from "vite-plugin-pwa";

  type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions["workbox"]>["runtimeCaching"]>;

  export const pwaCaching: RuntimeCaching = [
    {
      urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/offline/audio/"),
      handler: "CacheOnly",
      options: { cacheName: "bs-offline-audio", rangeRequests: true },
    },
    {
      urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith("/api/covers/"),
      handler: "StaleWhileRevalidate",
      options: { cacheName: "bs-covers", expiration: { maxEntries: 3000 } },
    },
    {
      urlPattern: ({ url, sameOrigin }) =>
        sameOrigin && /^\/api\/(auth\/me|auth\/status|playlists(\/\d+)?|likes)$/.test(url.pathname),
      handler: "NetworkFirst",
      options: {
        cacheName: "bs-api",
        networkTimeoutSeconds: 5,
        expiration: { maxEntries: 200 },
        plugins: [
          {
            fetchDidSucceed: async ({ response }) => {
              if ([502, 503, 504].includes(response.status)) throw new Error("server unavailable");
              return response;
            },
          },
        ],
      },
    },
  ];
  ```

  The functions are copied as text into `sw.js`: they must not use imports or variables from outside. `vite.config.ts`
  imports `pwaCaching` and sets `workbox.runtimeCaching: pwaCaching`; everything else there stays. 502/503/504 count as "no
  connection", because the reverse proxy answers them when the app is down.
- `App.tsx`: `networkMode: "always"` for `queries` **and** `mutations` in `defaultOptions`. The default pauses requests while
  `navigator.onLine` is false, so pages would show a spinner forever and never reach the service worker. Export the options
  as `queryDefaults` so the test can use them.
- Refresh: in `AppLayout`, when `useConnection` goes from offline to online → `queryClient.invalidateQueries()`.
- `AuthGate`: when `me` has no data and failed (`me.isError`) → a centered message (the `offline` text of `errors.ts` via
  `errorMessage`) and a button EN "Try again" / DE "Erneut versuchen" that refetches `me` and `auth-status`, instead of an
  empty app. The order of the other checks stays.
- `lib/apiCache.ts` (new): `clearApiCache(): Promise<void>` → `caches.delete("bs-api")`; does nothing without `caches`; never
  rejects. Called in the logout handlers of `MobileTopBar` and `Sidebar` (before `queryClient.clear()`) and first thing in
  the login, setup and register success handlers, so nobody sees another user's playlists.

## Files

- New: `frontend/pwaCaching.ts`, `frontend/src/lib/apiCache.ts`, `frontend/src/lib/offlinePages.test.tsx`
- `frontend/vite.config.ts`, `frontend/src/App.tsx`, `frontend/src/layout/AppLayout.tsx`, `frontend/src/auth/AuthGate.tsx`,
  `frontend/src/layout/MobileTopBar.tsx`, `frontend/src/layout/Sidebar.tsx`, `frontend/src/auth/LoginPage.tsx`,
  `frontend/src/auth/SetupPage.tsx`, `frontend/src/auth/RegisterPage.tsx`

## Acceptance criteria

- [ ] The third `urlPattern` matches `/api/playlists`, `/api/playlists/3`, `/api/likes`, `/api/auth/me`, `/api/auth/status`; not
      `/api/playlists/3/cover`, `/api/tracks`, `/api/tracks/1/stream`, `/api/health`, `/api/events`, `/api/player-state`
- [ ] `fetchDidSucceed` throws for 502 and returns the response for 200, 401 and 404
- [ ] `pnpm build` → `dist/sw.js` contains `bs-offline-audio`, `bs-covers`, `bs-api`, `RangeRequestsPlugin`, and still the
      `/^\/api\//` denylist
- [ ] With `navigator.onLine` false a query with the app's default options calls `fetch`
- [ ] Offline → online: all queries are invalidated once
- [ ] `GET /api/auth/me` fails without cached data → the message and "Try again" are shown (EN and DE); the button loads the
      app once the request works
- [ ] Logout and login call `caches.delete("bs-api")` (stubbed `caches`); without `caches` both still work
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No `strategies: "injectManifest"`, no own service worker file.
- Do not cache `/api/tracks/*/stream`, search, home or admin answers.

## Report

(written by the implementer)

## Review

(written by the reviewer)
