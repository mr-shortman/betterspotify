"""Security middleware, login rate limit and startup safety tests."""

import asyncio
import importlib
import pkgutil
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from fastapi import APIRouter, FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from betterspotify import __main__ as server
from betterspotify import api, security
from betterspotify.api.party_guest import guest_token
from betterspotify.config import Settings
from betterspotify.main import MAX_BODY_BYTES, create_app
from betterspotify.middleware import origin_of
from betterspotify.ratelimit import ACCOUNT_LIMIT, RateLimiter, address_key
from tests.helpers import create_user, db_session


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://music.example.ts.net/", "https://music.example.ts.net"),
        ("http://localhost:5173/x", "http://localhost:5173"),
        ("https://a.b:443", "https://a.b"),
        ("http://a.b:80/path", "http://a.b"),
    ],
)
def test_origin_of(url: str, expected: str) -> None:
    assert origin_of(url) == expected


def test_rate_limiter_sliding_window() -> None:
    now = 0.0
    limiter = RateLimiter(limit=2, window_s=60, clock=lambda: now)
    assert limiter.hit("1.2.3.4") is True
    assert limiter.hit("1.2.3.4") is True
    now = 1.0
    assert limiter.hit("1.2.3.4") is False
    now = 61.5
    assert limiter.hit("1.2.3.4") is True


def test_post_without_origin_is_refused(app: FastAPI) -> None:
    with TestClient(app) as client:
        response = client.post("/api/auth/login", json={"username": "admin", "password": "password123"})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "bad_origin"


def test_post_with_foreign_origin_is_refused(app: FastAPI) -> None:
    with TestClient(app, headers={"Origin": "http://evil.example"}) as client:
        response = client.post("/api/auth/login", json={"username": "admin", "password": "password123"})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "bad_origin"


def test_post_with_allowed_origin_reaches_auth(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"username": "admin", "password": "password123"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_credentials"


def test_get_without_origin_is_allowed(app: FastAPI) -> None:
    with TestClient(app) as client:
        response = client.get("/api/auth/status")
    assert response.status_code == 200


def test_login_is_rate_limited_after_five_attempts(client: TestClient) -> None:
    with db_session(client) as db:
        create_user(db, "admin")
    statuses = []
    for _ in range(6):
        response = client.post("/api/auth/login", json={"username": "admin", "password": "password123"})
        statuses.append(response.status_code)
    assert statuses == [200, 200, 200, 200, 200, 429]
    assert response.json()["error"]["code"] == "rate_limited"


@pytest.mark.parametrize("secret", ["dev-insecure-change-me", "change-me", "s" * 31])
def test_https_with_weak_secret_refuses_to_start(tmp_path: Path, secret: str) -> None:
    with pytest.raises(RuntimeError):
        create_app(
            Settings(data_dir=tmp_path / "data", public_url="https://x.example", session_secret=secret)
        )


def test_https_with_custom_secret_starts(tmp_path: Path) -> None:
    app = create_app(
        Settings(
            data_dir=tmp_path / "data",
            public_url="https://x.example",
            session_secret="s" * 32,
        )
    )
    assert app.title == "betterspotify"


@pytest.mark.parametrize(
    "peer,forwarded,client",
    [
        # Behind a proxy that appends the real address to what the client claims.
        ("172.18.0.1", "6.6.6.6, 203.0.113.9", "203.0.113.9"),
        ("127.0.0.1", "100.101.102.103", "100.101.102.103"),
        # Not from a proxy: the header is a claim of the client.
        ("203.0.113.9", "6.6.6.6", "203.0.113.9"),
    ],
)
def test_clients_cannot_invent_their_address(peer: str, forwarded: str, client: str) -> None:
    seen: list[str] = []

    async def app(scope: Any, _receive: Any, _send: Any) -> None:
        seen.append(scope["client"][0])

    middleware = ProxyHeadersMiddleware(app, trusted_hosts=Settings().trusted_proxies)
    scope: Any = {
        "type": "http",
        "scheme": "http",
        "client": (peer, 1),
        "headers": [(b"x-forwarded-for", forwarded.encode())],
    }
    asyncio.run(middleware(scope, None, None))  # type: ignore[arg-type]
    assert seen == [client]


# --- who gets in ----------------------------------------------------------------------------------------

PUBLIC_ENDPOINTS = {
    "/api/health",
    "/api/auth/status",
    "/api/auth/setup",
    "/api/auth/login",
    "/api/auth/app-login",
    "/api/auth/register",
    "/api/auth/invite/{token}",
    # The clock of the parties.
    "/api/time",
    # Joining needs the link of a public party; everything else there needs the cookie one gets for it.
    "/api/party-guest/link",
    "/api/party-guest/join",
}
LOGIN_CHECKS = {
    security.current_session,
    security.token_user,
    security.token_bridge,
    security.token_analyzer,
    guest_token,
}


def _calls(dependant: Dependant) -> Iterator[object]:
    yield dependant.call
    for dependency in dependant.dependencies:
        yield from _calls(dependency)


def test_every_other_endpoint_needs_a_login() -> None:
    public = set()
    for info in pkgutil.iter_modules(api.__path__):
        router = getattr(importlib.import_module(f"{api.__name__}.{info.name}"), "router", None)
        for route in router.routes if isinstance(router, APIRouter) else ():
            assert isinstance(route, APIRoute)
            if LOGIN_CHECKS.isdisjoint(_calls(route.dependant)):
                public.add(route.path)
    assert public == PUBLIC_ENDPOINTS


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_description_is_not_public(client: TestClient, path: str) -> None:
    assert client.get(path).status_code == 404


# --- limits ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("host", "expected"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"),
        ("testclient", "testclient"),
    ],
)
def test_address_key(host: str, expected: str) -> None:
    assert address_key(host) == expected


def test_rate_limiter_forgets_old_addresses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("betterspotify.ratelimit.MAX_KEYS", 3)
    now = 0.0
    limiter = RateLimiter(clock=lambda: now)
    for key in "abc":
        limiter.hit(key)
    now = 100.0
    limiter.hit("d")
    assert set(limiter._hits) == {"d"}


def test_failed_logins_of_an_account_are_limited_for_all_addresses(app: FastAPI, client: TestClient) -> None:
    app.state.login_limiter = RateLimiter(limit=1000)
    with db_session(client) as db:
        create_user(db, "admin")
        create_user(db, "other")
    for _ in range(ACCOUNT_LIMIT):
        wrong = client.post("/api/auth/login", json={"username": "Admin", "password": "wrong"})
        assert wrong.status_code == 401
    right = {"username": "admin", "password": "password123"}
    assert client.post("/api/auth/login", json=right).status_code == 429
    assert client.post("/api/auth/app-login", json={**right, "device_name": "x"}).status_code == 429
    assert client.post("/api/auth/login", json={**right, "username": "other"}).status_code == 200


def test_password_change_counts_wrong_passwords(app: FastAPI, admin_client: TestClient) -> None:
    app.state.account_limiter = RateLimiter(limit=1)
    body = {"current_password": "wrong", "new_password": "newpassword1"}
    assert admin_client.post("/api/me/password", json=body).status_code == 403
    assert admin_client.post("/api/me/password", json=body).status_code == 429


def test_too_many_hashes_at_once_are_refused(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security, "HASH_WAIT_S", 0)
    with security._hash_slot(), security._hash_slot():
        response = client.post("/api/auth/login", json={"username": "admin", "password": "password123"})
    assert response.status_code == 429


def test_large_body_is_refused_before_the_login(client: TestClient) -> None:
    body = {"username": "admin", "password": "x" * MAX_BODY_BYTES}
    assert client.post("/api/auth/login", json=body).status_code == 413

    def pieces() -> Iterator[bytes]:
        for _ in range(3):
            yield b" " * (MAX_BODY_BYTES // 2)

    chunked = client.post("/api/auth/login", content=pieces(), headers={"Content-Type": "application/json"})
    assert chunked.status_code == 413


@pytest.mark.parametrize(
    ("method", "path"),
    [("PUT", "/api/admin/cookies"), ("PUT", "/api/playlists/1/cover"), ("POST", "/api/spotify-imports/csv")],
)
def test_forms_are_not_read_without_a_login(client: TestClient, method: str, path: str) -> None:
    # A form this broken would be a 400 if it was parsed.
    headers = {"Content-Type": "multipart/form-data; boundary=x"}
    assert client.request(method, path, content=b"broken", headers=headers).status_code == 401


# --- headers --------------------------------------------------------------------------------------------


def test_security_headers(client: TestClient) -> None:
    for path in ("/api/health", "/api/auth/me", "/missing"):
        headers = client.get(path).headers
        assert "script-src 'self';" in headers["content-security-policy"]
        assert "frame-ancestors 'none'" in headers["content-security-policy"]
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["referrer-policy"] == "same-origin"
        # Would lock out everybody who uses the server in the home network without https.
        assert "strict-transport-security" not in headers
    assert client.get("/api/auth/status").headers["cache-control"] == "private, no-cache"


def test_hsts_with_https(settings: Settings) -> None:
    https = settings.model_copy(update={"public_url": "https://x.example", "session_secret": "s" * 32})
    with TestClient(create_app(https)) as client:
        assert client.get("/api/health").headers["strict-transport-security"] == "max-age=31536000"


def test_server_trusts_only_the_configured_proxies(monkeypatch: pytest.MonkeyPatch) -> None:
    options: dict[str, Any] = {}
    monkeypatch.setattr(uvicorn, "run", lambda *_args, **kwargs: options.update(kwargs))
    server.main()
    assert options["forwarded_allow_ips"] == Settings().trusted_proxies
