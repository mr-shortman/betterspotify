# 015 Frontend: setup, login, auth gate

Status: open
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

- [ ] `AuthGate` with `GET /api/auth/status` → `{setup_required: true}` renders the setup page route
- [ ] `AuthGate` with `setup_required: false` and `GET /api/auth/me` → 401 navigates to `/login?next=%2Fsome%2Fpath` when
      started at `/some/path`
- [ ] Login with a 401 `invalid_credentials` answer shows "Wrong username or password." (English) and the German text when
      the locale is `de`
- [ ] Successful login navigates to the `next` path; `next=https://evil.example` navigates to `/`
- [ ] A `me` with `theme: "light"` sets class `light` on `<html>`; `locale: "de"` switches the locale store to `de`
- [ ] All visible texts come from `defineMessages` in both languages
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No layout/sidebar yet (task 016), no register page (task 045).
- No `localStorage` for auth state; the cookie is the session.

## Report

(written by the implementer)

## Review

(written by the reviewer)
