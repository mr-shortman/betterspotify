"""One stream of raw audio for snapserver: ffmpeg decodes, this module sends at the speed of the music.

snapserver connects to the port of the stream. It would take many seconds of audio in advance, and a pause or
skip would be heard that much later, so the pace is kept here.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import suppress

from betterspotify_bridge.outputs.base import OutputError, Status

logger = logging.getLogger(__name__)

SAMPLE_RATE = 48_000
SAMPLE_FORMAT = f"{SAMPLE_RATE}:16:2"
BYTES_PER_MS = SAMPLE_RATE * 4 // 1000
# snapserver reads 20 ms at once. Only whole pieces are sent, so that samples never get out of step.
CHUNK_MS = 20
CHUNK_BYTES = CHUNK_MS * BYTES_PER_MS
# How much is sent in advance, for short delays on this computer. A pause is heard that much later.
LEAD_S = 0.06
# Decoded audio kept here for interruptions of the connection to the server; up to twice this much.
READ_AHEAD_BYTES = 10_000 * BYTES_PER_MS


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
        self._url = ""
        self._gain_db = 0.0
        self._start_ms = 0
        self._sent_ms = 0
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
    def position_ms(self) -> int:
        """What can be heard now. After a pause everything that was sent is still played."""
        if self.status is Status.PLAYING:
            return self._start_ms + max(0, self._sent_ms - self._delay_ms)
        return self._start_ms + self._sent_ms

    async def load(self, url: str, gain_db: float, position_ms: int) -> None:
        self._url = url
        self._gain_db = gain_db
        await self._start(position_ms)

    async def play(self) -> None:
        if self.status is Status.PAUSED:
            await self._start(self.position_ms)

    async def pause(self) -> None:
        if self.status in (Status.LOADING, Status.PLAYING):
            await self._halt()
            self.status = Status.PAUSED

    async def seek(self, position_ms: int) -> None:
        if self.status is Status.PAUSED:
            self._start_ms, self._sent_ms = position_ms, 0
        else:
            await self._start(position_ms)

    async def _start(self, position_ms: int) -> None:
        await self._halt()
        self._start_ms, self._sent_ms = position_ms, 0
        self.status = Status.LOADING
        self._task = asyncio.create_task(self._run(position_ms))

    async def _halt(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    def _command_line(self, position_ms: int) -> list[str]:
        volume = ["-af", f"volume={self._gain_db:.2f}dB"] if self._gain_db < 0 else []
        return [
            *("ffmpeg", "-v", "error", "-nostdin"),
            *("-reconnect", "1", "-reconnect_on_network_error", "1", "-reconnect_on_http_error", "5xx"),
            *("-reconnect_delay_max", "10"),
            *("-ss", str(position_ms / 1000), "-i", self._url, "-vn", *volume),
            *("-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-"),
        ]

    async def _run(self, position_ms: int) -> None:
        try:
            result = Status.ENDED if await self._send_track(position_ms) else Status.ERROR
        except OSError as error:
            logger.warning("ffmpeg could not be started: %s", error)
            result = Status.ERROR
        self.status = result
        self._changed()

    async def _send_track(self, position_ms: int) -> bool:
        process = await asyncio.create_subprocess_exec(
            *self._command_line(position_ms), stdout=asyncio.subprocess.PIPE, limit=READ_AHEAD_BYTES
        )
        assert process.stdout is not None
        try:
            ended = False
            while not ended:
                try:
                    chunk = await process.stdout.readexactly(CHUNK_BYTES)
                except asyncio.IncompleteReadError as error:
                    ended = True
                    if not error.partial:
                        break
                    chunk = error.partial.ljust(CHUNK_BYTES, b"\0")
                await self._send(chunk)
            return await process.wait() == 0
        finally:
            if process.returncode is None:
                with suppress(ProcessLookupError):
                    process.kill()
            # Reads what is left; the process does not count as ended before.
            await process.communicate()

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
