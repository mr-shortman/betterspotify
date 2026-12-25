"""Radios with songs an analyzer listened to: more sources, moods, and what skipping changes."""

from collections.abc import Callable
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

from homejam import catalog, mood
from homejam.config import Settings
from homejam.models import Track, User
from homejam.mood import Companions, Mood
from homejam.sound import MODELS, SoundHub, Vector, unit_vector
from homejam.ytmusic import YtmRadioPage, YtMusicError
from tests.helpers import db_session
from tests.test_radio import SEED_ID, FakeRadio, Listener, code, suggestion

LISTEN = MODELS[0]
SAD, HARD = 500, 501


def axis(number: int) -> Vector:
    return np.eye(LISTEN.dimension, dtype=np.float32)[number]


class Radios(FakeRadio):
    """Every song has a radio of its own."""

    def __init__(self) -> None:
        super().__init__()
        self.of: dict[str, range] = {}
        self.errors: dict[str, YtMusicError] = {}

    def radio(self, video_id: str) -> YtmRadioPage:
        self.seeds.append(video_id)
        if video_id in self.errors:
            raise self.errors[video_id]
        numbers = self.of.get(video_id, range(1, 41))
        return YtmRadioPage(tuple(suggestion(number) for number in numbers), None)


class Library(Listener):
    """The seed is sad techno. Next to it in the library: techno of every mood, and other music."""

    def __init__(self, client: TestClient, http: TestClient, settings: Settings) -> None:
        super().__init__(client, http, settings)
        self.music: Radios = Radios()
        self.app.state.ytmusic = self.music
        self.sound: SoundHub = self.app.state.sound
        self.ids = {"Seed": self.seed}
        self.listen(SEED_ID, 0, sad=0.3, hard=0.3)
        for number in range(3):
            self.add(f"sad{number:08d}", f"Sad {number}", sad=0.3 - number / 100, hard=0.3)
            self.add(f"sadder{number:05d}", f"Sadder {number}", sad=0.5 + number / 100, hard=0.3)
            self.add(f"party{number:06d}", f"Party {number}", sad=0, hard=0.3)
            self.add(f"calm{number:07d}", f"Calm {number}", sad=0.3, hard=0.12)
        for number in range(30):
            self.add(f"folk{number:07d}", f"Folk {number}", genre=1, sad=(number % 3 - 1) / 3)
        with db_session(client) as db:
            self.sound.switch_models(db)

    def add(self, youtube_id: str, title: str, genre: int = 0, sad: float = 0, hard: float = 0) -> None:
        album = {"album_id": self.album_id}
        self.ids[title] = self.song(youtube_id, title, f"{title} Band", **album)
        self.listen(youtube_id, genre, sad, hard)

    @property
    def album_id(self) -> int:
        with db_session(self.client) as db:
            artist = catalog.get_or_create_artist(db, "Label")
            album = catalog.get_or_create_album(db, artist, "Sampler")
            db.commit()
            return album.id

    def listen(self, youtube_id: str, genre: int, sad: float, hard: float) -> None:
        values = axis(genre) + sad * axis(SAD) + hard * axis(HARD)
        with db_session(self.client) as db:
            self.sound.store(db, youtube_id, LISTEN, unit_vector(values.tolist(), LISTEN.dimension), None)

    def companions(self, wanted: Mood = "same") -> Companions:
        with db_session(self.client) as db:
            track = db.get_one(Track, self.seed)
            found = mood.companions(self.sound, db, self.id, track, wanted)
        assert found is not None
        return found

    def patch(self, **values: Any) -> Any:
        return self.http.patch(f"/api/radios/{self.seed}", json=values)

    def titles(self) -> list[str]:
        return [entry["title"] for entry in self.view["entries"]]


@pytest.fixture
def bob(
    admin_client: TestClient,
    client_factory: Callable[[str], TestClient],
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> Library:
    monkeypatch.setattr(mood, "axes", lambda: (LISTEN.key, axis(SAD), axis(HARD)))
    return Library(admin_client, client_factory("bob"), settings)


def test_the_axes_belong_to_the_model_in_use() -> None:
    """After a change of the model: `scripts/mood-axes.py`."""
    key, sadness, energy = mood.axes()
    assert key == LISTEN.key
    for vector in (sadness, energy):
        assert vector.shape == (LISTEN.dimension,)
        assert np.linalg.norm(vector) == pytest.approx(1, abs=1e-5)


# --- songs that go with another one ---------------------------------------------------------------------


def test_companions_have_the_genre_and_the_mood(bob: Library) -> None:
    found = bob.companions()
    assert found.videos[:3] == ["sad00000000", "sad00000001", "sad00000002"]
    assert not any(video.startswith("folk") for video in found.videos)
    assert found.tracks[0] == bob.ids["Sad 0"]
    assert bob.seed not in found.tracks
    assert {bob.ids["Folk 0"], bob.ids["Folk 1"]} <= found.unfit
    assert not found.unfit & {bob.ids["Sad 0"], bob.ids["Sadder 0"]}


@pytest.mark.parametrize(("wanted", "name"), [("sadder", "sadder"), ("happier", "party"), ("calmer", "calm")])
def test_another_mood_has_other_companions(bob: Library, wanted: Mood, name: str) -> None:
    videos = bob.companions(wanted).videos
    assert all(video.startswith(name) for video in videos[:3])
    assert not any(video.startswith("folk") for video in videos)


def test_companions_are_songs_that_youtube_knows(bob: Library) -> None:
    with db_session(bob.client) as db:
        db.get_one(Track, bob.ids["Sad 0"]).uploaded = True
        db.get_one(Track, bob.ids["Sad 1"]).album_id = None
        db.get_one(Track, bob.ids["Sad 2"]).artist_id = db.get_one(Track, bob.seed).artist_id
        db.commit()
    found = bob.companions()
    assert not any(video.startswith("sad0") for video in found.videos)
    # They still play when YouTube does not answer.
    assert {bob.ids["Sad 0"], bob.ids["Sad 1"], bob.ids["Sad 2"]} <= set(found.tracks)


def test_songs_of_others_are_no_companions(bob: Library) -> None:
    with db_session(bob.client) as db:
        admin = db.query(User).filter(User.id != bob.id).first()
        assert admin is not None
        db.get_one(Track, bob.ids["Sad 0"]).private_to = admin.id
        db.commit()
    found = bob.companions()
    assert "sad00000000" not in found.videos
    assert bob.ids["Sad 0"] not in {*found.tracks, *found.unfit}


def test_a_small_library_has_no_moods(bob: Library, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mood, "MIN_SONGS", 1000)
    bob.start()
    bob.hub.tick()
    assert bob.music.seeds == [SEED_ID]
    assert bob.view["has_moods"] is False
    assert code(bob.patch(mood="sadder")) == (409, "radio_no_moods")


# --- several sources ------------------------------------------------------------------------------------


def test_a_radio_asks_for_the_companions_too(bob: Library) -> None:
    bob.music.of = {
        SEED_ID: range(1, 21),
        "sad00000000": range(30, 40),
        "sad00000001": range(39, 50),
        "sad00000002": range(39, 45),
    }
    bob.start()
    bob.hub.tick()
    assert bob.music.seeds == [SEED_ID, "sad00000000", "sad00000001", "sad00000002"]
    # Three suggest number 39. The seed has no album, so YouTube knows little about it.
    assert bob.titles()[0] == "Tune 39"
    assert bob.titles().index("Tune 30") < bob.titles().index("Tune 1")


def test_a_source_without_a_radio_does_not_matter(bob: Library) -> None:
    gone = YtMusicError("ytmusic_unavailable", "no radio")
    bob.music.errors = {SEED_ID: gone, "sad00000001": gone}
    bob.start()
    bob.hub.tick()
    assert (bob.view["notice"], len(bob.titles())) == (None, 25)

    bob.music.errors = {"sad00000002": YtMusicError("ytmusic_rate_limited", "blocked")}
    bob.start()
    bob.hub.tick()
    assert bob.view["notice"] == "youtube_blocked"
    # Meanwhile songs of the library with the same mood play.
    assert bob.titles()[:3] == ["Sad 0", "Sad 1", "Sad 2"]


def test_songs_of_the_library_that_do_not_fit_are_left_out(bob: Library) -> None:
    """They are there already, so they would play first."""
    tune = bob.song("othervideo1", "Tune 5", "Band 5")
    bob.listen("othervideo1", genre=1, sad=-1, hard=0)
    bob.start()
    bob.hub.tick()
    assert "Tune 4" in bob.titles() and "Tune 5" not in bob.titles()
    assert tune not in bob.page.session().values()


def test_what_the_user_heard_becomes_a_source(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.next(automatic=True)
    heard = bob.view["entries"][0]["youtube_id"]
    bob.hear()
    bob.music.seeds.clear()
    assert bob.http.post(f"/api/radios/{bob.seed}/extend").status_code == 200
    bob.hub.tick()
    assert heard in bob.music.seeds


# --- skipping -------------------------------------------------------------------------------------------


def skip(bob: Library, times: int) -> None:
    for _ in range(times):
        bob.loaded()
        bob.next()


def test_skipping_several_songs_brings_others(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    skip(bob, 3)
    assert bob.view["renewing"] is False
    bob.loaded()
    before = bob.titles()
    bob.music.of = dict.fromkeys(["sad00000000", "sad00000001", "sad00000002", SEED_ID], range(1, 80))
    bob.next()
    # The third suggestion that was skipped.
    assert bob.view["renewing"] is True
    playing = bob.queue()[bob.page.session()["index"]]
    bob.hub.tick()
    assert bob.view["renewing"] is False
    # The songs that waited are gone, and those in the queue play on until others are loaded.
    new = [title for title in bob.titles() if title not in before]
    assert len(new) == 25
    assert set(bob.titles()) - set(new) <= {*before[:3], playing}
    assert len(bob.states("loading")) == 3
    assert len(bob.queue()) > bob.page.session()["index"] + 1
    bob.loaded()
    index = bob.page.session()["index"]
    assert bob.queue()[index] == playing
    assert set(bob.queue()[index + 1 :]) <= set(new)
    assert len(bob.queue()[index + 1 :]) == 3


def test_hearing_a_song_in_between_is_enough(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    skip(bob, 3)
    bob.hear()
    bob.next()
    skip(bob, 2)
    assert bob.view["renewing"] is False


def test_nothing_changes_when_nothing_else_is_found(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    skip(bob, 3)
    bob.loaded()
    before = bob.titles()
    bob.next()
    bob.music.errors = {SEED_ID: YtMusicError("ytmusic_rate_limited", "blocked")}
    bob.hub.tick()
    assert (bob.view["renewing"], set(bob.titles())) == (False, set(before))
    bob.next()
    assert bob.page.session()["is_playing"] is True


def test_what_the_user_queued_stays(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    session = bob.http.get("/api/player/queue").json()
    folk = bob.ids["Folk 3"]
    bob.page.play([bob.seed, folk, *session["queue"][1:]], queued=[1])
    assert bob.page.patch(context={"type": "radio", "id": bob.seed}).status_code == 200
    old = bob.queue()[2:]
    bob.patch(mood="sadder")
    bob.hub.tick()
    bob.loaded()
    assert bob.queue()[:2] == ["Seed", "Folk 3"]
    assert len(bob.queue()) == 4 and not set(bob.queue()) & set(old)


# --- moods ----------------------------------------------------------------------------------------------


def test_choosing_a_mood(bob: Library) -> None:
    for number in range(3):
        bob.music.of[f"sadder{number:05d}"] = range(50, 80)
    bob.start()
    bob.hub.tick()
    assert (bob.view["mood"], bob.view["has_moods"]) == ("same", True)
    bob.loaded()
    old = bob.queue()[1:]
    bob.music.seeds.clear()

    answer = bob.patch(mood="sadder")
    assert (answer.status_code, answer.json()["mood"], answer.json()["renewing"]) == (200, "sadder", True)
    assert answer.json()["hidden"] is False
    bob.hub.tick()
    assert set(bob.music.seeds) == {SEED_ID, "sadder00000", "sadder00001", "sadder00002"}
    assert bob.titles()[0] == "Tune 50"
    # Until the others are there, the old ones would play.
    assert bob.queue() == ["Seed", *old]
    bob.loaded()
    assert bob.queue() == ["Seed", "Tune 50", "Tune 51", "Tune 52"]

    # The same once more changes nothing.
    assert bob.patch(mood="sadder").json()["renewing"] is False
    assert bob.patch(mood="same").json()["renewing"] is True
    assert bob.patch(mood="loud").status_code == 422
    assert bob.patch(mood=None).status_code == 422
    assert code(bob.client.patch(f"/api/radios/{bob.seed}", json={"mood": "same"}))[0] == 404


def test_the_mood_of_a_radio_that_does_not_play(bob: Library) -> None:
    for number in range(3):
        bob.music.of[f"party{number:06d}"] = range(50, 80)
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.page.play([bob.ids["Folk 0"]])
    bob.patch(mood="happier")
    bob.hub.tick()
    # Whoever goes on with it later hears nothing of the old mood.
    assert (bob.titles()[0], bob.states("ready"), bob.states("loading")) == ("Tune 50", [], [])
    assert bob.queue() == ["Folk 0"]
    bob.hub.radios.clear()
    bob.hub.load()
    assert bob.http.get(f"/api/radios/{bob.seed}").json()["mood"] == "happier"


def test_songs_on_their_way_are_not_played_in_another_mood(bob: Library) -> None:
    for number in range(3):
        bob.music.of[f"sadder{number:05d}"] = range(50, 80)
    bob.start()
    bob.hub.tick()
    [first, *_] = bob.temporary()
    with db_session(bob.client) as db:
        db.get_one(Track, first.id).status = "downloading"
        db.commit()
    bob.patch(mood="sadder")
    bob.hub.tick()
    # What was not begun is not loaded any more.
    assert bob.states("loading") == ["Tune 50", "Tune 51", "Tune 52"]
    assert len(bob.temporary()) == 4
    with db_session(bob.client) as db:
        db.get_one(Track, first.id).status = "ready"
        db.commit()
    bob.loaded()
    assert bob.queue() == ["Seed", "Tune 50", "Tune 51", "Tune 52"]


def test_an_old_song_that_plays_meanwhile_counts_again(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.patch(mood="sadder")
    bob.hub.tick()
    old = bob.queue()[1]
    assert old not in bob.titles()
    bob.next(automatic=True)
    bob.hub.tick()
    bob.hear()
    assert (bob.titles()[0], bob.view["entries"][0]["result"]) == (old, "heard")
    bob.loaded()
    assert bob.queue()[:2] == ["Seed", old]
    assert not set(bob.queue()[2:]) & {"Tune 2", "Tune 3"}


def test_old_songs_do_not_come_back_with_another_queue(bob: Library) -> None:
    bob.start()
    bob.hub.tick()
    bob.loaded()
    bob.patch(mood="sadder")
    bob.hub.tick()
    old = bob.queue()[1:]
    # The page of the radio begins it again before the first new song is there.
    bob.page.play([bob.seed])
    assert bob.page.patch(context={"type": "radio", "id": bob.seed}).status_code == 200
    bob.hub.tick()
    bob.loaded()
    assert not set(bob.queue()) & set(old)
    assert not set(bob.titles()) & set(old)
