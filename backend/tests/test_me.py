"""Settings, password change and session tests (task 040, SPEC appendix B "Me")."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

ORIGIN = {"Origin": "http://testserver"}


def _login(app: FastAPI, username: str, password: str = "password123") -> TestClient:
    client = TestClient(app, headers=ORIGIN)
    response = client.post("/api/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200
    return client


def test_patch_applies_only_present_fields(admin_client: TestClient) -> None:
    response = admin_client.patch("/api/me", json={"locale": "de", "theme": "light"})
    assert response.status_code == 200
    body = response.json()
    assert body["locale"] == "de"
    assert body["theme"] == "light"
    assert body["normalize_volume"] is True

    response = admin_client.patch("/api/me", json={"locale": None})
    assert response.status_code == 200
    body = response.json()
    assert body["locale"] is None
    assert body["theme"] == "light"
    assert body["normalize_volume"] is True

    response = admin_client.patch("/api/me", json={"normalize_volume": False})
    assert response.status_code == 200
    body = response.json()
    assert body["normalize_volume"] is False
    assert body["locale"] is None


def test_patch_appearance(admin_client: TestClient) -> None:
    me = admin_client.get("/api/auth/me").json()
    assert (me["theme"], me["color"]) == ("system", "cover")

    body = admin_client.patch("/api/me", json={"theme": "dark", "color": "honey"}).json()
    assert (body["theme"], body["color"]) == ("dark", "honey")
    me = admin_client.get("/api/auth/me").json()
    assert (me["theme"], me["color"]) == ("dark", "honey")

    for value in ("green", None):
        assert admin_client.patch("/api/me", json={"color": value}).status_code == 422


def test_patch_crossfade(admin_client: TestClient) -> None:
    assert admin_client.get("/api/auth/me").json()["crossfade_s"] == 0

    assert admin_client.patch("/api/me", json={"crossfade_s": 12}).json()["crossfade_s"] == 12
    assert admin_client.get("/api/auth/me").json()["crossfade_s"] == 12

    for value in (-1, 13, None):
        assert admin_client.patch("/api/me", json={"crossfade_s": value}).status_code == 422
    assert admin_client.get("/api/auth/me").json()["crossfade_s"] == 12


def test_patch_invalid_values(admin_client: TestClient) -> None:
    response = admin_client.patch("/api/me", json={"theme": "blue"})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"

    response = admin_client.patch("/api/me", json={"locale": "fr"})
    assert response.status_code == 422

    response = admin_client.patch("/api/me", json={"theme": None})
    assert response.status_code == 422


def test_password_change_wrong_current(app: FastAPI, client_factory) -> None:
    client = client_factory("dave")
    response = client.post(
        "/api/me/password", json={"current_password": "wrong", "new_password": "newpassword1"}
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "wrong_password"


def test_password_change_rejects_short_new_password(app: FastAPI, client_factory) -> None:
    client = client_factory("dana")
    response = client.post(
        "/api/me/password", json={"current_password": "password123", "new_password": "short"}
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "password_too_short"


def test_password_change_ends_other_sessions(app: FastAPI, client_factory) -> None:
    first = client_factory("dave")
    second = _login(app, "dave")

    response = first.post(
        "/api/me/password", json={"current_password": "password123", "new_password": "newpassword1"}
    )
    assert response.status_code == 204

    # The changing client stays logged in; the other client's session is gone.
    assert first.get("/api/auth/me").status_code == 200
    assert second.get("/api/auth/me").status_code == 401
    assert second.get("/api/auth/me").json()["error"]["code"] == "not_authenticated"

    # The old password fails, the new one works.
    stale = TestClient(app, headers=ORIGIN)
    assert (
        stale.post("/api/auth/login", json={"username": "dave", "password": "password123"}).status_code == 401
    )
    fresh = _login(app, "dave", "newpassword1")
    assert fresh.get("/api/auth/me").status_code == 200


def test_session_list_marks_current(app: FastAPI, client_factory) -> None:
    first = client_factory("erin")
    _login(app, "erin")

    response = first.get("/api/me/sessions")
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 2
    current = [session for session in body if session["current"]]
    assert len(current) == 1
    for session in body:
        assert set(session) == {"id", "user_agent", "created_at", "last_seen_at", "current"}
    assert body[0]["last_seen_at"] >= body[1]["last_seen_at"]


def test_delete_other_session_logs_that_client_out(app: FastAPI, client_factory) -> None:
    first = client_factory("frank")
    second = _login(app, "frank")

    body = first.get("/api/me/sessions").json()
    other = next(session for session in body if not session["current"])
    response = first.delete(f"/api/me/sessions/{other['id']}")
    assert response.status_code == 204

    assert second.get("/api/auth/me").status_code == 401
    assert first.get("/api/auth/me").status_code == 200


def test_delete_current_session_is_allowed(app: FastAPI, client_factory) -> None:
    client = client_factory("gina")
    body = client.get("/api/me/sessions").json()
    own = next(session for session in body if session["current"])

    response = client.delete(f"/api/me/sessions/{own['id']}")
    assert response.status_code == 204
    assert client.get("/api/auth/me").status_code == 401


def test_delete_another_users_session_is_404(app: FastAPI, client_factory) -> None:
    first = client_factory("hank")
    other = client_factory("ivy")

    body = other.get("/api/me/sessions").json()
    foreign = body[0]
    response = first.delete(f"/api/me/sessions/{foreign['id']}")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "session_not_found"
    assert other.get("/api/auth/me").status_code == 200
