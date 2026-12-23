"""Check the external address and browser origin, and set response headers."""

import asyncio
from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from betterspotify.errors import error_body

_DEFAULT_PORTS = {"http": 80, "https": 443}
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# The shortcut endpoint ignores cookies and authenticates with an API token, so a foreign page cannot
# send it as the user; the iOS shortcut sends no Origin header.
# The login of native apps sets no cookie: a foreign page gains nothing from calling it.
_TOKEN_PATHS = frozenset({"/api/shortcut/import", "/api/auth/app-login"})
# Same for the protocols of bridges and analyzers: only their tokens count there.
_TOKEN_PREFIXES = ("/api/bridge/", "/api/analyzer/")
# These routes issue or use browser cookies regardless of any Authorization header.
_COOKIE_PATHS = frozenset({"/api/auth/setup", "/api/auth/login", "/api/auth/register"})
BODY_IDLE_SECONDS = 60
LOGIN_BODY_SECONDS = 30


def _needs_origin(method: str, path: str) -> bool:
    if method in _SAFE_METHODS or not path.startswith("/api/"):
        return False
    return path not in _TOKEN_PATHS and not path.startswith(_TOKEN_PREFIXES)


def has_bearer(headers: Headers) -> bool:
    return headers.get("authorization", "").lower().startswith("bearer ")


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    port = parts.port
    if port is None or port == _DEFAULT_PORTS.get(scheme):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


class OriginCheckMiddleware:
    def __init__(self, app: ASGIApp, allowed_origin: str) -> None:
        self.app = app
        self.allowed_origin = allowed_origin
        url = urlsplit(allowed_origin)
        self.https_hosts = {url.netloc} if url.scheme == "https" else set()
        if self.https_hosts and url.port is None:
            self.https_hosts.add(f"{url.netloc}:443")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path, method = scope["path"], scope["method"]
        headers = Headers(scope=scope)
        # Uvicorn sets the scheme from a trusted proxy. Docker checks health directly over HTTP.
        if self.https_hosts and (method, path) != ("GET", "/api/health"):
            hosts = headers.getlist("host")
            if scope["scheme"] != "https" or len(hosts) != 1 or hosts[0].lower() not in self.https_hosts:
                await JSONResponse(error_body("bad_request", "Expected the public HTTPS address"), 400)(
                    scope, receive, send
                )
                return
        if _needs_origin(method, path):
            cookie_only = path in _COOKIE_PATHS or path.startswith("/api/party-guest/")
            if (cookie_only or not has_bearer(headers)) and headers.getlist("origin") != [
                self.allowed_origin
            ]:
                await JSONResponse(error_body("bad_origin", "Cross-origin request refused"), 403)(
                    scope, receive, send
                )
                return
        await self.app(scope, receive, send)


class BodyTimeoutMiddleware:
    """Large uploads can take an hour at the proxy. Bound idle reads without timing out SSE or processing."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in _SAFE_METHODS:
            await self.app(scope, receive, send)
            return
        loop = asyncio.get_running_loop()
        deadline = float("inf")
        if scope["path"].startswith(("/api/auth/", "/api/party-guest/")):
            deadline = loop.time() + LOGIN_BODY_SECONDS

        async def read() -> Message:
            try:
                async with asyncio.timeout_at(min(deadline, loop.time() + BODY_IDLE_SECONDS)):
                    return await receive()
            except TimeoutError as exc:
                raise HTTPException(408, "Request body timed out") from exc

        await self.app(scope, read, send)


# Scripts only from the app itself: a title or name that somebody smuggles markup into cannot run anything.
# Only the catalog providers may supply external thumbnails.
_CONTENT_SECURITY_POLICY = "; ".join(
    (
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https://*.ytimg.com https://*.ggpht.com https://*.googleusercontent.com "
        "https://*.scdn.co https://*.spotifycdn.com https://*.spotifycdn.net https://*.sndcdn.com",
        "media-src 'self' blob:",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    )
)
_SECURITY_HEADERS = {
    "Content-Security-Policy": _CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    # Invite links have their token in the address.
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
    "X-Robots-Tag": "noindex, nofollow",
}
# One year, only for this host: what else runs below the domain is none of our business.
_HSTS = "max-age=31536000"


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp, https: bool) -> None:
        self.app = app
        self.headers = {**_SECURITY_HEADERS, **({"Strict-Transport-Security": _HSTS} if https else {})}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in self.headers.items():
                    headers.setdefault(name, value)
                if scope["path"].startswith("/api/"):
                    # Only media endpoints opt into HTTP caching. Partition those by login, too.
                    headers.setdefault("Cache-Control", "private, no-store")
                    if "no-store" not in headers["Cache-Control"]:
                        headers.add_vary_header("Cookie, Authorization")
                elif scope["path"] == "/register" or scope["path"].startswith("/party/"):
                    headers["Cache-Control"] = "private, no-store"
            await send(message)

        await self.app(scope, receive, send_with_headers)
