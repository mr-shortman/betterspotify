"""The loop with a server in memory and models that only pretend to listen."""

import hashlib
import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pytest

from betterspotify_analyzer import analyzer as module
from betterspotify_analyzer.analyzer import BATCH, Analyzer, duration
from betterspotify_analyzer.audio import AudioError
from betterspotify_analyzer.models import SOUND, WORDS, NotEnoughMemory, Result
from betterspotify_analyzer.server import Refused, Server


class FakeServer:
    """The protocol of `backend/src/betterspotify/api/analyzer.py`."""

    def __init__(self, songs: list[str]) -> None:
        self.songs = songs
        self.results: dict[tuple[str, str], dict[str, Any]] = {}
        self.failures: list[str] = []
        self.files: dict[tuple[str, str], bytes] = {}
        self.gone: set[str] = set()
        self.keys = [SOUND, WORDS]
        self.token = "bn_right"
        self.offline = 0
        self.refuse_results = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.offline:
            self.offline -= 1
            raise httpx.ConnectError("no route")
        if request.headers["authorization"] != f"Bearer {self.token}":
            return httpx.Response(401)
        path = request.url.path.removeprefix("/api/analyzer")
        if path == "/models":
            return httpx.Response(200, json=[self._model(key) for key in self.keys])
        if path == "/work":
            body = json.loads(request.content)
            left = [song for song in self.songs if (song, body["model"]) not in self.results]
            left = [song for song in left if self.failures.count(song) < 3 and song not in self.gone]
            return httpx.Response(200, json={"audio_ids": left[: body["limit"]], "remaining": len(left)})
        if path.startswith("/audio/"):
            song = path.removeprefix("/audio/")
            return httpx.Response(404) if song in self.gone else httpx.Response(200, content=song.encode())
        if path == "/results":
            body = json.loads(request.content)
            if self.refuse_results:
                return httpx.Response(422)
            self.results[body["audio_id"], body["model"]] = body
            return httpx.Response(204)
        if path == "/failures":
            self.failures.append(json.loads(request.content)["audio_id"])
            return httpx.Response(204)
        _, _, key, name = path.split("/")
        content = request.read()
        assert request.url.params["sha256"] == hashlib.sha256(content).hexdigest()
        self.files[key, name] = content
        return httpx.Response(204)

    def _model(self, key: str) -> dict[str, Any]:
        return {"key": key, "kind": "", "dimension": 2, "text_half": (key, "text.onnx") in self.files}

    def done(self, key: str) -> list[str]:
        return [song for song, model in self.results if model == key]


class FakeModels:
    def __init__(self, *keys: str) -> None:
        self.keys = keys or (SOUND, WORDS)
        self.loaded: list[str] = []
        self.open = 0
        self.errors: dict[str, Exception] = {}
        self.load_error: dict[str, Exception] = {}
        self.folders: list[Path] = []
        self.after_song = lambda: None

    def load(self, key: str) -> "FakeListener":
        if key in self.load_error:
            raise self.load_error.pop(key)
        assert self.open == 0, "two models at once"
        self.open = 1
        self.loaded.append(key)
        return FakeListener(self)

    def make_text_half(self, key: str, folder: Path) -> list[Path]:
        assert self.open == 0
        files = [folder / "text.onnx", folder / "tokenizer.json"]
        for file in files:
            file.write_bytes(key.encode())
        return files


class FakeListener:
    def __init__(self, models: FakeModels) -> None:
        self.models = models

    def listen(self, path: Path) -> Result:
        self.models.folders.append(path.parent)
        song = path.read_text()
        if song in self.models.errors:
            raise self.models.errors[song]
        self.models.after_song()
        return Result(np.array([1, 2], np.float32), f"about {song}")

    def close(self) -> None:
        self.models.open = 0


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class Setup:
    def __init__(self, count: int = 3, *keys: str) -> None:
        self.server = FakeServer([f"song{number}" for number in range(count)])
        self.models = FakeModels(*keys)
        self.stop = threading.Event()
        self.clock = Clock()
        self.start()

    def start(self) -> None:
        connection = Server("http://server", "bn_right", httpx.MockTransport(self.server))
        self.analyzer = Analyzer(connection, self.models, self.stop, self.clock)

    def run(self) -> None:
        while self.analyzer.step():
            pass


def test_everything_is_analyzed_and_nothing_stays_behind() -> None:
    setup = Setup(BATCH + 2)
    setup.run()
    assert setup.server.done(SOUND) == setup.server.songs
    assert setup.server.done(WORDS) == setup.server.songs
    assert setup.server.results["song0", WORDS] == {
        "audio_id": "song0",
        "model": WORDS,
        "vector": [1.0, 2.0],
        "description": "about song0",
    }
    # Both halves for search texts came first, and each model was loaded once.
    assert len(setup.server.files) == 4
    assert setup.models.loaded == [SOUND, WORDS]
    assert setup.models.folders and not any(folder.exists() for folder in setup.models.folders)


def test_new_songs_come_before_descriptions() -> None:
    setup = Setup(BATCH * 2)
    while len(setup.server.done(WORDS)) < BATCH:
        setup.analyzer.step()
    setup.server.songs.append("new")
    setup.analyzer.step()
    assert setup.server.done(SOUND)[-1] == "new"


def test_stop_in_the_middle_and_start_again() -> None:
    setup = Setup(3, SOUND)
    setup.models.after_song = setup.stop.set
    setup.analyzer.run()
    assert setup.server.done(SOUND) == ["song0"]
    assert setup.models.open == 0
    setup.stop.clear()
    setup.models.after_song = lambda: None
    setup.start()
    setup.run()
    assert setup.server.done(SOUND) == ["song0", "song1", "song2"]


def test_connection_comes_back(monkeypatch: pytest.MonkeyPatch) -> None:
    setup = Setup(1, SOUND)
    setup.server.offline = 8
    pauses: list[float] = []

    def wait(seconds: float) -> bool:
        pauses.append(seconds)
        if seconds == module.IDLE_S:
            setup.stop.set()
        return True

    monkeypatch.setattr(setup.stop, "wait", wait)
    setup.analyzer.run()
    assert pauses == [5, 10, 20, 40, 80, 160, 300, 300, module.IDLE_S]
    assert setup.server.done(SOUND) == ["song0"]


def test_wrong_token_and_other_versions() -> None:
    setup = Setup()
    setup.server.token = "bn_new"
    with pytest.raises(Refused, match="ANALYZER_TOKEN"):
        setup.analyzer.step()
    setup.server.token = "bn_right"
    setup.server.keys = ["next-model-2", WORDS]
    with pytest.raises(Refused, match="Update"):
        setup.analyzer.step()


def test_broken_songs_are_reported_three_times() -> None:
    setup = Setup(3, SOUND)
    setup.models.errors = {"song1": AudioError("broken"), "song2": RuntimeError("model")}
    setup.run()
    assert setup.server.done(SOUND) == ["song0"]
    assert sorted(setup.server.failures) == ["song1"] * 3 + ["song2"] * 3


def test_refused_results_count_as_failures() -> None:
    setup = Setup(1, SOUND)
    setup.server.refuse_results = True
    setup.run()
    assert setup.server.failures == ["song0"] * 3


def test_a_song_deleted_meanwhile_is_no_failure() -> None:
    setup = Setup(2, SOUND)
    work = Server.work

    def then_delete(self: Server, model: str, limit: int) -> Any:
        found = work(self, model, limit)
        setup.server.gone.add("song0")
        return found

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(Server, "work", then_delete)
        setup.run()
    assert setup.server.done(SOUND) == ["song1"]
    assert setup.server.failures == []


@pytest.mark.parametrize("when", ["loading", "listening"])
def test_a_full_graphics_card_only_delays_descriptions(when: str) -> None:
    setup = Setup(2)
    setup.analyzer.step()
    if when == "loading":
        setup.models.load_error[WORDS] = NotEnoughMemory("full")
    else:
        setup.models.errors["song0"] = NotEnoughMemory("full")
    assert setup.analyzer.step() is False
    assert setup.models.open == 0
    assert setup.server.failures == []
    # The other model still listens to new songs.
    setup.server.songs.append("new")
    assert setup.analyzer.step() is True
    assert setup.server.done(SOUND)[-1] == "new"
    setup.models.errors.clear()
    assert setup.analyzer.step() is False
    setup.clock.now += module.MODEL_PAUSE_S + 1
    setup.run()
    assert len(setup.server.done(WORDS)) == 3


def test_a_model_that_cannot_be_loaded_is_tried_again() -> None:
    setup = Setup(1, SOUND)
    setup.models.load_error[SOUND] = OSError("Hugging Face does not answer")
    assert setup.analyzer.step() is False
    assert setup.server.failures == []
    setup.clock.now += module.MODEL_PAUSE_S + 1
    setup.run()
    assert setup.server.done(SOUND) == ["song0"]


def test_memory_goes_back_when_idle() -> None:
    setup = Setup(1, SOUND)
    setup.run()
    setup.stop.set()
    setup.analyzer._rest()
    assert setup.models.open == 1
    setup.clock.now += module.UNLOAD_AFTER_S + 1
    setup.analyzer._rest()
    assert setup.models.open == 0


def test_no_audio_is_left_in_the_temporary_folder() -> None:
    before = set(Path(tempfile.gettempdir()).glob("betterspotify-*"))
    setup = Setup(2, SOUND)
    setup.models.errors = {"song1": RuntimeError("crash")}
    setup.run()
    assert set(Path(tempfile.gettempdir()).glob("betterspotify-*")) <= before


def test_leftovers_of_a_killed_analyzer_are_deleted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    for name in ("999999999-a", f"{os.getpid()}-b", "1-c"):
        (tmp_path / f"betterspotify-analyzer-{name}").mkdir()
    (tmp_path / "other").mkdir()
    module.delete_leftovers()
    # The first process of the computer still runs.
    assert {path.name for path in tmp_path.iterdir()} == {"betterspotify-analyzer-1-c", "other"}


def test_duration() -> None:
    assert [duration(s) for s in (10, 300, 8000)] == ["less than a minute", "about 5 min", "about 2 h 13 min"]
