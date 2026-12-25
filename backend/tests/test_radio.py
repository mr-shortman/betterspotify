"""The radio: `bob` listens, the admin must not notice anything."""

import asyncio
from collections.abc import Callable
from datetime import timedelta
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from homejam import radio as radio_module
from homejam.config import Settings
from homejam.downloader import DownloadError
from homejam.models import (
    ImportJob,
    ImportJobItem,
    PlayerState,
    Radio,
    RadioFeedback,
    Track,
    User,
    utcnow,
)
from homejam.queue_rules import KEEP_PLAYED
from homejam.radio import KEEP_FOR, PAUSE_S, RECENT, RadioHub, RunningRadio
from homejam.radio_rules import AHEAD
from homejam.ytmusic import YtmRadioPage, YtmRadioSong, YtmTrack, YtMusicError
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_track, db_session
from tests.player_helpers import Browser, Player, drain
from tests.test_ytmusic_api import vid

SEED_ID = "seedseed001"


def suggestion(number: int, *, artist: str | None = None, is_video: bool = False) -> YtmRadioSong:
    name = artist or f"Band {number}"
    track = YtmTrack(vid(number), f"Tune {number}", (name,), f"Record {number}", 200, None)
    return YtmRadioSong(track, is_video)


class FakeRadio:
    """The part of `YtMusicClient` that the radio uses."""

    def __init__(self) -> None:
        self.pages: list[list[YtmRadioSong]] = [[suggestion(number) for number in range(1, 41)]]
        self.error: YtMusicError | None = None
        self.seeds: list[str] = []

    def radio(self, video_id: str) -> YtmRadioPage:
        self.seeds.append(video_id)
        return self.radio_page(("0", None))

    def radio_page(self, position: tuple[str, str | None]) -> YtmRadioPage:
        if self.error is not None:
            raise self.error
        number = int(position[0])
        more = (str(number + 1), None) if number + 1 < len(self.pages) else None
        return YtmRadioPage(tuple(self.pages[number]), more)


class Listener:
    """Bob with one open page and a song to begin with."""

    def __init__(self, client: TestClient, http: TestClient, settings: Settings) -> None:
        self.client = client
        self.http = http
        self.settings = settings
        self.app = cast(FastAPI, client.app)
        self.player = Player(client)
        self.page = Browser(self.player, http, "bob", "b")
        self.id = self.page.user_id
        self.hub: RadioHub = self.app.state.radio
        self.hub.clock = self.player.clock
        self.music = FakeRadio()
        self.app.state.ytmusic = self.music
        self.downloader = FakeDownloader()
        self.app.state.downloader = self.downloader
        self.seed = self.song(SEED_ID, "Seed", "Seed Artist")

    def song(self, youtube_id: str, title: str, artist: str, **values: Any) -> int:
        """A shared song of the library."""
        with db_session(self.client) as db:
            track = create_track(db, self.settings, youtube_id, title=title, artist=artist, with_file=False)
            track.duration_s = 200
            for name, value in values.items():
                setattr(track, name, value)
            db.commit()
            return track.id

    def start(self, track_id: int | None = None) -> Any:
        """What the app does: play the song at once and ask for the radio."""
        track_id = self.seed if track_id is None else track_id
        self.page.play([track_id])
        assert self.page.patch(context={"type": "radio", "id": track_id}).status_code == 200
        return self.http.post("/api/radio", json={"track_id": track_id})

    @property
    def view(self) -> dict[str, Any]:
        response = self.http.get("/api/radio")
        assert response.status_code == 200
        return cast(dict[str, Any], response.json())

    @property
    def radio(self) -> RunningRadio:
        return self.hub.radios[self.id][self.seed]

    def states(self, state: str) -> list[str]:
        return [entry["title"] for entry in self.view["entries"] if entry["state"] == state]

    def queue(self) -> list[str]:
        ids = self.http.get("/api/player/queue").json()["queue"]
        items = self.http.get(f"/api/tracks?ids={','.join(map(str, ids))}").json()["items"]
        return [track["title"] for track in items]

    def temporary(self) -> list[Track]:
        with db_session(self.client) as db:
            return list(
                db.scalars(select(Track).where(Track.temporary_until.is_not(None)).order_by(Track.id))
            )

    def loaded(self, status: str = "ready", error_code: str | None = None) -> None:
        """The worker is done with everything that was loading."""
        with db_session(self.client) as db:
            for track in db.scalars(select(Track).where(Track.status == "pending")):
                track.status, track.error_code, track.duration_s = status, error_code, 200
            db.commit()
        self.hub.tick()

    def next(self, position_ms: int = 5000, *, automatic: bool = False) -> None:
        index = self.page.session()["index"] + 1
        self.page.report(position_ms)
        assert self.page.patch(index=index, position_ms=0, automatic=automatic).status_code == 200

    def hear(self) -> None:
        track_id = self.page.session()["track_id"]
        assert (
            self.http.post("/api/history", json={"track_id": track_id, "played_ms": 60000}).status_code == 204
        )

    def feedback(self) -> dict[str, tuple[str, int]]:
        with db_session(self.client) as db:
            rows = db.scalars(select(RadioFeedback).where(RadioFeedback.user_id == self.id))
            return {row.youtube_id: (row.result, row.played_ms) for row in rows}


@pytest.fixture
def bob(
    admin_client: TestClient, client_factory: Callable[[str], TestClient], settings: Settings
) -> Listener:
    http = client_factory("bob")
    return Listener(admin_client, http, settings)


def code(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


# --- playing --------------------------------------------------------------------------------------------


def test_the_songs_follow_as_soon_as_they_are_loaded(bob: Listener) -> None:
    answer = bob.start()
    assert answer.status_code == 200
    assert (answer.json()["starting"], answer.json()["seed_track_id"]) == (True, bob.seed)
    assert bob.page.session()["is_playing"] is True

    bob.hub.tick()
    assert bob.music.seeds == [SEED_ID]
    assert bob.states("loading") == ["Tune 1", "Tune 2", "Tune 3"]
    assert len(bob.view["entries"]) == 25
    assert bob.queue() == ["Seed"]

    drain(bob.page.events)
    bob.loaded()
    assert bob.queue() == ["Seed", "Tune 1", "Tune 2", "Tune 3"]
    # What comes from the server is not queued by the user.
    assert bob.http.get("/api/player/queue").json()["queued"] == []
    assert {event.type for event in drain(bob.page.events)} == {"changed", "player"}
    session = bob.page.session()
    assert (session["index"], session["is_playing"], session["track_id"]) == (0, True, bob.seed)
    # Enough for now.
    bob.hub.tick()
    assert bob.states("loading") == []

    bob.next()
    bob.hub.tick()
    assert bob.states("loading") == ["Tune 4"]


def test_the_worker_loads_the_songs(bob: Listener) -> None:
    for number in range(1, 4):
        bob.downloader.videos[vid(number)] = fake_video(vid(number), title=f"Raw {number}")
    bob.start()
    bob.hub.tick()
    events = bob.player.bus.subscribe(bob.id, False)
    asyncio.run(bob.app.state.worker.run_until_idle())
    # Nobody has to know about every step of it.
    assert drain(events) == []
    bob.hub.tick()
    assert bob.queue() == ["Seed", "Tune 1", "Tune 2", "Tune 3"]
    [first, *_] = bob.temporary()
    assert (first.private_to, first.added_by, first.status) == (bob.id, bob.id, "ready")
    assert bob.http.get(f"/api/tracks/{first.id}/stream").status_code == 200
    with db_session(bob.client) as db:
        assert db.scalar(select(func.count(ImportJob.id))) == 0


def test_songs_of_the_library_fill_the_time(bob: Listener) -> None:
    """The own file has another id than the suggestion, but is the same song."""
    known = bob.song("ownfile0001", "Tune 9", "Band 9", uploaded=True)
    bob.start()
    bob.hub.tick()
    assert bob.queue() == ["Seed", "Tune 9"]
    assert len(bob.states("loading")) == 3
    [entry] = [entry for entry in bob.view["entries"] if not entry["new"]]
    assert (entry["track"]["id"], entry["track"]["temporary"]) == (known, False)


def test_a_failed_song_is_replaced_by_the_next_one(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded("failed", "video_unavailable")
    assert bob.states("loading") == ["Tune 4", "Tune 5", "Tune 6"]
    assert "Tune 1" not in [entry["title"] for entry in bob.view["entries"]]
    assert len(bob.temporary()) == 3


def test_a_silent_radio_goes_on_when_a_song_arrives(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    assert bob.page.patch(is_playing=False, position_ms=0, automatic=True).status_code == 200
    bob.loaded()
    session = bob.page.session()
    assert (session["index"], session["is_playing"]) == (1, True)


def test_nothing_is_loaded_for_somebody_who_stopped(bob: Listener) -> None:
    bob.start()
    assert bob.page.patch(is_playing=False).status_code == 200
    bob.hub.tick()
    assert (bob.states("loading"), len(bob.states("waiting"))) == ([], 25)
    bob.loaded()
    assert bob.page.session()["is_playing"] is False
    assert bob.page.patch(is_playing=True).status_code == 200
    bob.hub.tick()
    assert len(bob.states("loading")) == 3
    # Another playlist: what is loaded does not land in its queue.
    bob.page.play([bob.seed])
    bob.loaded()
    assert bob.queue() == ["Seed"]
    assert bob.states("loading") == []


def test_the_radio_asks_for_more_before_it_ends(bob: Listener) -> None:
    bob.music.pages = [[suggestion(number) for number in range(start, start + 8)] for start in (1, 9, 17, 25)]
    bob.start()
    bob.hub.tick()
    # One page was not enough.
    assert len(bob.view["entries"]) == 16
    for _ in range(12):
        bob.loaded()
        bob.next(automatic=True)
        bob.hub.tick()
    assert bob.music.seeds == [SEED_ID]
    assert len(bob.view["entries"]) == 32
    assert len(bob.queue()) >= 13


def test_a_radio_runs_for_hours(bob: Listener, monkeypatch: pytest.MonkeyPatch) -> None:
    """Without silence, without the same song twice, and without filling the disk."""
    monkeypatch.setattr(radio_module, "MAX_TEMPORARY", 100)
    bob.music.pages = [
        [suggestion(number) for number in range(start, start + 49)] for start in range(1, 400, 49)
    ]
    bob.start()
    bob.hub.tick()
    played: list[int] = []
    for _ in range(130):
        bob.loaded()
        bob.next(automatic=True)
        bob.hub.tick()
        session = bob.page.session()
        assert session["is_playing"] is True
        played.append(session["track_id"])
        assert len(bob.http.get("/api/player/queue").json()["queue"]) > session["index"] + 1
        assert session["index"] <= KEEP_PLAYED + AHEAD
    assert len(set(played)) == 130
    assert len(bob.temporary()) == 100
    assert bob.music.seeds == [SEED_ID]


def test_a_radio_survives_a_restart(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    entries = bob.view["entries"]
    bob.hub.radios.clear()
    bob.hub.load()
    assert bob.view["entries"] == entries
    bob.loaded()
    assert len(bob.queue()) == 4


# --- several radios -------------------------------------------------------------------------------------


def listed(bob: Listener) -> list[str]:
    radios = bob.http.get("/api/radios").json()
    assert all(radio["seed"]["id"] == radio["seed_track_id"] for radio in radios)
    return [radio["seed"]["title"] for radio in radios]


def test_a_new_radio_stands_next_to_the_old_one(bob: Listener) -> None:
    other = bob.song("otherseed01", "Other", "Other Artist")
    bob.start()
    bob.hub.tick()
    assert len(bob.temporary()) == 3
    bob.start(other)
    # Nobody waits for the songs of the old one any more.
    assert bob.temporary() == []
    bob.hub.tick()
    assert (bob.view["title"], bob.music.seeds) == ("Other", [SEED_ID, "otherseed01"])
    assert listed(bob) == ["Other", "Seed"]
    old = bob.http.get(f"/api/radios/{bob.seed}").json()
    assert (old["seed"]["title"], old["entries"][0]["title"]) == ("Seed", "Tune 1")
    assert {entry["state"] for entry in old["entries"]} == {"waiting"}

    bob.hub.radios.clear()
    bob.hub.load()
    assert listed(bob) == ["Other", "Seed"]
    # Started again it is a new one and stands in front.
    bob.start()
    assert listed(bob) == ["Seed", "Other"]
    assert code(bob.http.get("/api/radios/99999")) == (404, "radio_not_found")
    assert bob.client.get("/api/radios").json() == []


def test_an_old_radio_goes_on(bob: Listener) -> None:
    other = bob.song("otherseed01", "Other", "Other Artist")
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    bob.start(other)
    bob.hub.tick()
    entries = bob.http.get(f"/api/radios/{bob.seed}").json()["entries"]
    ready = [entry["track"]["id"] for entry in entries if entry["state"] == "ready"]
    assert len(ready) == 3

    # The page of the radio plays its first song and what is there, the server adds the rest.
    bob.page.play([bob.seed, *ready], 3)
    assert bob.page.patch(context={"type": "radio", "id": bob.seed}).status_code == 200
    bob.hub.tick()
    assert (bob.view["title"], bob.queue()) == ("Seed", ["Seed", "Tune 1", "Tune 2", "Tune 3"])
    assert len(bob.states("loading")) == 3
    bob.loaded()
    assert bob.queue()[:4] == ["Seed", "Tune 1", "Tune 2", "Tune 3"]
    assert len(bob.queue()) == 7


def test_the_page_shows_the_songs_as_they_play(bob: Listener) -> None:
    bob.song(vid(9), "Tune 9", "Band 9")
    bob.start()
    bob.hub.tick()
    # It was suggested later, but is there already.
    assert [entry["title"] for entry in bob.view["entries"]][:3] == ["Tune 9", "Tune 1", "Tune 2"]
    bob.loaded()
    assert [entry["title"] for entry in bob.view["entries"]][: len(bob.queue()) - 1] == bob.queue()[1:]


def test_a_song_the_app_put_into_the_queue_is_not_added_again(bob: Listener) -> None:
    known = bob.song(vid(9), "Tune 9", "Band 9")
    bob.start()
    bob.page.play([bob.seed, known], 1)
    assert bob.page.patch(context={"type": "radio", "id": bob.seed}).status_code == 200
    bob.hub.tick()
    bob.loaded()
    assert bob.queue().count("Tune 9") == 1
    bob.hear()
    assert bob.view["entries"][0]["result"] == "heard"


def test_hiding_a_radio(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    url = f"/api/radios/{bob.seed}"
    assert bob.http.patch(url, json={"hidden": True}).json()["hidden"] is True
    assert listed(bob) == []
    # It plays on.
    bob.loaded()
    assert len(bob.queue()) == 4
    assert bob.view["title"] == "Seed"
    assert code(bob.client.patch(url, json={"hidden": True})) == (404, "radio_not_found")

    assert bob.http.patch(url, json={"hidden": False}).json()["hidden"] is False
    assert listed(bob) == ["Seed"]
    bob.http.patch(url, json={"hidden": True})
    bob.start()
    assert listed(bob) == ["Seed"]


def test_only_some_radios_stay(bob: Listener, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(radio_module, "MAX_RADIOS", 3)
    seeds = [bob.song(f"seed{number:07d}", f"Seed {number}", "X") for number in range(5)]
    for seed in seeds[:3]:
        bob.start(seed)
    bob.http.patch(f"/api/radios/{seeds[1]}", json={"hidden": True})
    bob.start(seeds[3])
    assert listed(bob) == ["Seed 3", "Seed 2", "Seed 0"]
    bob.start(seeds[4])
    assert listed(bob) == ["Seed 4", "Seed 3", "Seed 2"]
    bob.hub.radios.clear()
    bob.hub.load()
    assert listed(bob) == ["Seed 4", "Seed 3", "Seed 2"]


def test_the_first_song_of_a_radio_is_not_deleted(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    first = bob.temporary()[0].id
    bob.start(first)
    bob.page.play([bob.seed])
    bob.hub.now = lambda: utcnow() + KEEP_FOR + timedelta(minutes=1)
    assert bob.hub.clean_up() == 2
    assert [track.id for track in bob.temporary()] == [first]
    assert listed(bob) == ["Tune 1", "Seed"]
    # The id of a deleted song belongs to another one some day.
    entries = bob.hub.radios[bob.id][bob.seed].state.entries
    assert [entry.track_id for entry in entries if entry.track_id is not None] == [first]


def test_the_list_can_be_switched_off(bob: Listener) -> None:
    assert bob.http.get("/api/auth/me").json()["show_radios"] is True
    assert bob.http.patch("/api/me", json={"show_radios": False}).json()["show_radios"] is False
    assert bob.http.patch("/api/me", json={"show_radios": None}).status_code == 422


# --- where it begins ------------------------------------------------------------------------------------


def test_a_cut_song_asks_with_the_whole_video(bob: Listener) -> None:
    cut = bob.song("cutcutcut01", "Part", "Seed Artist", source_id="wholevideo1")
    bob.start(cut)
    bob.hub.tick()
    assert bob.music.seeds == ["wholevideo1"]


def test_an_own_file_is_searched_first(bob: Listener) -> None:
    own = bob.song("ownfile0001", "Mine", "Somebody", uploaded=True)
    wrong = fake_video(
        "wrongwrong1", title="Another", channel="Else - Topic", duration_s=100, track="Another"
    )
    right = fake_video(
        "rightright1",
        title="Mine",
        channel="Somebody - Topic",
        duration_s=201,
        track="Mine",
        artists=["Somebody"],
    )
    bob.downloader.searches["Somebody - Mine"] = [wrong, right]
    bob.start(own)
    bob.hub.tick()
    assert bob.music.seeds == ["rightright1"]

    bob.downloader.searches["Somebody - Mine"] = [wrong]
    bob.start(own)
    bob.hub.tick()
    assert bob.music.seeds == ["rightright1"]
    assert (bob.view["notice"], bob.view["entries"], bob.view["starting"]) == ("no_match", [], False)


def test_the_name_of_a_private_file_stays_here(bob: Listener) -> None:
    private = bob.song("privfile001", "Secret", "Me", uploaded=True, private_to=bob.id)
    assert code(bob.start(private)) == (400, "radio_private_file")
    bob.hub.tick()
    assert (bob.downloader.calls, bob.music.seeds) == ([], [])


def test_no_radio_in_a_party_or_for_songs_of_others(bob: Listener) -> None:
    hidden = bob.song("hidden00001", "Hidden", "X", private_to=1)
    assert code(bob.http.post("/api/radio", json={"track_id": hidden})) == (404, "track_not_found")
    waiting = bob.song("waiting0001", "Waiting", "X", status="pending")
    assert code(bob.http.post("/api/radio", json={"track_id": waiting})) == (409, "track_not_ready")
    assert bob.http.post("/api/party", json={"public": False}).status_code == 201
    assert code(bob.http.post("/api/radio", json={"track_id": bob.seed})) == (409, "radio_in_party")
    assert bob.http.get("/api/radio").json() is None


# --- when YouTube does not answer -----------------------------------------------------------------------


def test_songs_of_the_library_play_while_youtube_blocks(bob: Listener) -> None:
    for number in range(8):
        track = bob.song(f"liked{number:06d}", f"Liked {number}", f"Friend {number}")
        assert bob.http.put(f"/api/likes/{track}").status_code == 204
    bob.music.error = YtMusicError("ytmusic_rate_limited", "blocked")
    bob.start()
    bob.hub.tick()
    assert bob.view["notice"] == "youtube_blocked"
    assert len(bob.queue()) == 4
    assert bob.states("loading") == []

    # Later it works again.
    bob.music.error = None
    bob.hub.tick()
    assert len(bob.music.seeds) == 1
    bob.player.clock.now += 61
    bob.page.report(1000)
    bob.next()
    bob.hub.tick()
    assert (bob.view["notice"], len(bob.music.seeds)) == (None, 2)
    # Only what is in the queue already is left of the makeshift.
    assert [entry["title"] for entry in bob.view["entries"]][3] == "Tune 1"
    assert bob.states("loading") == ["Tune 1"]


def test_a_blocked_download_is_tried_again_later(bob: Listener) -> None:
    bob.song("ownfile0001", "Tune 9", "Band 9", uploaded=True)
    bob.start()
    bob.hub.tick()
    bob.loaded("failed", "bot_detected")
    assert bob.view["notice"] == "youtube_blocked"
    assert (bob.states("loading"), bob.temporary()) == ([], [])
    bob.hub.tick()
    assert bob.states("loading") == []
    bob.player.clock.now += PAUSE_S
    bob.page.alive()
    bob.hub.tick()
    assert bob.states("loading") == ["Tune 1", "Tune 2"]
    bob.loaded()
    assert bob.view["notice"] is None


# --- temporary songs ------------------------------------------------------------------------------------


def test_nobody_sees_songs_that_are_not_kept(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    track = bob.view["entries"][0]["track"]
    assert (track["temporary"], track["private"]) == (True, True)
    for http in (bob.http, bob.client):
        assert [item["title"] for item in http.get("/api/tracks").json()["items"]] == ["Seed"]
        assert http.get("/api/tracks?query=tune").json()["items"] == []
        assert [artist["name"] for artist in http.get("/api/artists").json()] == ["Seed Artist"]
        assert http.get("/api/albums").json() == []
        assert http.get(f"/api/albums/{track['album']['id']}").status_code == 404
        for query in ("tune", "tnue", "band", "record"):
            found = http.get(f"/api/search?q={query}").json()
            assert (found["tracks"], found["artists"], found["albums"]) == ([], [], [])
        assert [item["title"] for item in http.get("/api/home").json()["recently_added"]] == ["Seed"]
        assert http.get("/api/import/jobs").json() == []
        assert http.get("/api/import/archive").json() == []
    assert bob.client.get("/api/import/jobs?scope=all").json() == []
    assert bob.client.get(f"/api/tracks/{track['id']}").status_code == 404
    assert bob.client.get("/api/radio").json() is None
    assert {user["username"]: user["track_count"] for user in bob.client.get("/api/users").json()}["bob"] == 0


def test_jobs_of_the_radio_are_no_imports(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    with db_session(bob.client) as db:
        job_id = db.scalar(select(ImportJob.id).limit(1))
    for http in (bob.http, bob.client):
        assert http.get("/api/import/jobs").json() == []
        assert http.get(f"/api/import/jobs/{job_id}").status_code == 404
    assert bob.client.get("/api/import/jobs?scope=all").json() == []


@pytest.mark.parametrize("private", [True, False])
@pytest.mark.parametrize("how", ["keep", "like", "playlist", "import"])
def test_keeping_a_song(bob: Listener, how: str, private: bool) -> None:
    assert bob.http.patch("/api/me", json={"import_private": private}).status_code == 200
    bob.start()
    bob.hub.tick()
    bob.loaded()
    track_id, youtube_id = bob.temporary()[0].id, vid(1)
    drain(bob.page.events)
    if how == "keep":
        track = bob.http.post(f"/api/tracks/{track_id}/keep").json()
        assert (track["temporary"], track["private"]) == (False, private)
    elif how == "like":
        assert bob.http.put(f"/api/likes/{track_id}").status_code == 204
    elif how == "playlist":
        playlist = bob.http.post("/api/playlists", json={"name": "P"}).json()["id"]
        answer = bob.http.post(f"/api/playlists/{playlist}/tracks", json={"track_ids": [track_id]})
        assert answer.status_code == 200
    else:
        bob.downloader.videos[youtube_id] = fake_video(youtube_id)
        body = {"url": f"https://www.youtube.com/watch?v={youtube_id}", "mode": "video"}
        assert bob.http.post("/api/import", json=body).status_code == 201
    topics = [event.topic for event in drain(bob.page.events)]
    assert {"library", "radio"} <= set(topics)

    assert [item["title"] for item in bob.http.get("/api/tracks").json()["items"]] == ["Tune 1", "Seed"]
    assert bob.client.get(f"/api/tracks/{track_id}").status_code == (404 if private else 200)
    assert bob.feedback()[youtube_id][0] == "kept"
    # It still plays, and it stays.
    assert "Tune 1" in bob.queue()
    bob.page.play([bob.seed])
    bob.hub.now = lambda: utcnow() + 2 * KEEP_FOR
    assert bob.hub.clean_up() == 2
    assert bob.http.get(f"/api/tracks/{track_id}").status_code == 200


def test_a_kept_song_stays_private_next_to_a_shared_one(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    track_id = bob.temporary()[0].id
    bob.song(vid(1), "Tune 1", "Band 1")
    track = bob.http.post(f"/api/tracks/{track_id}/keep").json()
    assert (track["temporary"], track["private"]) == (False, True)


def test_a_shared_song_is_played_instead_of_a_second_copy(bob: Listener) -> None:
    shared = bob.song(vid(1), "Tune 1", "Band 1")
    bob.start()
    bob.hub.tick()
    assert bob.view["entries"][0]["track"]["id"] == shared
    assert bob.states("loading") == ["Tune 2", "Tune 3"]


def test_songs_nobody_kept_are_deleted(bob: Listener, settings: Settings) -> None:
    for number in range(1, 4):
        bob.downloader.videos[vid(number)] = fake_video(vid(number))
    bob.start()
    bob.hub.tick()
    asyncio.run(bob.app.state.worker.run_until_idle())
    bob.hub.tick()
    files = [settings.data_dir / cast(str, track.file_path) for track in bob.temporary()]
    assert len(files) == 3 and all(file.is_file() for file in files)
    bob.next(automatic=True)
    bob.hear()

    # Not yet, and never what is in the queue.
    assert bob.hub.clean_up() == 0
    bob.hub.now = lambda: utcnow() + KEEP_FOR + timedelta(minutes=1)
    assert bob.hub.clean_up() == 0
    bob.hub.radios.clear()
    bob.player.hub.sessions.clear()
    assert bob.hub.clean_up() == 0

    bob.page.play([bob.seed])
    drain(bob.page.events)
    assert bob.hub.clean_up() == 3
    assert {event.topic for event in drain(bob.page.events)} == {"history", "radio"}
    assert not any(file.exists() for file in files)
    assert bob.temporary() == []
    assert bob.http.get("/api/history").json() == []
    # What the user thought of it is still known.
    assert bob.feedback() == {vid(1): ("heard", 60000)}


def test_the_scheduler_cleans_up(bob: Listener) -> None:
    bob.song("temporary01", "Old", "X", private_to=bob.id, temporary_until=utcnow() - timedelta(hours=1))
    scheduler = bob.app.state.scheduler
    scheduler.upgrader = lambda: (_ for _ in ()).throw(RuntimeError("not in tests"))
    asyncio.run(scheduler.tick(utcnow()))
    assert bob.temporary() == []


def test_the_oldest_songs_make_room(bob: Listener, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(radio_module, "MAX_TEMPORARY", 4)
    for number in range(4):
        until = utcnow() + timedelta(hours=number)
        bob.song(f"old{number:08d}", f"Old {number}", "X", private_to=bob.id, temporary_until=until)
    bob.start()
    bob.hub.tick()
    assert [track.title for track in bob.temporary()] == ["Old 3", "Tune 1", "Tune 2", "Tune 3"]
    bob.loaded()
    # Everything is in the queue now, except the last old one.
    bob.next()
    bob.next()
    bob.hub.tick()
    assert [track.title for track in bob.temporary()] == ["Tune 1", "Tune 2", "Tune 3", "Tune 4"]
    assert "Tune 5" in bob.states("waiting")


def test_a_deleted_user_takes_the_radio_along(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    assert bob.client.delete(f"/api/users/{bob.id}").status_code == 204
    bob.hub.tick()
    with db_session(bob.client) as db:
        for table in (Radio, RadioFeedback, ImportJob, PlayerState):
            assert db.scalar(select(func.count()).select_from(table)) == 0
        assert db.get(User, bob.id) is None


# --- more songs, all songs ------------------------------------------------------------------------------


def titles(bob: Listener) -> list[str]:
    return [entry["title"] for entry in bob.view["entries"]]


def extend(bob: Listener) -> Any:
    return bob.http.post(f"/api/radios/{bob.seed}/extend")


def test_a_radio_gets_as_many_songs_again(bob: Listener) -> None:
    bob.music.pages = [
        [suggestion(number) for number in range(start, start + 10)] for start in range(1, 90, 10)
    ]
    bob.start()
    # It does not have to play.
    assert bob.page.patch(is_playing=False).status_code == 200
    bob.hub.tick()
    first = titles(bob)
    # As soon as there are enough, a radio asks for no more by itself.
    assert first == [f"Tune {number}" for number in range(1, 11)]
    for songs in (35, 60):
        answer = extend(bob)
        assert (answer.status_code, answer.json()["extending"]) == (200, True)
        bob.hub.tick()
        assert (bob.view["extending"], bob.view["notice"]) == (False, None)
        assert len(titles(bob)) == len(set(titles(bob))) == songs
        assert titles(bob)[:10] == first
    assert bob.states("loading") == []
    # Once is once.
    bob.hub.tick()
    assert len(titles(bob)) == 60


def test_more_songs_are_asked_for_at_once(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.music.error = YtMusicError("ytmusic_rate_limited", "blocked")
    extend(bob)
    bob.hub.tick()
    assert (bob.view["extending"], bob.view["notice"], len(titles(bob))) == (False, "youtube_blocked", 25)
    # The pause after an error only counts for what the radio does by itself.
    bob.music.error = None
    bob.music.pages = [[suggestion(number) for number in range(50, 90)]]
    extend(bob)
    bob.hub.tick()
    assert (bob.view["notice"], len(titles(bob))) == (None, 50)


def test_a_radio_does_not_grow_forever(bob: Listener, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(radio_module, "MAX_ENTRIES", 45)
    bob.start()
    bob.hub.tick()
    assert code(extend(bob)) == (409, "radio_full")
    assert code(bob.client.post(f"/api/radios/{bob.seed}/extend")) == (404, "radio_not_found")


@pytest.mark.parametrize("private", [True, False])
def test_keeping_all_songs(bob: Listener, private: bool) -> None:
    assert bob.http.patch("/api/me", json={"import_private": private}).status_code == 200
    known = bob.song("ownfile0001", "Tune 9", "Band 9", uploaded=True)
    bob.music.pages = [[suggestion(number) for number in range(1, 26)]]
    bob.start()
    bob.hub.tick()
    # Two are there, one is loading.
    with db_session(bob.client) as db:
        for track in db.scalars(select(Track).where(Track.youtube_id.in_([vid(1), vid(2)]))):
            track.status = "ready"
        db.commit()
    bob.hub.tick()
    bob.next()  # skipped songs count as well
    bob.next()
    loading = bob.states("loading")
    assert bob.view["unkept"] == 24
    answer = bob.http.post(f"/api/radios/{bob.seed}/keep")
    assert (answer.status_code, answer.json()["unkept"]) == (200, 0)
    assert bob.temporary() == []
    assert len(titles(bob)) == 25

    [job] = bob.http.get("/api/import/jobs").json()
    assert (job["title"], job["total"], job["private"]) == ("Radio: Seed", 24 - 2 - len(loading), private)
    assert len(bob.client.get("/api/import/jobs?scope=all").json()) == (0 if private else 1)
    with db_session(bob.client) as db:
        tracks = db.scalars(select(Track).where(Track.id.not_in([bob.seed, known]))).all()
        assert len(tracks) == 24
        assert {track.private_to for track in tracks} == {bob.id if private else None}

    # The radio plays them as they arrive, and nothing is loaded twice.
    bob.loaded()
    assert (bob.states("loading"), len(bob.states("ready"))) == ([], 25)
    assert len(bob.queue()) == 26
    with db_session(bob.client) as db:
        assert db.scalar(select(func.count(Track.id))) == 26
    # A second time there is nothing to do.
    assert bob.http.post(f"/api/radios/{bob.seed}/keep").status_code == 200
    assert len(bob.http.get("/api/import/jobs").json()) == 1


def test_a_kept_radio_does_not_grow_by_itself(bob: Listener) -> None:
    """Otherwise a playlist made right after it has songs that nobody saw."""
    bob.music.pages = [[suggestion(number) for number in range(start, start + 25)] for start in (1, 26)]
    bob.start()
    bob.hub.tick()
    assert bob.http.post(f"/api/radios/{bob.seed}/keep").status_code == 200
    bob.hub.tick()
    assert (len(titles(bob)), bob.view["unkept"]) == (25, 0)
    bob.loaded()
    bob.hub.tick()
    assert (len(bob.queue()), len(titles(bob)), bob.view["unkept"]) == (26, 25, 0)
    # Towards the end the radio goes on as ever.
    assert bob.page.patch(index=17, position_ms=0).status_code == 200
    bob.hub.tick()
    assert len(titles(bob)) == 50


def test_the_worker_loads_a_kept_radio_before_other_lists(bob: Listener) -> None:
    bob.music.pages = [[suggestion(number) for number in (1, 2)]]
    with db_session(bob.client) as db:
        job = ImportJob(user_id=bob.id, url="https://x", type="playlist", title="Large", status="queued")
        job.created_at = utcnow()
        db.add(job)
        db.flush()
        db.add(ImportJobItem(job_id=job.id, position=0, youtube_id=vid(80), title="Other", status="queued"))
        db.commit()
    for number in (1, 2, 80):
        bob.downloader.videos[vid(number)] = fake_video(vid(number), title=f"Raw {number}")
    bob.start()
    assert bob.page.patch(is_playing=False).status_code == 200
    bob.hub.tick()
    assert bob.http.post(f"/api/radios/{bob.seed}/keep").status_code == 200
    first = bob.app.state.worker.claim_next()
    with db_session(bob.client) as db:
        item = db.get(ImportJobItem, first)
        assert item is not None and item.title == "Tune 1"
        item.status = "queued"
        db.commit()
    asyncio.run(bob.app.state.worker.run_until_idle())
    bob.hub.tick()
    # The names of the suggestion stay, as in a radio.
    assert bob.states("ready") == ["Tune 1", "Tune 2"]
    assert {entry["track"]["temporary"] for entry in bob.view["entries"]} == {False}


def test_a_radio_becomes_a_playlist(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    drain(bob.page.events)
    url = f"/api/radios/{bob.seed}/playlist"
    answer = bob.http.post(url, json={"name": "Radio: Seed"})
    assert answer.status_code == 201
    playlist = answer.json()
    assert (playlist["name"], playlist["visibility"], playlist["track_count"]) == (
        "Radio: Seed",
        "private",
        26,
    )
    assert "playlists" in {event.topic for event in drain(bob.page.events)}
    entries = bob.http.get(f"/api/playlists/{playlist['id']}").json()["entries"]
    assert [entry["track"]["title"] for entry in entries] == ["Seed", *titles(bob)]
    [job] = bob.http.get("/api/import/jobs").json()
    assert (job["playlist_id"], job["total"]) == (playlist["id"], 22)
    assert bob.temporary() == []
    # The radio is still there.
    assert [radio["seed_track_id"] for radio in bob.http.get("/api/radios").json()] == [bob.seed]
    assert code(bob.client.post(url, json={"name": "X"})) == (404, "radio_not_found")
    assert bob.http.post(url, json={"name": " "}).status_code == 422


def test_songs_that_are_gone_are_not_loaded_again(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    for _ in range(3):
        bob.next()
    bob.page.play([bob.seed])
    bob.hub.now = lambda: utcnow() + 2 * KEEP_FOR
    assert bob.hub.clean_up() == 3
    assert len(titles(bob)) == 22
    assert bob.http.post(f"/api/radios/{bob.seed}/keep").json()["unkept"] == 0
    [job] = bob.http.get("/api/import/jobs").json()
    assert job["total"] == 22


# --- what the user thinks of it -------------------------------------------------------------------------


def test_skipping_is_only_what_the_user_does_before_a_song_counts(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    assert bob.feedback() == {}  # the first song is no suggestion

    bob.next(5000)
    assert bob.feedback() == {vid(1): ("skipped", 5000)}
    bob.hear()
    bob.next(100_000)
    assert bob.feedback()[vid(2)] == ("heard", 100_000)
    bob.hub.tick()
    bob.loaded()
    # A pause, another device and an error are no opinion.
    assert bob.page.patch(is_playing=False).status_code == 200
    phone = Browser(bob.player, bob.http, "bob", "phone")
    assert phone.transfer("client", "phone").status_code == 200
    assert (
        phone.patch(index=bob.page.session()["index"] + 1, position_ms=0, automatic=True).status_code == 200
    )
    assert vid(3) not in bob.feedback()
    results = [entry["result"] for entry in bob.view["entries"][:3]]
    assert results == ["skipped", "heard", None]


def test_another_playlist_is_no_opinion(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    bob.page.play([bob.seed, bob.seed, bob.seed], index=2)
    assert bob.feedback() == {}


def test_what_was_heard_lately_does_not_come_again(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    bob.next()
    bob.start()
    bob.hub.tick()
    assert "Tune 1" not in [entry["title"] for entry in bob.view["entries"]]
    bob.hub.now = lambda: utcnow() + RECENT + timedelta(days=1)
    bob.start()
    bob.hub.tick()
    assert bob.view["entries"][0]["title"] == "Tune 1"


def test_the_opinions_can_be_deleted_and_are_nobody_elses_business(bob: Listener) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next()
    bob.next()
    assert bob.client.delete("/api/radio/feedback").status_code == 204
    assert len(bob.feedback()) == 1
    assert bob.http.delete("/api/radio/feedback").status_code == 204
    assert bob.feedback() == {}
    assert all(entry["result"] is None for entry in bob.view["entries"])


def test_a_download_error_of_the_search_is_no_missing_song(bob: Listener) -> None:
    own = bob.song("ownfile0001", "Mine", "Somebody", uploaded=True)
    error = DownloadError("ytmusic_rate_limited", "blocked")
    bob.downloader.searches["Somebody - Mine"] = error
    bob.start(own)
    bob.hub.tick()
    assert bob.view["notice"] == "youtube_blocked"
