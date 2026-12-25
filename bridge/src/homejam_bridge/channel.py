"""One output as the server sees it: runs its commands in order and reports what it does."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import suppress
from typing import Any

from homejam_bridge.audio import AudioServer
from homejam_bridge.outputs.base import FINAL, Media, Output, OutputError, Snapshot, Status

logger = logging.getLogger(__name__)

REPORT_INTERVAL_S = 5.0
# How often the volume of an output without a track is looked at.
IDLE_POLL_S = 30.0
LOAD_TIMEOUT_S = 30.0
VOLUME_STEP = 0.005
FINAL_ATTEMPTS = 3
# So many tracks named in advance are remembered: the output may begin one while the next is on its way to it.
KNOWN_NEXT = 8

Command = dict[str, Any]
Report = dict[str, Any]


class Channel:
    """`send_report` returns whether the server got the report. `clock` is an attribute tests replace."""

    def __init__(
        self, output: Output, audio: AudioServer, send_report: Callable[[Report], Awaitable[bool]]
    ) -> None:
        self.output = output
        self.clock: Callable[[], float] = time.monotonic
        self._audio = audio
        self._send_report = send_report
        self._commands: asyncio.Queue[Command] = asyncio.Queue()
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._media: Media | None = None
        self._play_id: str | None = None
        # What may follow by itself, the newest last, with its play id.
        self._following: list[tuple[Media, str]] = []
        # The last one and its crossfade, until the output plays and can be told.
        self._to_prepare: tuple[Media | None, int] | None = None
        self._loaded_at = 0.0
        self._last = Snapshot(None)
        self._reported_at = 0.0
        self._reported_volume: float | None = None

    @property
    def loaded(self) -> bool:
        return self._play_id is not None and self._last.status not in FINAL

    def start(self) -> None:
        loop = asyncio.get_running_loop()

        def wake() -> None:
            loop.call_soon_threadsafe(self._wake.set)

        self.output.wake = wake
        self._task = asyncio.create_task(self._run(), name=f"channel {self.output.name}")

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
        while not self._commands.empty():
            command = self._commands.get_nowait()
            if command["action"] == "resync":
                command["done"].set_result(None)
        self._release()
        with suppress(Exception):
            await self.output.close()

    def put(self, command: Command) -> None:
        self._commands.put_nowait(command)
        self._wake.set()

    async def resync(self) -> None:
        """Report the loaded track again after the connection was lost."""
        done = asyncio.get_running_loop().create_future()
        self.put({"action": "resync", "done": done})
        await done

    def stop_soon(self) -> None:
        self.put({"action": "stop", "play_id": self._play_id})

    # --- task -----------------------------------------------------------------------------------------

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            while not self._commands.empty():
                await self._handle(self._commands.get_nowait())
            await self._poll()
            timeout = self.output.poll_interval if self.loaded else IDLE_POLL_S
            with suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), timeout)

    async def _handle(self, command: Command) -> None:
        action = command["action"]
        try:
            if action == "resync":
                if self._play_id is not None:
                    if self.loaded:
                        await self._poll(force=True)
                    else:
                        await self._report(self._last)
            elif action == "load":
                await self._load(command)
            elif action == "next":
                # The output may have gone on already; then this is about a track that is over.
                await self._poll()
                if command["play_id"] == self._play_id and self.loaded:
                    self._follow(command)
                    await self._prepare()
            elif action == "volume":
                await self.output.set_volume(command["volume"])
            elif command.get("play_id") != self._play_id:
                logger.debug("%s: %s for another track ignored", self.output.name, action)
            elif action == "stop":
                self._release()
                await self.output.stop()
            elif not self.loaded:
                logger.debug("%s: %s without a track ignored", self.output.name, action)
            elif action == "play":
                await self.output.play()
            elif action == "pause":
                await self.output.pause()
            elif action == "seek":
                await self.output.seek(command["position_ms"])
        except Exception as error:
            level = logging.WARNING if isinstance(error, OutputError) else logging.ERROR
            logger.log(level, "%s: %s failed: %s", self.output.name, action, error, exc_info=level > 30)
            if action == "load":
                await self._finish(Snapshot(Status.ERROR))
        finally:
            if action == "resync":
                command["done"].set_result(None)

    async def _load(self, command: Command) -> None:
        self._release()
        self._media = self._media_of(command["track"])
        self._play_id = command["play_id"]
        self._last = Snapshot(Status.LOADING)
        self._loaded_at = self.clock()
        await self.output.load(self._media, command.get("position_ms") or 0)

    def _media_of(self, track: dict[str, Any]) -> Media:
        secret = self._audio.publish(track["id"], track["youtube_id"])
        return Media(
            audio=self._audio,
            secret=secret,
            track_id=track["id"],
            youtube_id=track["youtube_id"],
            title=track["title"],
            artist=track["artist"],
            album=track["album"],
            duration_ms=track["duration_ms"],
            gain_db=track["gain_db"],
        )

    def _follow(self, command: Command) -> None:
        following = command["following"]
        media = None
        if self._following:
            self._audio.retire(self._following[-1][0].secret)
        if following is not None:
            media = self._media_of(following["track"])
            self._following = [*self._following, (media, following["play_id"])][-KNOWN_NEXT:]
        self._to_prepare = media, command["fade_ms"]

    async def _prepare(self) -> None:
        """Speakers only take the next track while they play one."""
        if self._to_prepare is None or self._last.status not in (Status.PLAYING, Status.PAUSED):
            return
        (media, fade_ms), self._to_prepare = self._to_prepare, None
        try:
            await self.output.prepare(media, fade_ms)
        except OutputError as error:
            # Then it stops at the end, and the server loads the next one.
            logger.info("%s does not take the next track: %s", self.output.name, error)

    def _went_on(self, secret: str) -> None:
        """The output began another track by itself. When it is not the one it should, the server notices."""
        known = next((entry for entry in self._following if entry[0].secret == secret), None)
        if known is None:
            return
        if self._media is not None:
            self._audio.retire(self._media.secret)
        for media, _ in self._following:
            if media.secret != secret:
                self._audio.retire(media.secret)
        self._media, self._play_id = known
        self._following = []
        self._to_prepare = None

    def _release(self) -> None:
        for media in (self._media, *(media for media, _ in self._following)):
            if media is not None:
                self._audio.retire(media.secret)
        self._following = []
        self._to_prepare = None
        self._media = None
        self._play_id = None
        self._last = Snapshot(None)

    async def _poll(self, force: bool = False) -> None:
        if self._play_id is not None and not self.loaded:
            return
        try:
            snapshot = await self.output.poll()
        except OutputError as error:
            # Not reachable right now. The server gives up when this lasts too long.
            logger.info("%s does not answer: %s", self.output.name, error)
            snapshot = Snapshot(Status.LOADING if self._last.status is Status.LOADING else None)
            if snapshot.status is None:
                return
        except Exception:
            logger.exception("%s: reading the state failed", self.output.name)
            return
        if snapshot.volume is not None:
            self.output.volume = snapshot.volume
        if self._play_id is None:
            if self._volume_changed(snapshot.volume):
                await self._report(Snapshot(None, volume=snapshot.volume))
            return
        if snapshot.secret is not None and self._media is not None and snapshot.secret != self._media.secret:
            self._went_on(snapshot.secret)
            force = True
        if snapshot.status is None or snapshot.status is Status.LOADING:
            if self._last.status is Status.LOADING and self.clock() - self._loaded_at > LOAD_TIMEOUT_S:
                logger.warning("%s did not start within %s s", self.output.name, LOAD_TIMEOUT_S)
                await self._finish(Snapshot(Status.ERROR))
            return
        if snapshot.status in FINAL:
            await self._finish(snapshot)
            return
        due = snapshot.status is Status.PLAYING and self.clock() - self._reported_at >= REPORT_INTERVAL_S
        changed = snapshot.status is not self._last.status or self._volume_changed(snapshot.volume)
        jumped = abs(snapshot.position_ms - self._expected_ms()) > 2000
        if force or due or changed or jumped:
            self._last = snapshot
            await self._report(snapshot)
        await self._prepare()

    def _expected_ms(self) -> int:
        """Where the track should be according to the last report."""
        if self._last.status is not Status.PLAYING:
            return self._last.position_ms
        return self._last.position_ms + round((self.clock() - self._reported_at) * 1000)

    def _volume_changed(self, volume: float | None) -> bool:
        if volume is None:
            return False
        return self._reported_volume is None or abs(volume - self._reported_volume) > VOLUME_STEP

    async def _finish(self, snapshot: Snapshot) -> None:
        """Without this report the music stops here, so it is worth a few attempts."""
        self._last = snapshot
        for _ in range(FINAL_ATTEMPTS):
            if await self._report(snapshot):
                return
            await asyncio.sleep(1)

    async def _report(self, snapshot: Snapshot) -> bool:
        self._reported_at = self.clock()
        volume = snapshot.volume
        sent = await self._send_report(
            {
                "external_id": self.output.external_id,
                "play_id": self._play_id,
                "status": snapshot.status or Status.PAUSED,
                "position_ms": max(0, snapshot.position_ms),
                "duration_ms": snapshot.duration_ms,
                "volume": min(1.0, max(0.0, volume)) if volume is not None else None,
            }
        )
        if sent and volume is not None:
            self._reported_volume = volume
        return sent
