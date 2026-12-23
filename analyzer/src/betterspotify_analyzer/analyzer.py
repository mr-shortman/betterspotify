"""The loop: ask for songs, listen to them one after the other, bring the results."""

import contextlib
import logging
import os
import shutil
import tempfile
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import httpx

from betterspotify_analyzer.audio import AudioError
from betterspotify_analyzer.models import Listener, Models, NotEnoughMemory
from betterspotify_analyzer.server import Refused, Server, SongGone

logger = logging.getLogger(__name__)

# Few at a time: what is reserved here nobody else can do, and new songs come first with every request.
BATCH = 5
IDLE_S = 60
# Without a connection: 5 s, 10 s, 20 s, … up to 5 minutes.
FIRST_PAUSE_S = 5
LONGEST_PAUSE_S = 300
# How long a model waits after a problem, usually until another program leaves the graphics card.
MODEL_PAUSE_S = 300
# After this time without a song the memory goes back to the system.
UNLOAD_AFTER_S = 120


FOLDER = "betterspotify-analyzer-"


@contextmanager
def working_folder() -> Iterator[Path]:
    """Songs are only here while the analyzer listens to them."""
    with tempfile.TemporaryDirectory(prefix=f"{FOLDER}{os.getpid()}-") as folder:
        yield Path(folder)


def delete_leftovers() -> None:
    """What an analyzer that was killed could not delete itself."""
    for folder in Path(tempfile.gettempdir()).glob(f"{FOLDER}*"):
        pid = folder.name.removeprefix(FOLDER).partition("-")[0]
        # In a container every start has the same number.
        if pid.isdecimal() and (int(pid) == os.getpid() or not Path(f"/proc/{pid}").exists()):
            shutil.rmtree(folder, ignore_errors=True)


class Analyzer:
    def __init__(
        self,
        server: Server,
        models: Models,
        stop: threading.Event,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._server = server
        self._models = models
        self._stop = stop
        self._clock = clock
        self._listener: tuple[str, Listener] | None = None
        self._last_song = clock()
        self._blocked_until: dict[str, float] = {}
        self._pace = Pace(clock)

    def run(self) -> None:
        """Until `stop` is set. A lost connection, a sleeping computer or a restarted server only cost time:
        what was reserved comes back with the next request."""
        pause = FIRST_PAUSE_S
        try:
            while not self._stop.is_set():
                try:
                    busy = self.step()
                    pause = FIRST_PAUSE_S
                    if not busy:
                        self._rest()
                except Refused as error:
                    logger.error("%s Next try in %d minutes.", error, LONGEST_PAUSE_S // 60)
                    self._stop.wait(LONGEST_PAUSE_S)
                except httpx.HTTPError as error:
                    logger.warning("No connection to the server (%s). Next try in %d s.", _name(error), pause)
                    self._stop.wait(pause)
                    pause = min(pause * 2, LONGEST_PAUSE_S)
        finally:
            self._unload()

    def step(self) -> bool:
        """Text halves that are missing on the server and at most one batch of songs; False without work."""
        known = {model["key"]: model for model in self._server.models()}
        for key in self._models.keys:
            if key not in known:
                raise Refused("The server uses other models. Update the analyzer or the server.")
            if self._blocked_until.get(key, 0) > self._clock():
                continue
            try:
                if not known[key]["text_half"]:
                    self._bring_text_half(key)
                if self._batch(key):
                    # From the start again: a new song needs the first model first.
                    return True
            except NotEnoughMemory as error:
                self._block(key)
                logger.warning("%s Next try in %d minutes.", error, MODEL_PAUSE_S // 60)
            except (Refused, httpx.HTTPError):
                raise
            except Exception:
                # For example a download from Hugging Face that broke off. The other model may still work.
                self._block(key)
                logger.exception("%s does not work. Next try in %d minutes.", key, MODEL_PAUSE_S // 60)
        return False

    def _block(self, key: str) -> None:
        self._unload()
        self._blocked_until[key] = self._clock() + MODEL_PAUSE_S

    def _batch(self, key: str) -> bool:
        work = self._server.work(key, BATCH)
        for index, audio_id in enumerate(work.audio_ids):
            if self._stop.is_set():
                break
            started = self._clock()
            if self._song(key, audio_id):
                self._pace.add(key, self._clock() - started, work.remaining - index - 1)
            self._last_song = self._clock()
        return bool(work.audio_ids)

    def _song(self, key: str, audio_id: str) -> bool:
        listener = self._load(key)
        try:
            with working_folder() as folder:
                file = folder / "song.m4a"
                self._server.load(audio_id, file)
                result = listener.listen(file)
            self._server.store(audio_id, key, result)
            return True
        except SongGone:
            logger.info("A song was changed or deleted meanwhile")
        except (NotEnoughMemory, httpx.HTTPError):
            raise
        except Exception as error:
            # The id is enough to find the song on the server; whose song it is stays there.
            logger.warning(
                "Could not analyze %s: %s", audio_id, error, exc_info=not isinstance(error, AudioError)
            )
            with contextlib.suppress(SongGone):
                self._server.failed(audio_id, key)
        return False

    def _load(self, key: str) -> Listener:
        """One model at a time: together they do not fit on a graphics card with 12 GB."""
        if self._listener is None or self._listener[0] != key:
            self._unload()
            logger.info("Loading %s", key)
            self._listener = key, self._models.load(key)
        return self._listener[1]

    def _unload(self) -> None:
        if self._listener is not None:
            self._listener[1].close()
            self._listener = None

    def _bring_text_half(self, key: str) -> None:
        self._unload()
        logger.info("Making the part of %s that understands search texts, this takes some minutes", key)
        with working_folder() as folder:
            for file in self._models.make_text_half(key, folder):
                logger.info("Uploading %s (%d MB)", file.name, file.stat().st_size // 10**6)
                self._server.upload(key, file)

    def _rest(self) -> None:
        self._pace.finished()
        if self._listener is not None and self._clock() - self._last_song > UNLOAD_AFTER_S:
            logger.info("Nothing to do, giving the memory back")
            self._unload()
        self._stop.wait(IDLE_S)


class Pace:
    """Progress for the log: at most one line per minute, and one when everything is done."""

    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._times: dict[str, deque[float]] = {}
        self._last_line: float | None = None
        self._done = 0

    def add(self, key: str, seconds: float, remaining: int) -> None:
        times = self._times.setdefault(key, deque(maxlen=50))
        times.append(seconds)
        self._done += 1
        now = self._clock()
        if self._last_line is not None and now - self._last_line < 60:
            return
        self._last_line = now
        mean = sum(times) / len(times)
        logger.info(
            "%s: %d songs left, %.1f s per song, %s", key, remaining, mean, duration(mean * remaining)
        )

    def finished(self) -> None:
        if self._done:
            logger.info("All songs are analyzed. Waiting for new ones.")
        self._done = 0
        self._last_line = None


def duration(seconds: float) -> str:
    minutes = round(seconds / 60)
    if minutes < 1:
        return "less than a minute"
    return f"about {minutes} min" if minutes < 60 else f"about {minutes // 60} h {minutes % 60} min"


def _name(error: Exception) -> str:
    return type(error).__name__
