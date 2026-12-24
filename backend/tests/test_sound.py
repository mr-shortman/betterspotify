"""Analyzers, fingerprints and the search by sound."""

import hashlib
import logging
import sys
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from typing import Any, cast

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from homejam import sound
from homejam.config import Settings
from homejam.logging_setup import WithoutQuery
from homejam.models import Analyzer, Fingerprint, FingerprintFailure, Track, TrackDescription, User
from homejam.sound import LEASE_S, MODELS, SoundModel
from homejam.text_encoder import MAX_WAITING
from tests.helpers import create_track, db_session

LISTEN, WORDS = MODELS
IDS = [f"song000000{number}" for number in range(10)]
Factory = Callable[..., TestClient]

# Stands in for the real models: every text becomes the direction that belongs to its first word.
FAKE_WORKER = """
import base64, json, os, sys
import numpy as np
models = json.loads(sys.argv[1])
for line in sys.stdin:
    request = json.loads(line)
    text = request["text"]
    if text == "crash" or os.environ.get("ORT_DISABLE_TELEMETRY") != "1":
        sys.exit(3)
    answer = {}
    for model in models:
        if model["key"] not in request["models"]:
            continue
        vector = np.zeros(SIZES[model["key"]], "<f4")
        vector[int(text.split()[0])] = 1
        answer[model["key"]] = base64.b64encode(vector.tobytes()).decode()
    print(json.dumps({"vectors": answer}), flush=True)
""".replace("SIZES", repr({model.key: model.dimension for model in MODELS}))


def app_of(client: TestClient) -> FastAPI:
    return cast(FastAPI, client.app)


def code(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


def direction(*axes: float, model: SoundModel = LISTEN) -> list[float]:
    vector = [0.0] * model.dimension
    vector[: len(axes)] = axes
    return vector


class FakeAnalyzer:
    def __init__(self, owner: TestClient, name: str = "PC") -> None:
        created = owner.post("/api/analyzers", json={"name": name})
        assert created.status_code == 201, created.text
        self.id: int = created.json()["id"]
        self.token: str = created.json()["token"]
        self.http = TestClient(app_of(owner), headers={"Authorization": f"Bearer {self.token}"})

    def work(self, limit: int = 20, model: SoundModel = LISTEN) -> list[str]:
        response = self.http.post("/api/analyzer/work", json={"model": model.key, "limit": limit})
        assert response.status_code == 200, response.text
        ids: list[str] = response.json()["audio_ids"]
        return ids

    def result(self, audio_id: str, *axes: float, model: SoundModel = LISTEN, **values: Any) -> Any:
        body = {"audio_id": audio_id, "model": model.key, "vector": direction(*axes, model=model)}
        return self.http.post("/api/analyzer/results", json=body | values)

    def store(self, audio_id: str, *axes: float, model: SoundModel = LISTEN) -> None:
        response = self.result(audio_id, *axes, model=model)
        assert response.status_code == 204, response.text

    def fail(self, audio_id: str) -> None:
        body = {"audio_id": audio_id, "model": LISTEN.key}
        assert self.http.post("/api/analyzer/failures", json=body).status_code == 204

    def bring_text_half(self, model: SoundModel = LISTEN) -> None:
        for name in sound.MODEL_FILES:
            data = b"file"
            response = self.http.put(
                f"/api/analyzer/models/{model.key}/{name}",
                params={"sha256": hashlib.sha256(data).hexdigest()},
                content=data,
            )
            assert response.status_code == 204, response.text


@pytest.fixture
def analyzer(admin_client: TestClient, tmp_path: Path) -> FakeAnalyzer:
    script = tmp_path / "worker.py"
    script.write_text(FAKE_WORKER)
    app_of(admin_client).state.text_encoder.command = [sys.executable, str(script)]
    return FakeAnalyzer(admin_client)


@pytest.fixture
def bob(admin_client: TestClient, client_factory: Factory) -> TestClient:
    return client_factory("bob")


def add_songs(client: TestClient, settings: Settings, count: int, **values: Any) -> list[int]:
    with db_session(client) as db:
        return [
            create_track(db, settings, IDS[i], title=f"Song {i}", with_file=False, **values).id
            for i in range(count)
        ]


def add_files(client: TestClient, settings: Settings) -> None:
    """Songs without real audio, which most tests do not need."""
    with db_session(client) as db:
        for track in db.scalars(select(Track)):
            track.file_path = track.file_path or f"audio/{track.youtube_id}.m4a"
        db.commit()


def songs(client: TestClient, settings: Settings, count: int = 3) -> list[int]:
    ids = add_songs(client, settings, count)
    add_files(client, settings)
    return ids


def private_song(owner: TestClient, settings: Settings, audio_id: str = "private0001") -> int:
    user_id = owner.get("/api/auth/me").json()["id"]
    with db_session(owner) as db:
        track_id = create_track(
            db, settings, audio_id, title="Secret", with_file=False, added_by=user_id, private_to=user_id
        ).id
    add_files(owner, settings)
    return track_id


def allow(client: TestClient, value: bool = True) -> None:
    assert client.patch("/api/me", json={"analyze_private": value}).json()["analyze_private"] is value


def totals(client: TestClient) -> tuple[int, int, int]:
    state = client.get("/api/analyzers").json()["progress"][0]
    return state["done"], state["failed"], state["total"]


def stored(client: TestClient, model: SoundModel = LISTEN) -> int:
    with db_session(client) as db:
        count = select(func.count()).select_from(Fingerprint).where(Fingerprint.model == model.key)
        return db.scalar(count) or 0


def search(client: TestClient, text: str) -> list[int]:
    answer = client.get("/api/search/sound", params={"q": text}).json()
    assert answer["status"] == "ready", answer
    return [track["id"] for track in answer["tracks"]]


# --- tokens ---------------------------------------------------------------------------------------------


def test_token_is_shown_once_and_only_its_hmac_is_stored(
    admin_client: TestClient, analyzer: FakeAnalyzer
) -> None:
    assert analyzer.token.startswith("bn_")
    listed = admin_client.get("/api/analyzers").json()["analyzers"]
    assert "token" not in listed[0]
    with db_session(admin_client) as db:
        row = db.scalars(select(Analyzer)).one()
        assert analyzer.token not in row.token_hash


@pytest.mark.parametrize("token", ["bn_wrong", "", "bridge"])
def test_wrong_token(admin_client: TestClient, analyzer: FakeAnalyzer, token: str) -> None:
    if token == "bridge":
        token = admin_client.post("/api/bridges", json={"name": "Home"}).json()["token"]
    http = TestClient(app_of(admin_client), headers={"Authorization": f"Bearer {token}"})
    assert code(http.get("/api/analyzer/models")) == (401, "invalid_analyzer_token")
    assert code(http.get("/api/analyzer/audio/song0000000")) == (401, "invalid_analyzer_token")
    # The login of a browser does not count there.
    assert admin_client.get("/api/analyzer/models").status_code == 401


def test_the_token_opens_nothing_else(analyzer: FakeAnalyzer) -> None:
    assert analyzer.http.get("/api/tracks").status_code == 401
    assert analyzer.http.get("/api/bridge/events").status_code == 401


def test_only_admins_have_analyzers(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, client_factory: Factory
) -> None:
    assert bob.get("/api/analyzers").status_code == 403
    assert bob.post("/api/analyzers", json={"name": "PC"}).status_code == 403
    other = client_factory("carla", "admin")
    assert other.get("/api/analyzers").json()["analyzers"] == []
    assert code(other.delete(f"/api/analyzers/{analyzer.id}")) == (404, "analyzer_not_found")
    theirs = FakeAnalyzer(other)
    with db_session(admin_client) as db:
        db.scalars(select(User).where(User.username == "carla")).one().role = "user"
        db.commit()
    assert theirs.http.get("/api/analyzer/models").status_code == 401


def test_rename_and_delete(admin_client: TestClient, analyzer: FakeAnalyzer) -> None:
    url = f"/api/analyzers/{analyzer.id}"
    assert admin_client.patch(url, json={"name": "  Attic "}).json()["name"] == "Attic"
    assert admin_client.patch(url, json={"name": " "}).status_code == 422
    assert admin_client.get("/api/analyzers").json()["analyzers"][0]["online"] is False
    analyzer.work()
    assert admin_client.get("/api/analyzers").json()["analyzers"][0]["online"] is True
    assert admin_client.delete(url).status_code == 204
    assert analyzer.http.get("/api/analyzer/models").status_code == 401


# --- work -----------------------------------------------------------------------------------------------


def test_new_songs_first_and_each_one_only_once(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    songs(admin_client, settings, 5)
    second = FakeAnalyzer(admin_client, "Laptop")
    assert analyzer.work(2) == [IDS[4], IDS[3]]
    assert second.work(2) == [IDS[2], IDS[1]]
    # The other model is work of its own.
    assert second.work(1, WORDS) == [IDS[4]]


def test_an_analyzer_that_starts_again_loses_nothing(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    songs(admin_client, settings, 3)
    assert analyzer.work() == [IDS[2], IDS[1], IDS[0]]
    analyzer.store(IDS[2], 1)
    # Killed here. It gets the rest again, and a late or repeated result is stored once.
    assert analyzer.work() == [IDS[1], IDS[0]]
    analyzer.store(IDS[2], 1)
    analyzer.store(IDS[1], 1)
    analyzer.store(IDS[0], 1)
    assert analyzer.work() == []
    assert stored(admin_client) == 3
    assert totals(admin_client) == (3, 0, 3)


def test_reservation_expires(admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings) -> None:
    now = 1000.0
    app_of(admin_client).state.sound.clock = lambda: now
    songs(admin_client, settings, 1)
    second = FakeAnalyzer(admin_client, "Laptop")
    assert analyzer.work() == [IDS[0]]
    now += LEASE_S - 1
    assert second.work() == []
    now += 2
    assert second.work() == [IDS[0]]
    # The first one was only slow; its result still counts.
    analyzer.store(IDS[0], 1)
    assert second.work() == []


def test_three_failures_skip_a_song(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    songs(admin_client, settings, 1)
    for _ in range(3):
        assert analyzer.work() == [IDS[0]]
        analyzer.fail(IDS[0])
    assert analyzer.work() == []
    assert totals(admin_client) == (0, 1, 1)
    assert analyzer.work(model=WORDS) == [IDS[0]]
    analyzer.store(IDS[0], 1)
    assert totals(admin_client) == (1, 0, 1)
    with db_session(admin_client) as db:
        assert db.scalars(select(FingerprintFailure)).all() == []


def test_only_ready_songs(admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings) -> None:
    add_songs(admin_client, settings, 1, status="downloading")
    add_files(admin_client, settings)
    assert analyzer.work() == []


def test_audio(admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings) -> None:
    with db_session(admin_client) as db:
        create_track(db, settings, IDS[0])
    answer = analyzer.http.get(f"/api/analyzer/audio/{IDS[0]}")
    assert (answer.status_code, answer.headers["content-type"]) == (200, "audio/mp4")
    assert len(answer.content) > 1000
    assert code(analyzer.http.get("/api/analyzer/audio/nothing")) == (404, "track_not_found")


@pytest.mark.parametrize(
    "vector",
    [[1.0] * (LISTEN.dimension - 1), [1.0] * (LISTEN.dimension + 1), [], [0.0] * LISTEN.dimension],
)
def test_wrong_vectors(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings, vector: list[float]
) -> None:
    songs(admin_client, settings, 1)
    assert code(analyzer.result(IDS[0], vector=vector)) == (422, "wrong_vector")
    assert stored(admin_client) == 0


@pytest.mark.parametrize("value", ["NaN", "Infinity", "1e39"])
def test_vectors_with_values_that_are_no_numbers(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings, value: str
) -> None:
    songs(admin_client, settings, 1)
    vector = f"[{value}, {', '.join(['1'] * (LISTEN.dimension - 1))}]"
    body = f'{{"audio_id": "{IDS[0]}", "model": "{LISTEN.key}", "vector": {vector}}}'
    headers = {"Content-Type": "application/json"}
    assert analyzer.http.post("/api/analyzer/results", content=body, headers=headers).status_code == 422
    assert stored(admin_client) == 0


def test_unknown_model_and_unknown_song(analyzer: FakeAnalyzer) -> None:
    body = {"model": "other-1", "limit": 1}
    assert code(analyzer.http.post("/api/analyzer/work", json=body)) == (409, "unknown_model")
    assert code(analyzer.result("nothing", 1)) == (404, "track_not_found")


def test_vectors_are_stored_with_length_one(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    songs(admin_client, settings, 1)
    analyzer.store(IDS[0], 3, 4)
    with db_session(admin_client) as db:
        vector = np.frombuffer(db.scalars(select(Fingerprint.vector)).one(), "<f4")
    assert vector[:3].tolist() == pytest.approx([0.6, 0.8, 0])


# --- private songs --------------------------------------------------------------------------------------


def test_private_songs_of_others_need_their_permission(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, settings: Settings
) -> None:
    songs(admin_client, settings, 1)
    private_song(bob, settings)
    own = private_song(admin_client, settings, "private0002")
    assert own
    before = totals(admin_client)
    assert before == (0, 0, 2)
    assert set(analyzer.work()) == {IDS[0], "private0002"}
    # Not even that they exist.
    unknown = analyzer.http.get("/api/analyzer/audio/nothing")
    hidden = analyzer.http.get("/api/analyzer/audio/private0001")
    assert (hidden.status_code, hidden.json()) == (unknown.status_code, unknown.json())
    assert code(analyzer.result("private0001", 1)) == (404, "track_not_found")

    allow(bob)
    assert "private0001" in analyzer.work()
    analyzer.store("private0001", 1)
    assert totals(admin_client) == (1, 0, 3)

    allow(bob, False)
    assert totals(admin_client) == (0, 0, 2)
    assert analyzer.http.get("/api/analyzer/audio/private0001").status_code == 404


def test_nobody_finds_private_songs_of_others(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, settings: Settings
) -> None:
    shared = songs(admin_client, settings, 3)
    secret = private_song(bob, settings)
    allow(bob)
    analyzer.bring_text_half()
    for index, audio_id in enumerate(IDS[:3]):
        analyzer.store(audio_id, 1, index)
    answer = admin_client.get("/api/search/sound?q=0").json()
    similar = admin_client.get(f"/api/tracks/{shared[0]}/similar").json()
    analyzer.store("private0001", 1)

    assert search(bob, "0")[0] in (secret, shared[0])
    assert secret in search(bob, "0")
    assert secret in [t["id"] for t in bob.get(f"/api/tracks/{shared[0]}/similar").json()["items"]]
    # Exactly as if it did not exist.
    assert admin_client.get("/api/search/sound?q=0").json() == answer
    assert admin_client.get(f"/api/tracks/{shared[0]}/similar").json() == similar
    assert code(admin_client.get(f"/api/tracks/{secret}/similar")) == (404, "track_not_found")


def test_scores_depend_only_on_the_given_songs() -> None:
    """A score says how a song compares with others, so songs the user must not know may not be in it."""
    rows = [(IDS[index], np.eye(1, LISTEN.dimension, index % 2, "<f4").tobytes()) for index in range(9)]
    target = np.eye(1, LISTEN.dimension, 0, dtype=np.float32)[0]
    alone = sound.Vectors(LISTEN, rows[:3]).scores(target, IDS[:3])
    assert sound.Vectors(LISTEN, rows).scores(target, IDS[:3]).tolist() == alone.tolist()


# --- other audio ----------------------------------------------------------------------------------------


def test_a_cut_is_analyzed_again(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    with db_session(admin_client) as db:
        track_id = create_track(db, settings, IDS[0]).id
    analyzer.work()
    analyzer.store(IDS[0], 1)
    response = admin_client.put(f"/api/tracks/{track_id}/cut", json={"start_ms": 500, "end_ms": 2000})
    assert response.status_code == 200, response.text
    cut_id = response.json()["youtube_id"]
    assert cut_id != IDS[0]
    assert stored(admin_client) == 0
    assert analyzer.work() == [cut_id]


def test_deleted_songs_take_their_fingerprints_along(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 2)
    private_song(bob, settings, IDS[0])
    for audio_id in IDS[:2]:
        analyzer.store(audio_id, 1)
    assert admin_client.delete(f"/api/tracks/{ids[1]}").status_code == 204
    assert stored(admin_client) == 1
    # Bob still has the same audio.
    assert admin_client.delete(f"/api/tracks/{ids[0]}").status_code == 204
    assert stored(admin_client) == 1


# --- descriptions ---------------------------------------------------------------------------------------


def analysis(client: TestClient, track_id: int) -> dict[str, Any]:
    response = client.get(f"/api/tracks/{track_id}/analysis")
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def describe(client: TestClient, track_id: int, text: str | None) -> dict[str, Any]:
    response = client.put(f"/api/tracks/{track_id}/analysis", json={"description": text})
    assert response.status_code == 200, response.text
    assert response.json() == analysis(client, track_id)
    return cast(dict[str, Any], response.json())


def own_vectors(client: TestClient) -> list[bool]:
    with db_session(client) as db:
        return [row.vector is not None for row in db.scalars(select(TrackDescription))]


def test_a_description_can_be_read_and_changed(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, settings: Settings
) -> None:
    track_id = songs(admin_client, settings, 1)[0]
    nothing = {"analyzed": False, "description": None, "edited": False, "original": None}
    assert analysis(bob, track_id) == nothing
    analyzer.store(IDS[0], 1)
    assert analysis(bob, track_id) == nothing | {"analyzed": True}
    assert analyzer.result(IDS[0], 1, model=WORDS, description="Genre: Pop").status_code == 204
    original = {"analyzed": True, "description": "Genre: Pop", "edited": False, "original": "Genre: Pop"}
    assert analysis(bob, track_id) == original

    # Everybody who sees the song can change it, and a late result of the analyzer does not undo that.
    edited = original | {"description": "Genre: Rock\nMood: Calm", "edited": True}
    assert describe(bob, track_id, "  Genre: Rock\r\nMood: Calm\n") == edited
    assert analyzer.result(IDS[0], 1, model=WORDS, description="Genre: Pop").status_code == 204
    assert analysis(admin_client, track_id) == edited

    for back in (None, "  ", "Genre: Pop"):
        describe(bob, track_id, "Something else")
        assert describe(bob, track_id, back) == original
    too_long = bob.put(f"/api/tracks/{track_id}/analysis", json={"description": "x" * 4001})
    assert too_long.status_code == 422


def test_a_changed_description_counts_in_searches(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 4)
    analyzer.bring_text_half(WORDS)
    for index, audio_id in enumerate(IDS[:3]):
        analyzer.store(audio_id, *np.eye(3)[index].tolist(), model=WORDS)
    assert search(admin_client, "2")[0] == ids[2]
    describe(admin_client, ids[0], "2 again")
    assert set(search(admin_client, "2")[:2]) == {ids[0], ids[2]}
    similar = admin_client.get(f"/api/tracks/{ids[0]}/similar").json()["items"]
    assert similar[0]["id"] == ids[2]
    # Also a song that no analyzer described.
    describe(admin_client, ids[3], "0")
    assert search(admin_client, "0")[0] == ids[3]
    describe(admin_client, ids[0], None)
    assert set(search(admin_client, "0")[:2]) == {ids[0], ids[3]}


def test_a_description_waits_until_it_can_be_compared(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 2)
    describe(admin_client, ids[0], "0")
    analyzer.bring_text_half()
    analyzer.store(IDS[0], 1)
    analyzer.store(IDS[1], 0, 1, model=WORDS)
    search(admin_client, "0")
    assert own_vectors(admin_client) == [False]
    analyzer.bring_text_half(WORDS)
    search(admin_client, "0")
    assert own_vectors(admin_client) == [True]
    # Another text needs another vector, and an error only delays it.
    describe(admin_client, ids[0], "crash")
    assert own_vectors(admin_client) == [False]


def test_descriptions_of_private_songs_stay_private(
    admin_client: TestClient, analyzer: FakeAnalyzer, bob: TestClient, settings: Settings
) -> None:
    secret = private_song(bob, settings)
    theirs = private_song(admin_client, settings)
    url = f"/api/tracks/{secret}/analysis"
    assert code(admin_client.get(url)) == (404, "track_not_found")
    assert code(admin_client.put(url, json={"description": "x"})) == (404, "track_not_found")
    # The same audio of somebody else: neither the text nor that it was analyzed.
    analyzer.store("private0001", 1, model=WORDS)
    describe(admin_client, theirs, "Mine")
    assert analysis(bob, secret) == {
        "analyzed": False,
        "description": None,
        "edited": False,
        "original": None,
    }
    allow(bob)
    assert analysis(bob, secret)["analyzed"] is True
    assert analysis(bob, secret)["description"] is None


def test_a_description_goes_along_when_tracks_become_one(
    admin_client: TestClient, bob: TestClient, settings: Settings
) -> None:
    shared = songs(admin_client, settings, 1)[0]
    secret = private_song(bob, settings, IDS[0])
    describe(bob, secret, "Mine")
    share = {"private": False}
    assert bob.put(f"/api/tracks/{secret}/visibility", json=share).json()["id"] == shared
    assert analysis(admin_client, shared)["description"] == "Mine"
    secret = private_song(bob, settings, IDS[0])
    describe(bob, secret, "Another")
    bob.put(f"/api/tracks/{secret}/visibility", json=share)
    assert analysis(admin_client, shared)["description"] == "Mine"
    assert admin_client.delete(f"/api/tracks/{shared}").status_code == 204
    assert own_vectors(admin_client) == []


# --- searching ------------------------------------------------------------------------------------------


def test_what_is_missing_is_said(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 2)

    def status() -> str:
        return str(admin_client.get("/api/search/sound?q=0").json()["status"])

    assert status() == "not_analyzed"
    assert admin_client.get(f"/api/tracks/{ids[0]}/similar").json() == {"analyzed": False, "items": []}
    analyzer.store(IDS[0], 1)
    assert status() == "not_ready"
    analyzer.bring_text_half()
    assert status() == "ready"
    settings.sound_search = False
    assert status() == "off"


def test_search_without_the_analyzer(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 3)
    for index, audio_id in enumerate(IDS[:3]):
        analyzer.store(audio_id, *np.eye(3)[index].tolist())
    analyzer.bring_text_half()
    assert admin_client.delete(f"/api/analyzers/{analyzer.id}").status_code == 204
    assert search(admin_client, "2 at night")[0] == ids[2]
    assert search(admin_client, "1")[0] == ids[1]
    assert search(admin_client, "") == []
    assert admin_client.get("/api/search/sound", params={"q": "x" * 301}).status_code == 422


def test_both_models_count(admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings) -> None:
    ids = songs(admin_client, settings, 3)
    analyzer.bring_text_half()
    analyzer.bring_text_half(WORDS)
    for index, (listen, words) in enumerate([(1.0, 0.0), (0.9, 0.9), (0.0, 1.0)]):
        analyzer.store(IDS[index], listen, 1 - listen)
        analyzer.store(IDS[index], words, 1 - words, model=WORDS)
    assert search(admin_client, "0")[0] == ids[1]


def test_a_song_without_description_is_still_found(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 3)
    analyzer.bring_text_half()
    analyzer.bring_text_half(WORDS)
    for index, fit in enumerate([1.0, 0.1, 0.0]):
        analyzer.store(IDS[index], fit, 1 - fit)
    for index, fit in ((1, 1.0), (2, 0.0)):
        analyzer.store(IDS[index], fit, 1 - fit, model=WORDS)
    assert search(admin_client, "0")[0] == ids[0]


def test_similar(admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings) -> None:
    ids = songs(admin_client, settings, 4)
    for audio_id, axes in zip(IDS, [(1, 0), (0.2, 1), (1, 0.1)], strict=False):
        analyzer.store(audio_id, *axes)
    answer = admin_client.get(f"/api/tracks/{ids[0]}/similar").json()
    # Neither the song itself nor the one nobody analyzed.
    assert [track["id"] for track in answer["items"]] == [ids[2], ids[1]]


def test_a_crash_of_the_text_half_is_only_an_error(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 2)
    analyzer.store(IDS[0], 1)
    analyzer.store(IDS[1], 0, 1)
    analyzer.bring_text_half()
    assert code(admin_client.get("/api/search/sound?q=crash")) == (503, "sound_search_failed")
    assert search(admin_client, "1")[0] == ids[1]


def test_waiting_searches_do_not_take_all_threads(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings
) -> None:
    ids = songs(admin_client, settings, 1)
    analyzer.store(IDS[0], 1)
    analyzer.bring_text_half()
    encoder = app_of(admin_client).state.text_encoder
    with encoder._lock, ThreadPoolExecutor(MAX_WAITING) as others:  # As if the models were loading.
        waiting = [others.submit(encoder.encode, "0", [LISTEN]) for _ in range(MAX_WAITING)]
        while encoder._places._value:
            time.sleep(0.01)
        assert code(admin_client.get("/api/search/sound?q=0")) == (503, "sound_search_failed")
        encoder._lock.release()
        assert all(LISTEN.key in future.result(10) for future in waiting)
        encoder._lock.acquire()
    assert search(admin_client, "0") == ids


def test_the_text_half_ends_when_nobody_searches(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = songs(admin_client, settings, 1)
    analyzer.store(IDS[0], 1)
    analyzer.bring_text_half()
    encoder = app_of(admin_client).state.text_encoder
    encoder.idle_s = 0.05
    stopped = Event()
    stop = encoder.stop

    def stop_on_idle() -> None:
        # The idle timer can fire while the HTTP response is still being assembled.
        process = encoder._process
        stop()
        if process is not None and process.poll() is not None:
            stopped.set()

    monkeypatch.setattr(encoder, "stop", stop_on_idle)
    assert encoder._process is None
    assert search(admin_client, "0") == ids
    assert stopped.wait(5)
    assert encoder._process is None


def test_model_files_arrive_completely(analyzer: FakeAnalyzer, settings: Settings) -> None:
    url = f"/api/analyzer/models/{LISTEN.key}/text.onnx"
    wrong = analyzer.http.put(url, params={"sha256": "0" * 64}, content=b"half")
    assert code(wrong) == (400, "bad_request")
    assert not sound.model_file(settings, LISTEN.key, "text.onnx").exists()
    other = f"/api/analyzer/models/{LISTEN.key}/evil.py"
    assert analyzer.http.put(other, params={"sha256": "0" * 64}, content=b"x").status_code == 422
    unknown = analyzer.http.put(
        "/api/analyzer/models/..%2F..%2Fx/text.onnx", params={"sha256": "0" * 64}, content=b"x"
    )
    assert unknown.status_code in (404, 409)


def test_analyzer_revoked_during_model_upload(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def revoke_during_checksum(path: Path) -> str:
        with db_session(admin_client) as db:
            db.delete(db.get(Analyzer, analyzer.id))
            db.commit()
        return hashlib.sha256(path.read_bytes()).hexdigest()

    monkeypatch.setattr("homejam.api.analyzer._sha256", revoke_during_checksum)
    digest = hashlib.sha256(b"model").hexdigest()
    url = f"/api/analyzer/models/{LISTEN.key}/text.onnx"
    response = analyzer.http.put(url, params={"sha256": digest}, content=b"model")
    assert code(response) == (401, "invalid_analyzer_token")
    assert not sound.model_file(settings, LISTEN.key, "text.onnx").exists()
    assert list((settings.data_dir / "tmp").iterdir()) == []


def test_old_model_stays_until_the_new_one_is_done(
    admin_client: TestClient, analyzer: FakeAnalyzer, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = songs(admin_client, settings, 3)
    analyzer.bring_text_half()
    for index, audio_id in enumerate(IDS[:3]):
        analyzer.store(audio_id, *np.eye(3)[index].tolist())
    new = SoundModel("new-1", "sound", 4)
    monkeypatch.setattr(sound, "MODELS", (new, WORDS))
    monkeypatch.setattr("homejam.api.analyzer.MODELS", (new, WORDS))
    hub = app_of(admin_client).state.sound
    hub.changed()

    assert analyzer.work(model=new) == [IDS[2], IDS[1], IDS[0]]
    analyzer.store(IDS[2], 1, model=new)
    analyzer.store(IDS[1], 0, 1, model=new)
    for _ in range(3):
        body = {"audio_id": IDS[0], "model": new.key}
        assert analyzer.http.post("/api/analyzer/failures", json=body).status_code == 204
    # Everything is analyzed, but nobody could type a search yet.
    assert analyzer.work(model=new) == []
    assert search(admin_client, "0")[0] == ids[0]
    with db_session(admin_client) as db:
        assert [model.key for model in hub.active(db)] == [LISTEN.key]

    analyzer.bring_text_half(new)
    with db_session(admin_client) as db:
        assert [model.key for model in hub.active(db)] == [new.key]
    assert stored(admin_client) == 0
    assert not sound.has_text_half(settings, LISTEN.key)


def test_search_texts_are_not_logged() -> None:
    arguments = ("127.0.0.1:5", "GET", "/api/search/sound?q=secret%20wish", "1.1", 200)
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, "", 0, '%s "%s %s HTTP/%s" %d', arguments, None
    )
    assert WithoutQuery().filter(record)
    assert record.getMessage() == '127.0.0.1:5 "GET /api/search/sound HTTP/1.1" 200'
