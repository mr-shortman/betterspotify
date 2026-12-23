"""Pure ASGI middlewares: refuse state-changing API requests from foreign origins, and tell browsers what
pages of the app may do."""

from urllib.parse import urlsplit

from starlette.datastructures import Headers, MutableHeaders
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

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and _needs_origin(scope["method"], scope["path"]):
            headers = Headers(scope=scope)
            # Browsers do not let a foreign page send a bearer token, and with it cookies are ignored.
            if not has_bearer(headers) and headers.get("origin") != self.allowed_origin:
                response = JSONResponse(
                    error_body("bad_origin", "Cross-origin request refused"),
                    status_code=403,
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


# Scripts only from the app itself: a title or name that somebody smuggles markup into cannot run anything.
# Pictures of search results come directly from YouTube, Google and Spotify, whose hosts change.
_CONTENT_SECURITY_POLICY = "; ".join(
    (
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob:",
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
    "Referrer-Policy": "same-origin",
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
                    # Answers belong to one user: no cache between the server and the browser may keep them.
                    headers.setdefault("Cache-Control", "private, no-cache")
            await send(message)

        await self.app(scope, receive, send_with_headers)
