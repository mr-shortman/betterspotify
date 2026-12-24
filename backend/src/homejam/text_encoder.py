"""Turns search texts into vectors, in a process of its own (`text_worker.py`).

The models need up to 2 GB and some seconds to load. As a process they start with the first search, give all
memory back after a while without one, compute with low priority next to the music, and cannot take the
server down with them, for example on a processor that lacks an instruction."""

from __future__ import annotations

import base64
import json
import logging
import os
import subprocess
import sys
import threading
from collections import OrderedDict
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Any

import numpy as np

from homejam.config import Settings
from homejam.errors import AppError
from homejam.sound import MODEL_FILES, SoundModel, Vector, model_file

logger = logging.getLogger(__name__)

# onnxruntime reports to Microsoft unless this is there before it is loaded; its function for the same is too
# late. Nothing about a search leaves the server.
NO_TELEMETRY = {"ORT_DISABLE_TELEMETRY": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "HF_HUB_OFFLINE": "1"}
IDLE_S = 600
ANSWER_TIMEOUT_S = 60
# Paging, reloading and switching back ask the same again. Only in memory.
REMEMBERED = 50
# Requests that wait keep a thread of the server busy, and the music needs those as well.
MAX_WAITING = 5


class TextEncoder:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        # One search after the other.
        self._lock = threading.Lock()
        self._places = threading.BoundedSemaphore(MAX_WAITING)
        self._process: subprocess.Popen[str] | None = None
        self._models: tuple[str, ...] = ()
        self._idle: threading.Timer | None = None
        self._known: OrderedDict[tuple[str, str], Vector] = OrderedDict()
        self.idle_s: float = IDLE_S
        self.command = [sys.executable, "-m", "homejam.text_worker"]

    def encode(self, text: str, models: Sequence[SoundModel]) -> dict[str, Vector]:
        """A search text as a vector for each model."""
        keys = tuple(model.key for model in models)
        with self._place():
            return self._encode(text, models, keys)

    def encode_document(self, text: str, model: SoundModel) -> Vector:
        """A description of a song as a vector, like the analyzer makes it from its own."""
        with self._place(), self._lock:
            vector = self._ask({"text": text, "document": True}, [model])[model.key]
            self._restart_timer()
            return vector

    @contextmanager
    def _place(self) -> Iterator[None]:
        if not self._places.acquire(blocking=False):
            raise AppError(503, "sound_search_failed", "Too many searches at once")
        try:
            yield
        finally:
            self._places.release()

    def _encode(self, text: str, models: Sequence[SoundModel], keys: tuple[str, ...]) -> dict[str, Vector]:
        with self._lock:
            if any((key, text) not in self._known for key in keys):
                for key, vector in self._ask({"text": text}, models).items():
                    self._known[key, text] = vector
                while len(self._known) > REMEMBERED * max(1, len(keys)):
                    self._known.popitem(last=False)
            self._restart_timer()
            return {key: self._known[key, text] for key in keys}

    def _ask(self, request: dict[str, Any], models: Sequence[SoundModel]) -> dict[str, Vector]:
        keys = tuple(model.key for model in models)
        # A description needs only one of the models that a search has loaded.
        if self._process is None or self._process.poll() is not None or not set(keys) <= set(self._models):
            self._end()
            self._start(models, keys)
        assert self._process is not None
        assert self._process.stdin is not None and self._process.stdout is not None
        # A worker that hangs is killed, which ends the waiting below.
        watchdog = threading.Timer(ANSWER_TIMEOUT_S, self._process.kill)
        watchdog.start()
        try:
            self._process.stdin.write(json.dumps(request | {"models": keys}) + "\n")
            self._process.stdin.flush()
            line = self._process.stdout.readline()
            answer: dict[str, str] = json.loads(line)["vectors"]
            return {key: np.frombuffer(base64.b64decode(answer[key]), dtype="<f4") for key in keys}
        except (OSError, ValueError, KeyError) as exc:
            code = self._process.poll()
            self._end()
            logger.error("The text half of the sound search failed", extra={"exit_code": code})
            raise AppError(503, "sound_search_failed", "The sound search does not work right now") from exc
        finally:
            watchdog.cancel()

    def _start(self, models: Sequence[SoundModel], keys: tuple[str, ...]) -> None:
        config: list[dict[str, Any]] = [
            {
                "key": model.key,
                "prompt": model.prompt,
                "files": [str(model_file(self._settings, model.key, name)) for name in MODEL_FILES],
            }
            for model in models
        ]
        self._process = subprocess.Popen(
            [*self.command, json.dumps(config)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            env={**os.environ, **NO_TELEMETRY},
        )
        self._models = keys

    def _restart_timer(self) -> None:
        if self._idle is not None:
            self._idle.cancel()
        self._idle = threading.Timer(self.idle_s, self.stop)
        self._idle.daemon = True
        self._idle.start()

    def _end(self) -> None:
        process, self._process = self._process, None
        if process is not None:
            process.kill()
            process.communicate()

    def stop(self) -> None:
        """Give the memory back; the next search starts again."""
        with self._lock:
            if self._idle is not None:
                self._idle.cancel()
                self._idle = None
            self._known.clear()
            self._end()
