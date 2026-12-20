# 015 Frontend: setup, login, auth gate

Status: done
Depends on: 003
Milestone: M1

## Goal

The SPA shows the setup page on a fresh server, the login page when logged out, and the protected app otherwise. The
user's language and theme from `Me` are applied. A test toolkit for components exists.

## Background

- SPEC §6.1 (dark default), §6.3 (language), appendix B "Auth"; error texts via `errorMessage` from `src/i18n/errors.ts`.
- `GET /api/auth/me` answers 401 when logged out: `useMe` turns that into `null` (not an error).
- Applying preferences (in `AuthGate`, whenever `me` changes): if `me.locale` is not null → `useLocale.getState().setLocale(me.locale)`;
  `document.documentElement.classList.toggle("light", me.theme === "light")` and toggle `dark` accordingly.
- Login page reads `?next=` (only paths starting with `/`, else `/`) and navigates there after success.
- Forms: username + password, submit button disabled while pending, error text below the form. Tailwind, centered card,
  app name and icon (`/icon.svg`) on top.

## Files

- `frontend/src/test/render.tsx` (new): `renderWithProviders(ui: ReactElement, options?: { route?: string; path?: string })`
  (fresh `QueryClient` with `retry: false`, `MemoryRouter` with `initialEntries=[route]`, and when `path` is given a
  `<Routes><Route path={path} element={ui} /></Routes>`), returns Testing Library's result plus `queryClient`;
  `mockFetch(handlers: Record<string, (init?: RequestInit) => unknown | Response>)` that stubs `globalThis.fetch` with
  `vi.stubGlobal`, matches `"METHOD /path"` (path without query string), returns `Response`s as is and wraps other values
  as JSON 200; unmatched requests → 404 JSON `{error: {code: "not_found", message: "unmatched"}}`
- `frontend/src/auth/useMe.ts` (new): `useMe()` (`["me"]`), `useAuthStatus()` (`["auth-status"]`)
- `frontend/src/auth/AuthGate.tsx` (new): loading → centered spinner; `setup_required` → `<Navigate to="/setup" replace/>`;
  `me === null` → `<Navigate to={"/login?next=" + encodeURIComponent(location.pathname + location.search)} replace/>`;
  else apply preferences and render `<Outlet />`
- `frontend/src/auth/SetupPage.tsx`, `frontend/src/auth/LoginPage.tsx` (new): POST, then
  `queryClient.setQueryData(["me"], me)`, `queryClient.setQueryData(["auth-status"], {setup_required: false})`, navigate.
  Setup page redirects to `/login` when setup is not required any more
- `frontend/src/routes.tsx`: `/setup`, `/login` public; everything else inside `AuthGate` (for now: index route →
  `Placeholder`)
- `frontend/src/auth/auth.test.tsx` (new)

## Acceptance criteria

- [x] `AuthGate` with `GET /api/auth/status` → `{setup_required: true}` renders the setup page route
- [x] `AuthGate` with `setup_required: false` and `GET /api/auth/me` → 401 navigates to `/login?next=%2Fsome%2Fpath` when
      started at `/some/path`
- [x] Login with a 401 `invalid_credentials` answer shows "Wrong username or password." (English) and the German text when
      the locale is `de`
- [x] Successful login navigates to the `next` path; `next=https://evil.example` navigates to `/`
- [x] A `me` with `theme: "light"` sets class `light` on `<html>`; `locale: "de"` switches the locale store to `de`
- [x] All visible texts come from `defineMessages` in both languages
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No layout/sidebar yet (task 016), no register page (task 045).
- No `localStorage` for auth state; the cookie is the session.

## Report

(written by the implementer)

### Changed files

- `frontend/src/test/render.tsx` (new): `renderWithProviders` (fresh QueryClient with `retry: false`, MemoryRouter,
  optional `<Routes><Route path>` wrapper, returns the render result plus `queryClient`) and `mockFetch` (stubs
  `globalThis.fetch` via `vi.stubGlobal`, keyed by `"METHOD /path"` without query string, unmatched → 404
  `not_found/unmatched`).
- `frontend/src/auth/useMe.ts` (new): `useMe()` (`["me"]`, turns the 401 of `/api/auth/me` into `null`) and
  `useAuthStatus()` (`["auth-status"]`).
- `frontend/src/auth/AuthGate.tsx` (new): spinner while loading, `/setup` when `setup_required`,
  `/login?next=…` when `me === null`, applies locale/theme from `me` on change, renders `<Outlet />`.
- `frontend/src/auth/SetupPage.tsx` (new): username/password form, POST `/api/auth/setup`, caches `me` and
  `auth-status`, navigates to `/`; redirects to `/login` when setup is not required any more.
- `frontend/src/auth/LoginPage.tsx` (new): username/password form, reads `?next=` (only `/`-paths, else `/`),
  POST `/api/auth/login`, caches `me` and `auth-status`, navigates to `next`; error text via `errorMessage`.
- `frontend/src/routes.tsx`: `/setup` and `/login` public, everything else inside `AuthGate` (index and `*` →
  `Placeholder`).
- `frontend/src/auth/auth.test.tsx` (new): 11 tests, one or more per acceptance criterion plus the setup redirect and
  the pending-disabled button.
- `tasks/015-frontend-auth.md`: status and this report.

### Check commands

- `scripts/check.sh`: green — backend: ruff format/check, mypy, pytest 253 passed, 1 deselected; frontend: tsc,
  vitest 16 passed (3 files), vite build.

### Acceptance criteria

- Setup page route: met — test "redirects to the setup page when setup is required" (status `{setup_required: true}`
  from `/` renders the SetupPage heading and the location becomes `/setup`).
- Login redirect with `next`: met — test "redirects to login with the current path as next when logged out"
  (started at `/some/path`, location becomes `/login?next=%2Fsome%2Fpath`).
- Wrong credentials in both languages: met — tests "shows the wrong-credentials error in English" and
  "…in German when the locale is de" (401 `invalid_credentials` → "Wrong username or password." /
  "Benutzername oder Passwort falsch.").
- `next` navigation: met — tests "navigates to the next path after a successful login" (`?next=/library` → `/library`)
  and "ignores an external next path" (`?next=https://evil.example` → `/`).
- Theme and locale applied: met — test "applies theme and locale from me" (`theme: "light"` sets `light` on `<html>`,
  removes `dark`, locale store `de`); extra test for the dark case.
- All texts via `defineMessages`: met — SetupPage and LoginPage keep their messages in the module; no hard-coded UI
  strings (the app name "betterspotify" is a brand name and goes through messages in both languages, like `Placeholder`).
- `scripts/check.sh` green: met, see above.

### Deviations and open questions

- The setup page's "redirect to `/login` when setup is not required" guard skips the redirect right after our own
  success (`!setup.isSuccess`): `onSuccess` sets `auth-status` to `setup_required: false`, which would otherwise bounce
  the freshly created user to `/login` instead of the app. Found by the setup-success test.
- `next` also rejects `//…` (protocol-relative), not only non-`/` values: `//evil.example` starts with `/` but is an
  open redirect. One extra condition; the acceptance criterion (`https://evil.example` → `/`) is covered.
- SetupPage navigates to `/` after success (the task does not name a destination; `/setup` gets no `next` from the
  AuthGate).
- The routes keep a `*` child inside `AuthGate` (→ `Placeholder`) so every path stays guarded, as before.
- AuthGate error states (status or me query failing with a non-401 error) are not specified by the task and are not
  covered by tests; the gate then falls through to the `me === null` check.
- The test toolkit's QueryClient follows the task exactly (`retry: false`, default `staleTime: 0`), so queries refetch
  on mount; the login/setup tests therefore mock `me`/`status` with the logged-in answers, as the server would answer
  after the cookie is set.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 253 passed (1 deselected), frontend 16 passed (3 files), vite build successful
- No findings. All acceptance criteria are met and covered by tests: setup redirect, login redirect with `next`, translated invalid-credentials error (en/de), safe `next` navigation, theme/locale applied, and all visible texts via `defineMessages`. The diff only touches the named files, adds no dependencies, and keeps existing tests intact.

