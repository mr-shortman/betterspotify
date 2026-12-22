"""Security middleware, login rate limit and startup safety tests."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from betterspotify.config import Settings
from betterspotify.main import create_app
from betterspotify.middleware import origin_of
from betterspotify.ratelimit import RateLimiter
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


def test_https_with_default_secret_refuses_to_start(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError):
        create_app(Settings(data_dir=tmp_path / "data", public_url="https://x.example"))


def test_https_with_custom_secret_starts(tmp_path: Path) -> None:
    app = create_app(
        Settings(
            data_dir=tmp_path / "data",
            public_url="https://x.example",
            session_secret="a-real-secret",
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
