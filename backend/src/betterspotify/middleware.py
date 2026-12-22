"""Pure ASGI middleware refusing state-changing API requests from foreign origins (SPEC section 8)."""

from urllib.parse import urlsplit

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from betterspotify.errors import error_body

_DEFAULT_PORTS = {"http": 80, "https": 443}
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# The shortcut endpoint ignores cookies and authenticates with an API token, so a foreign page cannot
# send it as the user; the iOS shortcut sends no Origin header.
# The login of native apps sets no cookie: a foreign page gains nothing from calling it.
_TOKEN_PATHS = frozenset({"/api/shortcut/import", "/api/auth/app-login"})
# Same for the bridge protocol: only the bridge token counts there.
_TOKEN_PREFIX = "/api/bridge/"


def _needs_origin(method: str, path: str) -> bool:
    if method in _SAFE_METHODS or not path.startswith("/api/"):
        return False
    return path not in _TOKEN_PATHS and not path.startswith(_TOKEN_PREFIX)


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
