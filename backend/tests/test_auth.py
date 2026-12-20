"""Auth tests: setup, login, logout, session sliding and admin dependency."""

from collections.abc import Callable
from datetime import timedelta

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.config import Settings
from betterspotify.main import create_app
from betterspotify.models import User, UserSession, utcnow
from betterspotify.security import SESSION_COOKIE, require_admin, session_id_for
from tests.helpers import db_session


def test_status_before_and_after_setup(client: TestClient) -> None:
    assert client.get("/api/auth/status").json() == {"setup_required": True}
    response = client.post("/api/auth/setup", json={"username": "admin", "password": "adminpass1"})
    assert response.status_code == 201
    assert client.get("/api/auth/status").json() == {"setup_required": False}


def test_setup_creates_admin_and_cookie(client: TestClient) -> None:
    response = client.post("/api/auth/setup", json={"username": "admin", "password": "adminpass1"})
    assert response.status_code == 201
    body = response.json()
    assert body["username"] == "admin"
    assert body["role"] == "admin"
    cookie = response.headers["set-cookie"]
    assert "bs_session=" in cookie
    assert "httponly" in cookie.lower()
    assert "samesite=lax" in cookie.lower()
    assert "path=/" in cookie.lower()
    assert "secure" not in cookie.lower()


def test_secure_cookie_when_public_url_is_https(settings: Settings) -> None:
    https_settings = settings.model_copy(update={"public_url": "https://x.example"})
    app = create_app(https_settings)
    with TestClient(app, headers={"Origin": "https://x.example"}) as https_client:
        response = https_client.post("/api/auth/setup", json={"username": "admin", "password": "adminpass1"})
        assert response.status_code == 201
        assert "secure" in response.headers["set-cookie"].lower()


def test_second_setup_returns_setup_done(admin_client: TestClient) -> None:
    response = admin_client.post("/api/auth/setup", json={"username": "other", "password": "password123"})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "setup_done"


@pytest.mark.parametrize(
    ("username", "password", "code"),
    [
        ("a", "password123", "invalid_username"),
        ("admin", "short", "password_too_short"),
    ],
)
def test_setup_validation(client: TestClient, username: str, password: str, code: str) -> None:
    response = client.post("/api/auth/setup", json={"username": username, "password": password})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == code


def test_login_wrong_password_and_unknown_user(admin_client: TestClient) -> None:
    wrong = admin_client.post("/api/auth/login", json={"username": "admin", "password": "wrongpass1"})
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "invalid_credentials"
    unknown = admin_client.post("/api/auth/login", json={"username": "nobody", "password": "adminpass1"})
    assert unknown.status_code == 401
    assert unknown.json()["error"]["code"] == "invalid_credentials"


def test_login_username_is_case_insensitive(admin_client: TestClient) -> None:
    response = admin_client.post("/api/auth/login", json={"username": "ADMIN", "password": "adminpass1"})
    assert response.status_code == 200
    assert response.json()["username"] == "admin"


def test_me_and_logout(admin_client: TestClient) -> None:
    assert admin_client.get("/api/auth/me").status_code == 200
    with db_session(admin_client) as db:
        assert len(db.scalars(select(UserSession)).all()) == 1
    logout = admin_client.post("/api/auth/logout")
    assert logout.status_code == 204
    me = admin_client.get("/api/auth/me")
    assert me.status_code == 401
    assert me.json()["error"]["code"] == "not_authenticated"
    with db_session(admin_client) as db:
        assert db.scalars(select(UserSession)).all() == []


def test_session_id_is_hmac_of_cookie_token(admin_client: TestClient, settings: Settings) -> None:
    token = admin_client.cookies.get(SESSION_COOKIE)
    assert token
    with db_session(admin_client) as db:
        session = db.scalar(select(UserSession))
        assert session is not None
        assert session.id != token
        assert session.id == session_id_for(token, settings.session_secret)


def test_expired_session_is_rejected(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        session = db.scalar(select(UserSession))
        assert session is not None
        session.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    response = admin_client.get("/api/auth/me")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"


def test_sliding_session_extends_expiry(admin_client: TestClient) -> None:
    with db_session(admin_client) as db:
        session = db.scalar(select(UserSession))
        assert session is not None
        session.last_seen_at = utcnow() - timedelta(hours=2)
        session.expires_at = utcnow() + timedelta(days=1)
        db.commit()
    assert admin_client.get("/api/auth/me").status_code == 200
    now = utcnow()
    with db_session(admin_client) as db:
        session = db.scalar(select(UserSession))
        assert session is not None
        expected = now + timedelta(days=30)
        assert abs((session.expires_at - expected).total_seconds()) < 60


def test_require_admin(
    app: FastAPI,
    admin_client: TestClient,
    client_factory: Callable[[str], TestClient],
) -> None:
    @app.get("/api/_test/admin")
    def admin_only(user: User = Depends(require_admin)) -> dict[str, str]:
        return {"username": user.username}

    user_client = client_factory("alice")
    denied = user_client.get("/api/_test/admin")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "forbidden"
    allowed = admin_client.get("/api/_test/admin")
    assert allowed.status_code == 200
    assert allowed.json() == {"username": "admin"}
