"""One stream of raw audio for snapserver, sent at the speed of the music.

snapserver connects to the port of the stream. It would take many seconds of audio in advance, and a pause or
skip would be heard that much later, so the pace is kept here.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress

from homejam_bridge.outputs.base import OutputError, Status
from homejam_bridge.outputs.mixer import CHUNK_MS, SAMPLE_RATE, Mixer, Source, remember

logger = logging.getLogger(__name__)

# snapserver reads 20 ms (`CHUNK_MS`) at once. Only whole pieces are sent, so that samples stay in step.
SAMPLE_FORMAT = f"{SAMPLE_RATE}:16:2"
# How much is sent in advance, for short delays on this computer. A pause is heard that much later.
LEAD_S = 0.06


class PcmStream:
    """`changed` is called when the status changed without a call from outside.

    `buffer_ms` is the time from snapserver to the ear.
    """

    def __init__(self, changed: Callable[[], None], buffer_ms: int) -> None:
        self.status: Status | None = None
        self.address = ""
        self._changed = changed
        self._delay_ms = buffer_ms + round(LEAD_S * 1000)
        self._server: asyncio.Server | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._connected = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._mixer: Mixer | None = None
        self._sent_ms = 0
        # By key; the tracks that can be heard or come next.
        self._sources: dict[str, Source] = {}
        self._next: tuple[Source, int] | None = None
        # Track and position while nothing is sent.
        self._resting: tuple[str, int] = ("", 0)
        # Time at which the audio sent so far ends. Belongs to the connection, not to the track.
        self._lasts_until = 0.0

    # --- connection -----------------------------------------------------------------------------------

    async def open(self, host: str) -> None:
        """Listen on a free port of the own address `host`."""
        try:
            self._server = await asyncio.start_server(self._accept, host, 0)
        except OSError as error:
            raise OutputError(f"no port for the audio: {error}") from error
        self.address = f"{host}:{self._server.sockets[0].getsockname()[1]}"

    async def _accept(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if self._writer is not None:
            self._writer.close()
        self._writer = writer
        self._lasts_until = 0.0
        self._connected.set()
        with suppress(OSError):
            # snapserver never sends anything; this ends with the connection.
            while await reader.read(1024):
                pass
        self._disconnected(writer)

    def _disconnected(self, writer: asyncio.StreamWriter) -> None:
        writer.close()
        if self._writer is writer:
            self._writer = None
            self._connected.clear()

    async def close(self) -> None:
        await self._halt()
        self.status = None
        if self._server is not None:
            self._server.close()
        if self._writer is not None:
            self._disconnected(self._writer)

    # --- playing --------------------------------------------------------------------------------------

    @property
    def heard(self) -> tuple[str, int]:
        """Key and position of the track that can be heard now. After a pause everything that was sent is
        still played."""
        if self._mixer is None:
            return self._resting
        delay_ms = self._delay_ms if self.status is Status.PLAYING else 0
        return self._mixer.at(max(0, self._sent_ms - delay_ms))

    async def load(self, source: Source, position_ms: int) -> None:
        self._sources = {source.key: source}
        self._next = None
        await self._start(source.key, position_ms)

    async def set_next(self, source: Source | None, fade_ms: int) -> None:
        self._next = (source, fade_ms) if source is not None else None
        if source is not None:
            remember(self._sources, source.key, source, self.heard[0])
        if self._mixer is not None:
            await self._mixer.set_next(source, fade_ms)

    async def play(self) -> None:
        if self.status is Status.PAUSED:
            await self._start(*self.heard)

    async def pause(self) -> None:
        if self.status in (Status.LOADING, Status.PLAYING):
            self.status = Status.PAUSED
            await self._halt()

    async def seek(self, position_ms: int) -> None:
        key = self.heard[0]
        if self.status is Status.PAUSED:
            self._resting = key, position_ms
        else:
            await self._start(key, position_ms)

    async def _start(self, key: str, position_ms: int) -> None:
        await self._halt()
        self._resting = key, position_ms
        self.status = Status.LOADING
        self._mixer = mixer = Mixer(self._sources[key], position_ms)
        self._sent_ms = 0
        if self._next is not None and self._next[0].key != key:
            await mixer.set_next(*self._next)
        self._task = asyncio.create_task(self._run(mixer))

    async def _halt(self) -> None:
        """What was sent is still heard, so the position is the one behind it."""
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        mixer, self._mixer = self._mixer, None
        if mixer is not None:
            self._resting = mixer.at(self._sent_ms)
            await mixer.close()

    async def _run(self, mixer: Mixer) -> None:
        while (chunk := await mixer.read()) is not None:
            await self._send(chunk)
        self._sent_ms = mixer.read_ms
        self.status = Status.ERROR if mixer.failed else Status.ENDED
        self._changed()

    async def _send(self, chunk: bytes) -> None:
        clock = asyncio.get_running_loop().time
        while True:
            await self._connected.wait()
            writer = self._writer
            if writer is None:
                continue
            early = self._lasts_until - LEAD_S - clock()
            if early > 0:
                await asyncio.sleep(early)
            try:
                writer.write(chunk)
                self._lasts_until = max(self._lasts_until, clock()) + CHUNK_MS / 1000
                self._sent_ms += CHUNK_MS
                await writer.drain()
            except OSError:
                self._disconnected(writer)
            break
        if self.status is Status.LOADING:
            self.status = Status.PLAYING
            self._changed()
