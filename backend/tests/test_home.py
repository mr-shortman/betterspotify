"""Home API tests (task 043, SPEC §6.2, appendix B "Home")."""

from collections.abc import Iterator, Sequence
from datetime import datetime, timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from betterspotify.home import home_rows
from betterspotify.models import Like, PlayHistory, utcnow
from betterspotify.schemas import TrackOut
from tests.helpers import create_track, create_user, db_session

EMPTY_ROWS: dict[str, Any] = {"recently_played": [], "recently_added": [], "playlists": [], "rediscover": []}


@pytest.fixture
def db(client: TestClient) -> Iterator[Session]:
    app = cast(FastAPI, client.app)
    with app.state.sessionmaker() as session:
        yield session


def settings(client: TestClient):
    return cast(FastAPI, client.app).state.settings


def play(db: Session, user_id: int, track_id: int, days_ago: int, now: datetime) -> None:
    played_at = now - timedelta(days=days_ago)
    db.add(PlayHistory(user_id=user_id, track_id=track_id, played_at=played_at, played_ms=30000))
    db.commit()


def like(db: Session, user_id: int, track_id: int, days_ago: int, now: datetime) -> None:
    db.add(Like(user_id=user_id, track_id=track_id, created_at=now - timedelta(days=days_ago)))
    db.commit()


def track_ids(rows: Sequence[TrackOut]) -> list[int]:
    return [track.id for track in rows]


def test_home_requires_auth(client: TestClient) -> None:
    response = client.get("/api/home")
    assert response.status_code == 401


def test_home_empty_for_new_user(client_factory, client) -> None:
    alice = client_factory("alice")
    response = alice.get("/api/home")
    assert response.status_code == 200
    assert response.json() == EMPTY_ROWS


def test_home_returns_tracks_and_playlists(client_factory, client) -> None:
    alice = client_factory("alice")
    with db_session(client) as db:
        track = create_track(db, settings(client), "home1", title="Home song")
        track_id = track.id
    playlist = alice.post("/api/playlists", json={"name": "My list"}).json()

    body = alice.get("/api/home").json()
    assert [item["id"] for item in body["recently_added"]] == [track_id]
    assert [item["id"] for item in body["playlists"]] == [playlist["id"]]


def test_rediscover_rules(db, client) -> None:
    """Played >= 3 times or liked, last play (or like when never played) more than 30 days ago."""
    alice = create_user(db, "alice")
    now = utcnow()
    old_played = create_track(db, settings(client), "rd1", title="Old played")
    for days in (45, 42, 40):
        play(db, alice.id, old_played.id, days, now)
    recent_played = create_track(db, settings(client), "rd2", title="Recent played")
    for days in (20, 15, 10):
        play(db, alice.id, recent_played.id, days, now)
    few_plays = create_track(db, settings(client), "rd3", title="Few plays")
    for days in (45, 40):
        play(db, alice.id, few_plays.id, days, now)
    old_liked = create_track(db, settings(client), "rd4", title="Old liked")
    like(db, alice.id, old_liked.id, 40, now)
    new_liked = create_track(db, settings(client), "rd5", title="New liked")
    like(db, alice.id, new_liked.id, 5, now)

    ids = track_ids(home_rows(db, alice, now).rediscover)
    assert old_played.id in ids
    assert recent_played.id not in ids
    assert few_plays.id not in ids
    assert old_liked.id in ids
    assert new_liked.id not in ids


def test_rediscover_ignores_other_users(db, client) -> None:
    alice = create_user(db, "alice")
    bob = create_user(db, "bob")
    now = utcnow()
    track = create_track(db, settings(client), "rd6", title="Bob's track")
    for days in (45, 42, 40):
        play(db, bob.id, track.id, days, now)
    like(db, bob.id, track.id, 40, now)

    rows = home_rows(db, alice, now)
    assert track.id not in track_ids(rows.rediscover)
    assert rows.recently_played == []


def test_rediscover_order_stable_within_a_day(db, client) -> None:
    alice = create_user(db, "alice")
    now = utcnow()
    for n in range(30):
        track = create_track(db, settings(client), f"ord{n:09d}", title=f"Song {n}", with_file=False)
        like(db, alice.id, track.id, 40, now)

    first = track_ids(home_rows(db, alice, now).rediscover)
    second = track_ids(home_rows(db, alice, now).rediscover)
    assert first == second
    other_day = track_ids(home_rows(db, alice, now + timedelta(days=1)).rediscover)
    assert other_day != first


def test_recently_played_dedupes_at_latest_play(db, client) -> None:
    alice = create_user(db, "alice")
    now = utcnow()
    first = create_track(db, settings(client), "rp1", title="Played twice")
    second = create_track(db, settings(client), "rp2", title="Played once")
    play(db, alice.id, first.id, 3, now)
    play(db, alice.id, second.id, 2, now)
    play(db, alice.id, first.id, 1, now)

    ids = track_ids(home_rows(db, alice, now).recently_played)
    assert ids == [first.id, second.id]


def test_recently_played_includes_any_status(db, client) -> None:
    alice = create_user(db, "alice")
    now = utcnow()
    failed = create_track(db, settings(client), "rp3", title="Failed", status="failed", with_file=False)
    play(db, alice.id, failed.id, 1, now)

    assert track_ids(home_rows(db, alice, now).recently_played) == [failed.id]


def test_recently_added_excludes_pending(db, client) -> None:
    alice = create_user(db, "alice")
    now = utcnow()
    pending = create_track(db, settings(client), "pa1", title="Pending", status="pending", with_file=False)
    ready = create_track(db, settings(client), "ra1", title="Ready", with_file=False)

    ids = track_ids(home_rows(db, alice, now).recently_added)
    assert pending.id not in ids
    assert ready.id in ids
