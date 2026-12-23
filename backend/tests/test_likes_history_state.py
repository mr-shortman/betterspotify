"""Likes and play history API tests."""

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from betterspotify.models import Like, PlayHistory, Track, User
from tests.helpers import create_track, db_session


def yid(n: int) -> str:
    return f"lh{n:09d}"


def make_track(client: TestClient, settings, n: int, duration_s: int | None = None) -> Track:
    with db_session(client) as db:
        track = create_track(db, settings, yid(n), title=f"Song {n}", artist="Artist")
        if duration_s is not None:
            track.duration_s = duration_s
            db.commit()
            db.refresh(track)
        return track


def like_count(db, user_id: int) -> int:
    return db.scalar(select(func.count()).select_from(Like).where(Like.user_id == user_id)) or 0


def user_id(client: TestClient, username: str) -> int:
    with db_session(client) as db:
        return db.scalar(select(User.id).where(User.username == username)) or 0


def test_put_like_twice_is_idempotent(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)

    first = alice.put(f"/api/likes/{track.id}")
    second = alice.put(f"/api/likes/{track.id}")

    assert first.status_code == 204
    assert second.status_code == 204
    with db_session(client) as db:
        assert like_count(db, user_id(client, "alice")) == 1
    detail = alice.get(f"/api/tracks/{track.id}")
    assert detail.status_code == 200
    assert detail.json()["liked"] is True


def test_delete_like_twice_is_idempotent(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)
    alice.put(f"/api/likes/{track.id}")

    first = alice.delete(f"/api/likes/{track.id}")
    second = alice.delete(f"/api/likes/{track.id}")

    assert first.status_code == 204
    assert second.status_code == 204
    with db_session(client) as db:
        assert like_count(db, user_id(client, "alice")) == 0
    detail = alice.get(f"/api/tracks/{track.id}")
    assert detail.json()["liked"] is False


def test_like_unknown_track_is_404(client_factory) -> None:
    alice = client_factory("alice")

    assert alice.put("/api/likes/424242").status_code == 404
    assert alice.delete("/api/likes/424242").status_code == 404
    body = alice.put("/api/likes/424242").json()
    assert body["error"]["code"] == "track_not_found"


def test_list_likes_newest_first_and_per_user(client_factory, client) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    first = make_track(client, client.app.state.settings, 1)
    second = make_track(client, client.app.state.settings, 2)
    bobs_track = make_track(client, client.app.state.settings, 3)

    alice.put(f"/api/likes/{first.id}")
    alice.put(f"/api/likes/{second.id}")
    bob.put(f"/api/likes/{bobs_track.id}")

    response = alice.get("/api/likes")
    assert response.status_code == 200
    body = response.json()
    assert [item["id"] for item in body] == [second.id, first.id]
    assert all(item["liked"] is True for item in body)

    bobs_response = bob.get("/api/likes")
    assert [item["id"] for item in bobs_response.json()] == [bobs_track.id]


def test_history_thresholds(client_factory, client) -> None:
    alice = client_factory("alice")
    long_track = make_track(client, client.app.state.settings, 1, duration_s=200)
    short_track = make_track(client, client.app.state.settings, 2, duration_s=40)

    too_short = alice.post("/api/history", json={"track_id": long_track.id, "played_ms": 29999})
    assert too_short.status_code == 400
    assert too_short.json()["error"]["code"] == "play_too_short"

    ok_long = alice.post("/api/history", json={"track_id": long_track.id, "played_ms": 30000})
    assert ok_long.status_code == 204

    half = alice.post("/api/history", json={"track_id": short_track.id, "played_ms": 20000})
    assert half.status_code == 204

    unknown = alice.post("/api/history", json={"track_id": 424242, "played_ms": 30000})
    assert unknown.status_code == 404
    assert unknown.json()["error"]["code"] == "track_not_found"


def test_history_oversized_values_are_422(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)

    big_track_id = alice.post("/api/history", json={"track_id": 2**63, "played_ms": 30000})
    assert big_track_id.status_code == 422
    assert big_track_id.json()["error"]["code"] == "validation_error"

    big_played_ms = alice.post("/api/history", json={"track_id": track.id, "played_ms": 2**63})
    assert big_played_ms.status_code == 422
    assert big_played_ms.json()["error"]["code"] == "validation_error"


def test_history_without_duration_needs_30s(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)

    too_short = alice.post("/api/history", json={"track_id": track.id, "played_ms": 29999})
    assert too_short.status_code == 400
    assert too_short.json()["error"]["code"] == "play_too_short"

    ok = alice.post("/api/history", json={"track_id": track.id, "played_ms": 30000})
    assert ok.status_code == 204


def test_history_limit_returns_newest(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)
    for played_ms in (30000, 31000, 32000):
        response = alice.post("/api/history", json={"track_id": track.id, "played_ms": played_ms})
        assert response.status_code == 204

    body = alice.get("/api/history", params={"limit": 2}).json()
    assert len(body) == 2
    assert all(item["track"]["id"] == track.id for item in body)
    assert all(item["played_at"].endswith("Z") for item in body)

    with db_session(client) as db:
        plays = sorted(
            db.scalars(select(PlayHistory).where(PlayHistory.user_id == user_id(client, "alice"))).all(),
            key=lambda play: (play.played_at, play.id),
            reverse=True,
        )
    expected = [play.played_at.replace(microsecond=0).isoformat() + "Z" for play in plays[:2]]
    assert [item["played_at"] for item in body] == expected


def test_history_is_per_user(client_factory, client) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    track = make_track(client, client.app.state.settings, 1)
    alice.post("/api/history", json={"track_id": track.id, "played_ms": 30000})

    response = bob.get("/api/history")
    assert response.status_code == 200
    assert response.json() == []


def played(client: TestClient, username: str) -> list[tuple[int, str]]:
    with db_session(client) as db:
        plays = db.scalars(
            select(PlayHistory)
            .where(PlayHistory.user_id == user_id(client, username))
            .order_by(PlayHistory.played_at, PlayHistory.id)
        ).all()
        return [(play.track_id, play.played_at.isoformat()) for play in plays]


def test_history_keeps_the_time_of_the_device_and_counts_a_play_once(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)
    play = {"track_id": track.id, "played_ms": 30000, "played_at": "2026-05-01T10:00:00.123+02:00"}

    assert alice.post("/api/history", json=play).status_code == 204
    assert alice.post("/api/history", json=play).status_code == 204

    assert played(client, "alice") == [(track.id, "2026-05-01T08:00:00.123000")]


def test_history_is_never_in_the_future(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)
    for played_at in ("2999-01-01T00:00:00Z", "9999-12-31T23:59:59-10:00"):
        play = {"track_id": track.id, "played_ms": 30000, "played_at": played_at}
        assert alice.post("/api/history", json=play).status_code == 204

    assert all(at < "2999" for _, at in played(client, "alice"))


def test_history_batch_leaves_out_what_does_not_count(client_factory, client) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    track = make_track(client, client.app.state.settings, 1)
    hidden = make_track(client, client.app.state.settings, 2)
    with db_session(client) as db:
        db.get_one(Track, hidden.id).private_to = user_id(client, "bob")
        db.commit()

    def play(track_id: int, minute: int, played_ms: int = 30000) -> dict[str, object]:
        return {"track_id": track_id, "played_ms": played_ms, "played_at": f"2026-05-01T10:{minute:02}:00Z"}

    plays = [
        play(track.id, 1),
        play(424242, 2),
        play(hidden.id, 3),
        play(track.id, 4, played_ms=1000),
        play(track.id, 5),
        play(track.id, 1),
    ]
    assert alice.post("/api/history/batch", json={"plays": plays}).status_code == 204
    assert alice.post("/api/history/batch", json={"plays": plays[:1]}).status_code == 204

    assert played(client, "alice") == [(track.id, "2026-05-01T10:01:00"), (track.id, "2026-05-01T10:05:00")]
    assert played(client, "bob") == []
    assert bob.post("/api/history/batch", json={"plays": [play(hidden.id, 3)]}).status_code == 204
    assert played(client, "bob") == [(hidden.id, "2026-05-01T10:03:00")]


def test_history_batch_is_limited(client_factory, client) -> None:
    alice = client_factory("alice")
    track = make_track(client, client.app.state.settings, 1)
    play = {"track_id": track.id, "played_ms": 30000, "played_at": "2026-05-01T10:00:00Z"}

    assert alice.post("/api/history/batch", json={"plays": [play] * 501}).status_code == 422
    assert alice.post("/api/history/batch", json={"plays": []}).status_code == 204
