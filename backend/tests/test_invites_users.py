"""Invite, registration and user management tests."""

from datetime import datetime, timedelta

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from betterspotify.config import Settings
from betterspotify.models import ImportJob, Invite, Like, Playlist, Track, User, UserSession, utcnow
from tests.helpers import create_track, db_session


def _create_invite(admin_client: TestClient) -> dict:
    response = admin_client.post("/api/invites")
    assert response.status_code == 201
    return response.json()


def _user_id(client: TestClient, username: str) -> int:
    with db_session(client) as db:
        user_id = db.scalar(select(User.id).where(User.username == username))
    assert user_id is not None
    return user_id


def test_admin_creates_invite_with_url_and_expiry(admin_client: TestClient) -> None:
    before = utcnow()
    body = _create_invite(admin_client)
    token = body["token"]
    assert body["url"].endswith("/register?token=" + token)
    expires_at = datetime.fromisoformat(body["expires_at"].replace("Z", ""))
    assert before + timedelta(days=7) - timedelta(seconds=5) <= expires_at <= utcnow() + timedelta(days=7)


def test_user_cannot_create_invite(admin_client: TestClient, client_factory) -> None:
    carol = client_factory("carol")
    response = carol.post("/api/invites")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "forbidden"


def test_invite_lookup_public_and_invalid_cases(
    admin_client: TestClient, client: TestClient, app: FastAPI
) -> None:
    invite = _create_invite(admin_client)
    token = invite["token"]
    # The lookup is public: a fresh, unauthenticated client must get it without a login.
    anon = TestClient(app, headers={"Origin": "http://testserver"})
    response = anon.get(f"/api/auth/invite/{token}")
    assert response.status_code == 200
    assert set(response.json()) == {"expires_at"}

    response = client.get("/api/auth/invite/unknown-token")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"

    with db_session(admin_client) as db:
        row = db.scalar(select(Invite).where(Invite.token == token))
        assert row is not None
        row.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()
    response = client.get(f"/api/auth/invite/{token}")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"

    used_invite = _create_invite(admin_client)
    response = client.post(
        "/api/auth/register?token=" + used_invite["token"],
        json={"username": "newbie", "password": "password123"},
    )
    assert response.status_code == 201
    response = client.get("/api/auth/invite/" + used_invite["token"])
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"


def test_register_creates_user_and_consumes_invite(admin_client: TestClient, client: TestClient) -> None:
    # A successful register replaces the shared cookie jar, so all admin calls come first.
    invite = _create_invite(admin_client)
    second_invite = _create_invite(admin_client)
    token = invite["token"]

    # A taken username is refused and the invite stays unused.
    response = client.post(
        "/api/auth/register?token=" + second_invite["token"],
        json={"username": "admin", "password": "password123"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "username_taken"
    with db_session(client) as db:
        row = db.scalar(select(Invite).where(Invite.token == second_invite["token"]))
        assert row is not None
        assert row.used_by is None
        assert row.used_at is None

    response = client.post(
        "/api/auth/register?token=" + token,
        json={"username": "newbie", "password": "password123"},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["username"] == "newbie"
    assert body["role"] == "user"
    assert "bs_session=" in response.headers["set-cookie"]
    assert client.get("/api/auth/me").status_code == 200

    # The invite is single-use.
    response = client.post(
        "/api/auth/register?token=" + token,
        json={"username": "someone", "password": "password123"},
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"


def test_register_validates_username_and_password(admin_client: TestClient, client: TestClient) -> None:
    invite = _create_invite(admin_client)
    response = client.post(
        "/api/auth/register?token=" + invite["token"],
        json={"username": "ab", "password": "password123"},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_username"

    second_invite = _create_invite(admin_client)
    response = client.post(
        "/api/auth/register?token=" + second_invite["token"],
        json={"username": "validname", "password": "short"},
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "password_too_short"


def test_register_is_rate_limited(client: TestClient) -> None:
    statuses = []
    for _ in range(6):
        response = client.post(
            "/api/auth/register?token=unknown-token",
            json={"username": "someone", "password": "password123"},
        )
        statuses.append(response.status_code)
    assert statuses == [404, 404, 404, 404, 404, 429]
    assert response.json()["error"]["code"] == "rate_limited"


def test_list_shows_only_open_invites_and_delete_removes(admin_client: TestClient, client_factory) -> None:
    open_invite = _create_invite(admin_client)
    used_invite = _create_invite(admin_client)
    expired_invite = _create_invite(admin_client)
    admin_id = _user_id(admin_client, "admin")
    with db_session(admin_client) as db:
        used = db.scalar(select(Invite).where(Invite.token == used_invite["token"]))
        expired = db.scalar(select(Invite).where(Invite.token == expired_invite["token"]))
        assert used is not None
        assert expired is not None
        used.used_by = admin_id
        used.used_at = utcnow()
        expired.expires_at = utcnow() - timedelta(minutes=1)
        db.commit()

    response = admin_client.get("/api/invites")
    assert response.status_code == 200
    items = response.json()
    assert [item["token"] for item in items] == [open_invite["token"]]
    assert items[0]["created_by"]["username"] == "admin"
    assert items[0]["url"].endswith("/register?token=" + open_invite["token"])

    response = admin_client.delete("/api/invites/" + open_invite["token"])
    assert response.status_code == 204
    assert admin_client.get("/api/invites").json() == []
    response = admin_client.delete("/api/invites/" + open_invite["token"])
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"
    response = admin_client.delete("/api/invites/never-existed")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "invite_invalid"

    carol = client_factory("carol")
    assert carol.get("/api/invites").status_code == 403
    assert carol.delete("/api/invites/" + used_invite["token"]).status_code == 403


def test_promote_user_and_demote_last_admin(admin_client: TestClient, client_factory) -> None:
    client_factory("bob")
    bob_id = _user_id(admin_client, "bob")
    admin_id = _user_id(admin_client, "admin")

    response = admin_client.patch(f"/api/users/{bob_id}", json={"role": "admin"})
    assert response.status_code == 200
    assert response.json()["role"] == "admin"

    # Demote bob again so the setup admin is the only admin left.
    response = admin_client.patch(f"/api/users/{bob_id}", json={"role": "user"})
    assert response.status_code == 200
    assert response.json()["role"] == "user"

    response = admin_client.patch(f"/api/users/{admin_id}", json={"role": "user"})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "last_admin"

    response = admin_client.patch(f"/api/users/{bob_id}", json={"role": "owner"})
    assert response.status_code == 422


def test_a_promotion_requires_login_and_a_demotion_retires_invites(
    admin_client: TestClient, client_factory
) -> None:
    alice = client_factory("alice")
    path = f"/api/users/{_user_id(admin_client, 'alice')}"
    assert admin_client.patch(path, json={"role": "admin"}).status_code == 200
    assert alice.get("/api/auth/me").status_code == 401
    assert (
        alice.post("/api/auth/login", json={"username": "alice", "password": "password123"}).status_code
        == 200
    )
    invite = _create_invite(alice)
    assert admin_client.patch(path, json={"role": "user"}).status_code == 200
    assert alice.post("/api/invites").status_code == 403
    assert admin_client.get("/api/auth/invite/" + invite["token"]).status_code == 404


def test_list_users_with_track_count(admin_client: TestClient, client_factory, settings: Settings) -> None:
    client_factory("alice")
    client_factory("Bob")
    bob_id = _user_id(admin_client, "Bob")
    with db_session(admin_client) as db:
        create_track(db, settings, "counted-1", added_by=bob_id)

    response = admin_client.get("/api/users")
    assert response.status_code == 200
    items = response.json()
    # Ordered by username, case-insensitive.
    assert [item["username"] for item in items] == ["admin", "alice", "Bob"]
    by_name = {item["username"]: item for item in items}
    assert by_name["Bob"]["track_count"] == 1
    assert by_name["admin"]["track_count"] == 0
    assert by_name["admin"]["role"] == "admin"
    assert by_name["alice"]["role"] == "user"

    carol = client_factory("carol")
    assert carol.get("/api/users").status_code == 403


def test_delete_user_removes_their_data_and_keeps_tracks(
    admin_client: TestClient, client_factory, settings: Settings
) -> None:
    bob = client_factory("bob")
    bob_id = _user_id(admin_client, "bob")
    with db_session(bob) as db:
        track = create_track(db, settings, "deleted-user-1", added_by=bob_id)
        track_id = track.id
        db.add(
            ImportJob(
                user_id=bob_id,
                url="https://www.youtube.com/watch?v=deleted-user-1",
                type="video",
                title="deleted-user-1",
                status="queued",
                created_at=utcnow(),
            )
        )
        db.commit()
    playlist_response = bob.post("/api/playlists", json={"name": "Bob's list"})
    assert playlist_response.status_code == 201
    like_response = bob.put(f"/api/likes/{track_id}")
    assert like_response.status_code == 204

    response = admin_client.delete(f"/api/users/{bob_id}")
    assert response.status_code == 204

    with db_session(admin_client) as db:
        assert db.scalar(select(Playlist.id).where(Playlist.owner_id == bob_id)) is None
        assert db.scalar(select(Like.user_id).where(Like.user_id == bob_id)) is None
        assert db.scalar(select(ImportJob.id).where(ImportJob.user_id == bob_id)) is None
        assert db.scalar(select(UserSession.id).where(UserSession.user_id == bob_id)) is None
        kept = db.get(Track, track_id)
        assert kept is not None
        assert kept.added_by is None
    # Bob's session is gone, so his client is unauthenticated again.
    assert bob.get("/api/auth/me").status_code == 401


def test_cannot_delete_self_and_unknown_user(admin_client: TestClient) -> None:
    admin_id = _user_id(admin_client, "admin")
    response = admin_client.delete(f"/api/users/{admin_id}")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "cannot_delete_self"

    response = admin_client.delete("/api/users/999999")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "user_not_found"

    response = admin_client.patch("/api/users/999999", json={"role": "user"})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "user_not_found"


def test_delete_admin_who_is_not_the_last_admin(admin_client: TestClient, client_factory) -> None:
    client_factory("bob")
    bob_id = _user_id(admin_client, "bob")
    assert admin_client.patch(f"/api/users/{bob_id}", json={"role": "admin"}).status_code == 200
    # Two admins exist, so deleting bob is fine; the last_admin guard only applies below two admins.
    response = admin_client.delete(f"/api/users/{bob_id}")
    assert response.status_code == 204


def test_user_management_requires_admin(client_factory) -> None:
    carol = client_factory("carol")
    assert carol.patch("/api/users/1", json={"role": "user"}).status_code == 403
    assert carol.delete("/api/users/1").status_code == 403
