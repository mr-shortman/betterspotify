"""Security middleware, login rate limit and startup safety tests."""

import asyncio
import importlib
import logging
import pkgutil
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier
from typing import Any

import pytest
import uvicorn
from fastapi import APIRouter, FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from homejam import __main__ as server
from homejam import api, security
from homejam.api.party_guest import guest_token
from homejam.config import ConfigError, Settings, check_data_dir, get_settings
from homejam.errors import AppError
from homejam.logging_setup import JsonFormatter, WithoutQuery
from homejam.main import MAX_BODY_BYTES, create_app
from homejam.middleware import origin_of
from homejam.models import User, UserSession, utcnow
from homejam.ratelimit import ACCOUNT_LIMIT, RateLimiter, address_key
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
    assert app.title == "Homejam"


@pytest.mark.parametrize(
    "url",
    [
        "https://",
        "ftp://x.example",
        "https://user@x.example",
        "https://x.example/base",
        "https://x.example?x=1",
        "https://x.example#part",
        "https://x.example:90000",
        " https://x.example",
    ],
)
def test_public_url_is_one_origin(url: str) -> None:
    with pytest.raises(ValidationError):
        Settings(public_url=url)


def test_production_requires_https(settings: Settings) -> None:
    settings.require_https = True
    with pytest.raises(ConfigError, match="PUBLIC_URL"):
        create_app(settings)


@pytest.mark.parametrize("url", ["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000"])
def test_trying_it_out_on_the_own_computer_needs_no_https(settings: Settings, url: str) -> None:
    settings.require_https = True
    settings.public_url = url
    create_app(settings)


def test_a_data_folder_of_root_is_explained(settings: Settings) -> None:
    settings.data_dir.mkdir()
    settings.data_dir.chmod(0o500)
    try:
        with pytest.raises(ConfigError, match=r"sudo chown -R \d+:\d+"):
            check_data_dir(settings)
    finally:
        settings.data_dir.chmod(0o700)
    check_data_dir(settings)


def test_the_server_says_in_one_line_what_is_wrong(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PUBLIC_URL", "music.example.com")
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: pytest.fail("started"))
    get_settings.cache_clear()
    try:
        with pytest.raises(SystemExit, match=r"Homejam cannot start\. PUBLIC_URL: .*HTTP\(S\) origin"):
            server.main()
    finally:
        get_settings.cache_clear()


@pytest.mark.parametrize("proxies", ["*", "0.0.0.0/0", "::/0", "127.0.0.1,typo"])
def test_invalid_proxy_configuration_is_rejected(proxies: str) -> None:
    with pytest.raises(ValidationError):
        Settings(trusted_proxies=proxies)


def test_only_the_proxy_can_supply_the_https_scheme(settings: Settings) -> None:
    settings.public_url = "https://music.example"
    settings.session_secret = "a" * 64
    app = create_app(settings)
    # Uvicorn and Starlette describe the same ASGI scope with different types.
    proxy: Any = ProxyHeadersMiddleware(app, trusted_hosts="172.30.250.2")  # type: ignore[arg-type]
    forwarded = {"X-Forwarded-Proto": "https"}
    with TestClient(proxy, base_url="http://music.example", client=("172.30.250.2", 9000)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/auth/status").status_code == 400
        assert client.get("/api/auth/status", headers=forwarded).status_code == 200
        for host in ("another.example", "music.example:81"):
            assert client.get("/api/auth/status", headers={**forwarded, "Host": host}).status_code == 400
    with TestClient(proxy, base_url="http://music.example", client=("172.30.250.3", 9000)) as direct:
        assert direct.get("/api/auth/status", headers=forwarded).status_code == 400


def test_concurrent_setup_creates_one_admin(
    app: FastAPI, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    ready = Barrier(2, timeout=10)

    def hash_together(password: str) -> str:
        ready.wait()
        return security.hash_password(password)

    def setup(username: str) -> int:
        body = {"username": username, "password": "password123", "code": app.state.setup_code.value}
        return client.post("/api/auth/setup", json=body).status_code

    monkeypatch.setattr("homejam.api.auth.hash_password", hash_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(setup, ["first", "second"])) == [201, 409]
    with db_session(client) as db:
        assert list(db.scalars(select(User.role))) == ["admin"]


def test_sliding_login_has_an_absolute_deadline(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        session = db.scalars(select(UserSession)).one()
        session.created_at = utcnow() - security.SESSION_LIFETIME + timedelta(hours=5)
        session.last_seen_at = utcnow() - timedelta(hours=2)
        db.commit()
    assert admin_client.get("/api/auth/me").status_code == 200
    with db_session(admin_client) as db:
        session = db.scalars(select(UserSession)).one()
        assert session.expires_at == session.created_at + security.SESSION_LIFETIME
        session.created_at = utcnow() - security.SESSION_LIFETIME
        db.commit()
    assert admin_client.get("/api/auth/me").status_code == 401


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

    proxy = Settings(trusted_proxies="127.0.0.1,172.18.0.1")
    middleware = ProxyHeadersMiddleware(app, trusted_hosts=proxy.trusted_proxies)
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
    monkeypatch.setattr("homejam.ratelimit.MAX_KEYS", 3)
    now = 0.0
    limiter = RateLimiter(clock=lambda: now)
    for key in "abc":
        limiter.hit(key)
    assert not limiter.hit("d")
    assert limiter.hit("a")
    assert len(limiter._hits) == 3
    now = 100.0
    limiter.hit("d")
    assert set(limiter._hits) == {"d"}


def test_an_in_progress_password_check_reserves_its_slot() -> None:
    limiter = RateLimiter(limit=1)

    def verify() -> bool:
        with pytest.raises(AppError) as error:
            limiter.check("one", lambda: True)
        assert error.value.status == 429
        assert limiter.check("other", lambda: True)
        return True

    assert limiter.check("one", verify)
    assert not limiter.check("one", lambda: False)
    with pytest.raises(AppError):
        limiter.check("one", verify)


@pytest.mark.parametrize("path", ["/api/auth/login", "/api/auth/app-login", "/api/party-guest/join"])
def test_public_forms_have_small_bodies(client: TestClient, path: str) -> None:
    assert client.post(path, json={"data": "x" * 8192}).status_code == 413


def test_cookie_endpoints_always_require_origin(app: FastAPI, client: TestClient) -> None:
    browser = TestClient(app, headers={"Authorization": "Bearer ignored"})
    for path in ("/api/auth/login", "/api/auth/setup", "/api/auth/register", "/api/party-guest/join"):
        assert browser.post(path, json={}).status_code == 403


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
    assert (
        client.request(
            method, path, content=b"broken", headers={"Content-Type": "application/json"}
        ).status_code
        == 401
    )


def test_large_json_is_not_parsed_before_login(client: TestClient) -> None:
    response = client.post("/api/uploads/import", content=b"{", headers={"Content-Type": "application/json"})
    assert response.status_code == 401


def test_stalled_login_body_times_out(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("homejam.middleware.LOGIN_BODY_SECONDS", 0)
    messages = []

    async def receive() -> Any:
        await asyncio.sleep(0)
        return {"type": "http.request", "body": b"{}"}

    async def send(message: Any) -> None:
        messages.append(message)

    scope: Any = {
        "type": "http",
        "method": "POST",
        "path": "/api/auth/login",
        "headers": [(b"origin", b"http://testserver"), (b"content-type", b"application/json")],
        "query_string": b"",
    }
    asyncio.run(app(scope, receive, send))
    assert messages[0]["status"] == 408


# --- headers --------------------------------------------------------------------------------------------


def test_security_headers(client: TestClient) -> None:
    for path in ("/api/health", "/api/auth/me", "/missing"):
        headers = client.get(path).headers
        assert "script-src 'self';" in headers["content-security-policy"]
        assert "frame-ancestors 'none'" in headers["content-security-policy"]
        assert headers["x-content-type-options"] == "nosniff"
        assert headers["referrer-policy"] == "no-referrer"
        # Would lock out everybody who uses the server in the home network without https.
        assert "strict-transport-security" not in headers
    assert client.get("/api/auth/status").headers["cache-control"] == "private, no-store"


@pytest.mark.parametrize("prefix", ["/api/auth/invite/", "/api/invites/", "/party/", "/api/me/sessions/"])
def test_access_logs_omit_credentials_in_paths(prefix: str) -> None:
    path = prefix + "private-value?q=private-search"
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, "GET %s", (path,), None)
    assert WithoutQuery().filter(record)
    assert record.getMessage() == "GET " + prefix + "[redacted]"


def test_provider_links_are_omitted_from_logs() -> None:
    url = "https://media.example/download?signature=private-value"
    record = logging.LogRecord("provider", logging.WARNING, "", 0, "Download failed for %s", (url,), None)
    record.exc_info = (OSError, OSError(url), None)
    line = JsonFormatter().format(record)
    assert "private-value" not in line
    assert "Download failed" in line


def test_sensitive_responses_are_not_cached(admin_client: TestClient) -> None:
    for response in (
        admin_client.post("/api/invites"),
        admin_client.post("/api/me/tokens", json={"name": "shortcut"}),
        admin_client.get("/api/me/sessions"),
        admin_client.get("/api/auth/invite/unknown"),
    ):
        assert response.headers["cache-control"] == "private, no-store"


def test_hsts_with_https(settings: Settings) -> None:
    https = settings.model_copy(update={"public_url": "https://x.example", "session_secret": "s" * 32})
    with TestClient(create_app(https)) as client:
        assert client.get("/api/health").headers["strict-transport-security"] == "max-age=31536000"


def test_server_trusts_only_the_configured_proxies(monkeypatch: pytest.MonkeyPatch) -> None:
    options: dict[str, Any] = {}
    settings = Settings(trusted_proxies="172.30.250.2")
    masks: list[int] = []
    monkeypatch.setattr(server, "get_settings", lambda: settings)
    monkeypatch.setenv("SESSION_SECRET", "test-value")
    monkeypatch.setattr(server.os, "umask", masks.append)
    monkeypatch.setattr(uvicorn, "run", lambda *_args, **kwargs: options.update(kwargs))
    server.main()
    assert options["forwarded_allow_ips"] == settings.trusted_proxies
    assert options["proxy_headers"] and options["ws"] == "none"
    assert 0 < options["limit_concurrency"] <= 256
    assert "SESSION_SECRET" not in server.os.environ
    assert masks == [0o077]
