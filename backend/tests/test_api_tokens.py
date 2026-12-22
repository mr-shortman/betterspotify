"""Personal API token tests (task 072, SPEC section 3.8, appendix B)."""

from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from starlette.requests import Request

from betterspotify.db import make_engine
from betterspotify.errors import AppError
from betterspotify.migrate import alembic_config
from betterspotify.models import ApiToken, User, utcnow
from betterspotify.security import session_id_for, token_user


def _request(app: FastAPI, headers: dict[str, str]) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(name.lower().encode(), value.encode()) for name, value in headers.items()],
            "app": app,
        }
    )


def test_create_lists_and_stores_only_hmac(admin_client: TestClient, app: FastAPI) -> None:
    response = admin_client.post("/api/me/tokens", json={"name": " iPhone "})
    assert response.status_code == 201
    body = response.json()
    assert body["name"] == "iPhone"
    assert body["last_used_at"] is None
    assert set(body) == {"id", "name", "created_at", "last_used_at", "token"}
    token = body["token"]
    assert token.startswith("bs_")

    listed = admin_client.get("/api/me/tokens")
    assert listed.status_code == 200
    items = listed.json()
    assert len(items) == 1
    assert items[0] == {
        "id": body["id"],
        "name": "iPhone",
        "created_at": body["created_at"],
        "last_used_at": None,
    }
    assert "token" not in items[0]

    with app.state.sessionmaker() as db:
        row = db.get(ApiToken, body["id"])
        assert row is not None
        assert row.token_hash == session_id_for(token, app.state.settings.session_secret)
        assert row.token_hash != token
        stored = db.execute(text("SELECT * FROM api_tokens WHERE id = :id"), {"id": body["id"]}).one()
        assert token not in str(tuple(stored))


def test_name_validation(admin_client: TestClient) -> None:
    for name in ("", "   ", "x" * 51):
        response = admin_client.post("/api/me/tokens", json={"name": name})
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "validation_error"

    response = admin_client.post("/api/me/tokens", json={"name": "x" * 50})
    assert response.status_code == 201
    assert response.json()["name"] == "x" * 50


def test_list_returns_only_own_tokens_newest_first(app: FastAPI, client_factory: Any) -> None:
    first_user = client_factory("alice")
    second_user = client_factory("bob")
    assert first_user.post("/api/me/tokens", json={"name": "first"}).status_code == 201
    assert first_user.post("/api/me/tokens", json={"name": "second"}).status_code == 201
    assert second_user.post("/api/me/tokens", json={"name": "other"}).status_code == 201

    first_items = first_user.get("/api/me/tokens").json()
    assert [item["name"] for item in first_items] == ["second", "first"]
    second_items = second_user.get("/api/me/tokens").json()
    assert [item["name"] for item in second_items] == ["other"]


def test_delete_own_and_other_users_token(app: FastAPI, client_factory: Any) -> None:
    first_user = client_factory("alice")
    second_user = client_factory("bob")
    created = second_user.post("/api/me/tokens", json={"name": "phone"}).json()

    response = first_user.delete(f"/api/me/tokens/{created['id']}")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "token_not_found"
    assert [item["id"] for item in second_user.get("/api/me/tokens").json()] == [created["id"]]

    response = second_user.delete(f"/api/me/tokens/{created['id']}")
    assert response.status_code == 204
    assert second_user.get("/api/me/tokens").json() == []


def test_token_user_authenticates_and_updates_last_used(app: FastAPI, admin_client: TestClient) -> None:
    created = admin_client.post("/api/me/tokens", json={"name": "phone"}).json()
    token = created["token"]

    with app.state.sessionmaker() as db:
        user = token_user(_request(app, {"Authorization": f"Bearer {token}"}), db)
        assert user.username == "admin"
        row = db.get(ApiToken, created["id"])
        assert row is not None
        first_used = row.last_used_at
        assert first_used is not None

        recent = utcnow() - timedelta(minutes=30)
        row.last_used_at = recent
        db.commit()
        token_user(_request(app, {"Authorization": f"bearer {token}"}), db)
        assert row.last_used_at == recent

        stale = utcnow() - timedelta(hours=2)
        row.last_used_at = stale
        db.commit()
        token_user(_request(app, {"Authorization": f"Bearer {token}"}), db)
        assert row.last_used_at is not None
        assert row.last_used_at > stale


def test_token_user_rejects_missing_malformed_and_unknown_tokens(
    app: FastAPI, admin_client: TestClient
) -> None:
    created = admin_client.post("/api/me/tokens", json={"name": "phone"}).json()
    token = created["token"]

    cases = [
        {},
        {"Authorization": f"Basic {token}"},
        {"Authorization": "Bearer bs_wrong"},
        {"Authorization": "Bearer"},
        {"Authorization": f"Bearer {token} extra"},
    ]
    with app.state.sessionmaker() as db:
        for headers in cases:
            with pytest.raises(AppError) as exc_info:
                token_user(_request(app, headers), db)
            assert exc_info.value.status == 401
            assert exc_info.value.code == "not_authenticated"

    assert admin_client.delete(f"/api/me/tokens/{created['id']}").status_code == 204
    with app.state.sessionmaker() as db:
        with pytest.raises(AppError) as exc_info:
            token_user(_request(app, {"Authorization": f"Bearer {token}"}), db)
        assert exc_info.value.status == 401
        assert exc_info.value.code == "not_authenticated"


def test_tracks_endpoint_rejects_token_without_cookie(app: FastAPI, admin_client: TestClient) -> None:
    token = admin_client.post("/api/me/tokens", json={"name": "phone"}).json()["token"]
    raw = TestClient(app)
    response = raw.get("/api/tracks", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "not_authenticated"


def test_password_change_keeps_tokens(app: FastAPI, client_factory: Any) -> None:
    client = client_factory("carol")
    created = client.post("/api/me/tokens", json={"name": "phone"}).json()
    response = client.post(
        "/api/me/password", json={"current_password": "password123", "new_password": "newpassword1"}
    )
    assert response.status_code == 204
    assert [item["id"] for item in client.get("/api/me/tokens").json()] == [created["id"]]
    with app.state.sessionmaker() as db:
        user = token_user(_request(app, {"Authorization": f"Bearer {created['token']}"}), db)
        assert user.username == "carol"


def test_deleting_user_deletes_tokens(app: FastAPI, client_factory: Any) -> None:
    client = client_factory("dave")
    created = client.post("/api/me/tokens", json={"name": "phone"}).json()
    with app.state.sessionmaker() as db:
        user = db.scalar(select(User).where(User.username == "dave"))
        assert user is not None
        db.delete(user)
        db.commit()
        assert db.get(ApiToken, created["id"]) is None
        assert db.execute(text("SELECT COUNT(*) FROM api_tokens")).scalar() == 0


def test_upgrade_from_0002_preserves_data(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "upgrade.db")
    config = alembic_config(engine)
    command.upgrade(config, "0002")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, username, password_hash, role, created_at) "
                "VALUES (1, 'ada', 'hash', 'admin', '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO spotify_imports (id, user_id, source, url, name, status, created_at) "
                "VALUES (1, 1, 'link', 'https://open.spotify.com/playlist/x', 'Mix', 'searching', "
                "'2026-01-01 00:00:00')"
            )
        )

    command.upgrade(config, "head")

    with engine.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM users")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM spotify_imports")).scalar_one() == 1
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(api_tokens)"))}
        indexes = {row[1] for row in connection.execute(text("PRAGMA index_list(api_tokens)"))}
    assert version == "0008"
    assert columns == {"id", "user_id", "name", "token_hash", "created_at", "last_used_at"}
    assert "ix_api_tokens_user_id" in indexes
    engine.dispose()
