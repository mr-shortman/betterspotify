# 003 Origin check, login rate limit, startup safety

Status: done
Depends on: 002
Milestone: M1

## Goal

State-changing API requests from foreign origins are refused, login and setup are limited to 5 attempts per minute and
IP, and the app refuses to start over HTTPS with the development session secret.

## Background

- SPEC §8: CSRF protection = SameSite=Lax plus Origin check; rate limit 5 per minute per client IP, sliding window, in
  memory. uvicorn runs with `proxy_headers`, so `request.client.host` already is the forwarded client IP.
- Origin of `PUBLIC_URL`: scheme + host + port, default ports dropped (`https://a.b:443/x` → `https://a.b`).
- Every attempt counts (also successful ones). Limiter state lives on `app.state.login_limiter`, created in
  `create_app`, so each test app starts fresh.

## Files

- `backend/src/betterspotify/ratelimit.py` (new): `class RateLimiter(limit: int = 5, window_s: float = 60,
  clock: Callable[[], float] = time.monotonic)` with `hit(key: str) -> bool` (True = allowed; keeps timestamps per key in a
  deque, drops entries older than the window); dependency `login_rate_limit(request: Request) -> None` raising
  `AppError(429, "rate_limited", ...)`
- `backend/src/betterspotify/middleware.py` (new): `origin_of(url: str) -> str`; pure ASGI middleware class
  `OriginCheckMiddleware(app, allowed_origin: str)`: for HTTP requests whose path starts with `/api/` and whose method is
  not GET/HEAD/OPTIONS, the `origin` header must equal `allowed_origin`, else respond 403 with
  `error_body("bad_origin", "Cross-origin request refused")`
- `backend/src/betterspotify/main.py`: in `create_app`: raise `RuntimeError` if `settings.public_url` starts with
  `https://` and `settings.session_secret == "dev-insecure-change-me"`; add the middleware; create
  `app.state.login_limiter = RateLimiter()`
- `backend/src/betterspotify/api/auth.py`: `Depends(login_rate_limit)` on setup and login
- `backend/tests/test_security.py` (new)

## Acceptance criteria

- [x] `origin_of("https://music.example.ts.net/")` → `"https://music.example.ts.net"`,
      `origin_of("http://localhost:5173/x")` → `"http://localhost:5173"`, `origin_of("https://a.b:443")` → `"https://a.b"`
- [x] POST `/api/auth/login` without `Origin` → 403 `bad_origin`; with `Origin: http://evil.example` → 403; with the
      right origin → normal answer (401 for bad credentials)
- [x] GET `/api/auth/status` without `Origin` → 200
- [x] `RateLimiter(limit=2, window_s=60, clock=fake)`: 3rd hit at t=1 → False; at t=61.5 → True again
- [x] 6th login attempt within a minute from the same client → 429 `rate_limited` (also when the password is right)
- [x] `create_app(Settings(public_url="https://x.example"))` with the default secret → `RuntimeError`; with another
      secret → works
- [x] All existing tests still green without changes to their assertions
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No CSRF tokens, no CORS middleware (same-origin app).
- Do not use `BaseHTTPMiddleware` (it breaks streaming responses used later for SSE).
- Do not read `X-Forwarded-For` yourself.

## Report

Implemented on branch `task/003` (based on `task/002`, since `002` is still in review and not merged to
`develop`). `scripts/check.sh` green.

- `backend/src/betterspotify/ratelimit.py`: `RateLimiter` with per-key timestamp deques and sliding window,
  `login_rate_limit` FastAPI dependency using `request.client.host` and `app.state.login_limiter`, raising
  `AppError(429, "rate_limited", ...)`.
- `backend/src/betterspotify/middleware.py`: `origin_of` (drops default ports), pure ASGI `OriginCheckMiddleware`
  that refuses unsafe methods under `/api/` whose `Origin` header does not match `allowed_origin` with 403
  `bad_origin` and message `Cross-origin request refused`.
- `backend/src/betterspotify/main.py`: startup `RuntimeError` for HTTPS `PUBLIC_URL` with the development
  session secret, registered middleware, created `app.state.login_limiter`.
- `backend/src/betterspotify/api/auth.py`: `Depends(login_rate_limit)` on setup and login.
- `backend/tests/test_security.py`: origin parsing, sliding-window limiter, origin check on login/status, sixth
  login attempt with correct password returns 429, HTTPS startup secret checks.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 44 passed, frontend 5 passed

No findings. Acceptance criteria met and covered by `backend/tests/test_security.py`; pure ASGI middleware, no
`BaseHTTPMiddleware`, no manual `X-Forwarded-For` parsing, no changes outside named files, existing tests unchanged.
