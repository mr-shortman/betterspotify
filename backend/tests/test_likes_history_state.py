"""Likes, play history and player state API tests (task 030, SPEC §4, §5, appendix B)."""

from collections.abc import Sequence
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from betterspotify.models import Like, PlayHistory, Track, User
from betterspotify.models import PlayerState as PlayerStateRow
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


def _state(queue: Sequence[int] = (1, 2)) -> dict[str, Any]:
    return {
        "queue": list(queue),
        "original_queue": None,
        "index": 0,
        "position_ms": 0,
        "context": {"type": "tracks", "id": None},
        "shuffle": False,
        "repeat": "off",
        "volume": 1.0,
    }


def test_player_state_newest_wins(client_factory) -> None:
    alice = client_factory("alice")

    empty = alice.get("/api/player-state")
    assert empty.status_code == 200
    assert empty.json() == {"state": None, "updated_at": None}

    t1 = "2026-12-20T10:00:00"
    state1 = _state([1, 2, 3])
    put1 = alice.put("/api/player-state", json={"state": state1, "updated_at": t1})
    assert put1.status_code == 200
    assert put1.json()["state"] == state1
    assert put1.json()["updated_at"] == "2026-12-20T10:00:00Z"

    t0 = "2026-12-20T09:00:00"
    state0 = _state([9])
    put0 = alice.put("/api/player-state", json={"state": state0, "updated_at": t0})
    assert put0.status_code == 200
    assert put0.json()["state"] == state1
    assert put0.json()["updated_at"] == "2026-12-20T10:00:00Z"

    t2 = "2026-12-20T11:00:00"
    state2 = _state([4, 5])
    put2 = alice.put("/api/player-state", json={"state": state2, "updated_at": t2})
    assert put2.json()["state"] == state2
    assert put2.json()["updated_at"] == "2026-12-20T11:00:00Z"

    stored = alice.get("/api/player-state")
    assert stored.json()["state"] == state2


def test_player_state_updated_at_timezone_is_normalized(client_factory) -> None:
    alice = client_factory("alice")

    put = alice.put(
        "/api/player-state",
        json={"state": _state([1]), "updated_at": "2026-12-20T10:00:00+01:00"},
    )
    assert put.status_code == 200
    assert put.json()["updated_at"] == "2026-12-20T09:00:00Z"

    stored = alice.get("/api/player-state")
    assert stored.json()["updated_at"] == "2026-12-20T09:00:00Z"


def test_player_state_invalid_values_are_422(client_factory) -> None:
    alice = client_factory("alice")
    base = {"state": _state([1]), "updated_at": "2026-12-20T10:00:00"}

    bad_repeat = {**base, "state": {**_state([1]), "repeat": "sometimes"}}
    assert alice.put("/api/player-state", json=bad_repeat).status_code == 422

    bad_volume = {**base, "state": {**_state([1]), "volume": 2}}
    assert alice.put("/api/player-state", json=bad_volume).status_code == 422

    big_queue = {**base, "state": {**_state(), "queue": list(range(1001))}}
    assert alice.put("/api/player-state", json=big_queue).status_code == 422


def test_player_state_body_too_large_is_413(client_factory) -> None:
    alice = client_factory("alice")
    body = {
        "state": _state([1]),
        "updated_at": "2026-12-20T10:00:00",
        "padding": "x" * (256 * 1024),
    }

    response = alice.put("/api/player-state", json=body)
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_player_state_oversized_invalid_body_is_413_not_422(client_factory) -> None:
    alice = client_factory("alice")
    body = {
        "state": {**_state([1]), "repeat": "sometimes"},
        "updated_at": "2026-12-20T10:00:00",
        "padding": "x" * (256 * 1024),
    }

    response = alice.put("/api/player-state", json=body)
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "too_large"


def test_player_state_is_per_user(client_factory) -> None:
    alice = client_factory("alice")
    bob = client_factory("bob")
    alice.put("/api/player-state", json={"state": _state([1]), "updated_at": "2026-12-20T10:00:00"})

    stored = bob.get("/api/player-state")
    assert stored.json() == {"state": None, "updated_at": None}


def test_player_state_row_is_stored(client_factory, client) -> None:
    alice = client_factory("alice")
    alice.put("/api/player-state", json={"state": _state([1, 2]), "updated_at": "2026-12-20T10:00:00"})

    with db_session(client) as db:
        row = db.get(PlayerStateRow, user_id(client, "alice"))
    assert row is not None
    assert row.state["queue"] == [1, 2]
    assert row.state["volume"] == 1.0
