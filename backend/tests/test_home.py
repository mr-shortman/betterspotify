"""Home API tests."""

from collections.abc import Iterator, Sequence
from datetime import datetime, timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from homejam.home import HomeOut, home_rows
from homejam.models import Like, PlayHistory, Playlist, Track, utcnow
from homejam.radio import RadioRefOut
from homejam.schemas import TrackOut, track_outs
from tests.helpers import create_track, create_user, db_session
from tests.player_helpers import Browser, Player

EMPTY_ROWS: dict[str, Any] = {
    "recently_played": [],
    "recent": [],
    "recent_artists": [],
    "recently_added": [],
    "playlists": [],
    "rediscover": [],
    "similar": [],
    "albums": [],
    "unheard": [],
    "radio_songs": [],
}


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


NOW = datetime(2026, 12, 25, 18, 0)


def play_from(db: Session, user_id: int, track: Track, minutes_ago: int, *context: Any) -> None:
    type_, id_ = (*context, None, None)[:2]
    played_at = NOW - timedelta(minutes=minutes_ago)
    db.add(
        PlayHistory(
            user_id=user_id,
            track_id=track.id,
            played_at=played_at,
            played_ms=30000,
            context_type=type_,
            context_id=id_,
        )
    )
    db.commit()


def songs(db: Session, client: TestClient, prefix: str, count: int, **values: Any) -> list[Track]:
    return [
        create_track(db, settings(client), f"{prefix}{n}", title=f"{prefix} {n}", with_file=False, **values)
        for n in range(count)
    ]


def make_playlist(db: Session, owner_id: int, name: str, visibility: str = "private") -> Playlist:
    created = NOW - timedelta(days=100)
    playlist = Playlist(
        owner_id=owner_id, name=name, visibility=visibility, created_at=created, updated_at=created
    )
    db.add(playlist)
    db.commit()
    return playlist


def recent(home: HomeOut) -> list[tuple[str, str | None]]:
    """Type and name of what was heard last."""
    names: list[tuple[str, str | None]] = []
    for item in home.recent:
        thing = item.album or (item.radio.seed if item.radio else item.track)
        name = item.playlist.name if item.playlist else thing.title if thing else None
        names.append((item.type, name))
    return names


def test_recent_groups_plays_by_where_they_came_from(db, client) -> None:
    alice = create_user(db, "alice")
    one, two, three = songs(db, client, "rec", 3, album="Record")
    single = create_track(db, settings(client), "single", title="Single", artist="Solo", with_file=False)
    playlist = make_playlist(db, alice.id, "Road trip")
    radio = RadioRefOut(seed_track_id=single.id, seed=track_outs(db, [single], alice)[0])
    play_from(db, alice.id, single, 60, "liked")
    play_from(db, alice.id, one, 50, "playlist", playlist.id)
    play_from(db, alice.id, one, 40, "album", 999)
    play_from(db, alice.id, two, 39, "album", 999)
    play_from(db, alice.id, two, 30, "radio", single.id)
    play_from(db, alice.id, three, 20, "playlist", playlist.id)
    play_from(db, alice.id, two, 15, "artist", one.artist_id)
    play_from(db, alice.id, single, 10, "search")

    home = home_rows(db, alice, NOW, radios=[radio])
    assert recent(home) == [
        ("track", "Single"),
        ("playlist", "Road trip"),
        ("radio", "Single"),
        ("album", "Record"),
        ("liked", None),
    ]
    assert [artist.name for artist in home.recent_artists] == ["Solo", "Artist"]
    # Without the radio among the playlists, and for somebody else.
    assert ("radio", "Single") not in recent(home_rows(db, alice, NOW))
    assert home_rows(db, create_user(db, "bob"), NOW).recent == []


def test_recent_shows_an_album_for_its_songs_but_few_of_a_long_list(db, client) -> None:
    alice = create_user(db, "alice")
    record = songs(db, client, "rec", 2, album="Record")
    loose = songs(db, client, "loose", 6)
    for minutes, track in enumerate([*loose, *record]):
        play_from(db, alice.id, track, minutes, "tracks")
    # Another evening counts again.
    play_from(db, alice.id, record[0], 300)

    assert recent(home_rows(db, alice, NOW)) == [
        ("track", "loose 0"),
        ("track", "loose 1"),
        ("track", "loose 2"),
        ("album", "Record"),
    ]


def test_recent_leaves_out_what_is_gone(db, client) -> None:
    alice = create_user(db, "alice")
    bob = create_user(db, "bob")
    track, borrowed = songs(db, client, "gone", 2)
    borrowed.private_to = alice.id
    borrowed.temporary_until = NOW + timedelta(days=1)
    private = make_playlist(db, bob.id, "Bob's own")
    shared = make_playlist(db, bob.id, "Shared", "shared")
    new = make_playlist(db, alice.id, "New with an old id")
    new.created_at = NOW
    for minutes, id_ in enumerate((private.id, shared.id, new.id, 4711), start=1):
        play_from(db, alice.id, track, minutes, "playlist", id_)
    play_from(db, alice.id, borrowed, 5)

    home = home_rows(db, alice, NOW)
    assert recent(home) == [("playlist", "Shared")]
    assert len(home.recent_artists) == 1


def test_a_play_remembers_its_context(client_factory, client) -> None:
    player = Player(client)
    alice = client_factory("alice")
    with db_session(client) as db:
        first, queued, third = [track.id for track in songs(db, client, "ctx", 3)]
    browser = Browser(player, alice, "alice", "a")
    browser.patch(
        queue=[first, queued, third],
        queued=[1],
        index=0,
        context={"type": "playlist", "id": 7},
        is_playing=True,
    )

    def post(track_id: int, **more: Any) -> None:
        body = {"track_id": track_id, "played_ms": 30000, **more}
        assert alice.post("/api/history", json=body).status_code == 204

    post(first)  # An older app says nothing, but the server knows what plays.
    post(third)  # That plays somewhere else.
    post(first, context=None)
    post(first, context={"type": "liked", "id": None})
    post(first, context={"type": "from the future", "id": 1})
    alice.post("/api/history/batch", json={"plays": [{"track_id": first, "played_ms": 30000}]})
    browser.patch(index=1)
    post(queued)
    with db_session(client) as db:
        plays = db.query(PlayHistory).order_by(PlayHistory.id).all()
        assert [(play.context_type, play.context_id) for play in plays] == [
            ("playlist", 7),
            (None, None),
            (None, None),
            ("liked", None),
            ("from the future", 1),
            (None, None),
            (None, None),
        ]


class FakeSound:
    def __init__(self, similar: dict[int, list[int]]) -> None:
        self.answers = similar

    def similar(self, db: Session, user_id: int, track: Track, limit: int) -> list[int] | None:
        return self.answers.get(track.id)


def test_suggestions_come_from_the_taste_of_the_user(db, client) -> None:
    alice = create_user(db, "alice")
    bob = create_user(db, "bob")
    known = songs(db, client, "known", 3, artist="Known", album="Known album")
    heard = create_track(db, settings(client), "heard", title="Heard", artist="Known", with_file=False)
    for n in range(8):
        songs(db, client, f"other{n}x", 3, artist=f"Other {n}", album=f"Album {n}")
    others = [track for track in db.query(Track).all() if track.artist_id != heard.artist_id]
    for hours in (30, 40, 50):
        play_from(db, alice.id, heard, hours * 60, "search")
    play_from(db, bob.id, others[0], 30 * 60, "search")
    sound = FakeSound({heard.id: [track.id for track in others]})

    home = home_rows(db, alice, NOW, sound=sound)
    row = home.similar[0]
    assert row.seed.id == heard.id
    # At most two songs of an artist.
    assert track_ids(row.tracks) == [track.id for track in others if track.youtube_id[-1] != "2"]
    assert track_ids(home.radio_songs) == [heard.id]
    assert {album.title for album in home.albums} == {"Known album", *(f"Album {n}" for n in range(8))}
    # Everything is in "recently added" already.
    assert set(track_ids(home.unheard)).isdisjoint(track_ids(home.recently_added))

    # A play of today changes nothing before tomorrow.
    play_from(db, alice.id, known[0], 5, "album")
    again = home_rows(db, alice, NOW, sound=sound)
    assert (again.similar, again.albums, again.radio_songs) == (home.similar, home.albums, home.radio_songs)
    tomorrow = home_rows(db, alice, NOW + timedelta(days=1), sound=sound)
    assert "Known album" not in {album.title for album in tomorrow.albums}
    assert home_rows(db, bob, NOW, sound=sound).similar == []


def test_unheard_songs(db, client) -> None:
    alice = create_user(db, "alice")
    bob = create_user(db, "bob")
    old = [songs(db, client, f"old{n}x", 1, artist=f"Old {n}")[0] for n in range(6)]
    for track in old:
        track.added_at = NOW - timedelta(days=500)
    songs(db, client, "new", 20, artist="New")
    hidden = create_track(
        db, settings(client), "hidden", with_file=False, private_to=bob.id, added_at=NOW - timedelta(days=500)
    )
    play_from(db, alice.id, old[0], 60 * 24)

    unheard = track_ids(home_rows(db, alice, NOW).unheard)
    assert sorted(unheard) == sorted(track.id for track in old[1:])
    assert hidden.id not in unheard


def test_radio_songs_can_begin_a_radio(db, client) -> None:
    alice = create_user(db, "alice")
    fine, second, has_radio, file = [
        songs(db, client, f"seed{n}x", 1, artist=f"Seed {n}")[0] for n in range(4)
    ]
    file.uploaded = True
    file.private_to = alice.id
    for track in (fine, second, has_radio, file):
        play_from(db, alice.id, track, 60 * 24)
    radio = RadioRefOut(seed_track_id=has_radio.id, seed=track_outs(db, [has_radio], alice)[0])

    home = home_rows(db, alice, NOW, radios=[radio])
    assert sorted(track_ids(home.radio_songs)) == [fine.id, second.id]
