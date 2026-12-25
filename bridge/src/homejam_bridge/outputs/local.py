"""Local output: mpv on the sound card of the bridge, controlled through its JSON IPC socket.

mpv plays the one stream of `mixer.py`, because it cannot let two tracks overlap itself. The stream goes
through a named pipe: that holds only a third of a second, so what follows can still change until just before.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Any

from homejam_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status
from homejam_bridge.outputs.mixer import CHUNK_BYTES, SAMPLE_RATE, Mixer, remember, source_of

logger = logging.getLogger(__name__)

START_TIMEOUT_S = 10
REPLY_TIMEOUT_S = 5
# After a longer pause the track is loaded again: until then its connection to the server was idle.
FRESH_AFTER_S = 30


class LocalOutput(Output):
    kind = "local"
    follows = fades = True

    def __init__(self, name: str, device: str) -> None:
        super().__init__("local", name, "mpv")
        self._device = device
        self._directory = tempfile.TemporaryDirectory(prefix="homejam-bridge-")
        self._socket = Path(self._directory.name) / "mpv.sock"
        self._process: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[None] | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._replies: dict[int, asyncio.Future[Any]] = {}
        self._next_id = 0
        self._load_id: int | None = None
        self._started = False
        self._result: Status | None = None
        self._last_volume = 1.0
        self._media: dict[str, Media] = {}
        self._next: tuple[str, int] | None = None
        self._mixer: Mixer | None = None
        self._feeder: asyncio.Task[None] | None = None
        self._pipes = 0
        # What was heard last, for the time while mpv does not say it.
        self._heard: tuple[str, int] = ("", 0)
        self._paused_at: float | None = None

    # --- process --------------------------------------------------------------------------------------

    def command_line(self) -> list[str]:
        if self._device == "null":
            sound = ["--ao=null"]
        else:
            # A name with a slash is a complete mpv device, everything else one of ALSA.
            device = self._device if "/" in self._device else f"alsa/{self._device}"
            sound = [f"--audio-device={device}"]
        return [
            "mpv",
            "--idle=yes",
            "--no-config",
            "--no-terminal",
            "--video=no",
            "--audio-display=no",
            "--volume-max=100",
            "--demuxer=rawaudio",
            f"--demuxer-rawaudio-rate={SAMPLE_RATE}",
            "--demuxer-rawaudio-channels=2",
            "--demuxer-rawaudio-format=s16le",
            "--cache=no",
            f"--input-ipc-server={self._socket}",
            *sound,
        ]

    async def _ensure_running(self) -> None:
        if self._process is not None and self._process.returncode is None and self._writer is not None:
            return
        await self._shut_down()
        self._socket.unlink(missing_ok=True)
        try:
            self._process = await asyncio.create_subprocess_exec(*self.command_line())
        except OSError as error:
            raise OutputError(f"mpv could not be started: {error}") from error
        await self._connect()
        await self._command("set_property", "volume", self._last_volume * 100)

    async def _connect(self) -> None:
        deadline = asyncio.get_running_loop().time() + START_TIMEOUT_S
        while True:
            try:
                reader, self._writer = await asyncio.open_unix_connection(self._socket)
                break
            except OSError as error:
                ended = self._process is not None and self._process.returncode is not None
                if ended or asyncio.get_running_loop().time() > deadline:
                    raise OutputError("mpv does not answer") from error
                await asyncio.sleep(0.1)
        self._reader = asyncio.create_task(self._read(reader))

    async def _read(self, reader: asyncio.StreamReader) -> None:
        with suppress(ConnectionError):
            while line := await reader.readline():
                message = json.loads(line)
                if "event" in message:
                    self._handle_event(message)
                    continue
                if message.get("request_id") == self._load_id and message.get("error") == "success":
                    # Events of the track before arrive ahead of this reply, those of the new one right
                    # behind it, possibly before load() continues.
                    self._started = False
                    self._result = None
                reply = self._replies.pop(message.get("request_id", 0), None)
                if reply is not None and not reply.done():
                    reply.set_result(message)
        self._writer = None
        for reply in self._replies.values():
            if not reply.done():
                reply.set_exception(OutputError("mpv ended"))
        self._replies.clear()
        self.wake()

    def _handle_event(self, message: dict[str, Any]) -> None:
        if message["event"] == "playback-restart":
            self._started = True
        elif message["event"] == "end-file":
            reason = message.get("reason")
            if reason == "error" or (self._mixer is not None and self._mixer.failed):
                logger.warning("The track could not be played: %s", message.get("file_error"))
                self._result = Status.ERROR
            elif reason == "eof":
                self._result = Status.ENDED
        elif message["event"] != "property-change":
            return
        self.wake()

    async def _command(self, *command: Any) -> Any:
        if self._writer is None:
            raise OutputError("mpv is not running")
        self._next_id += 1
        reply = asyncio.get_running_loop().create_future()
        self._replies[self._next_id] = reply
        if command[0] == "loadfile":
            self._load_id = self._next_id
        try:
            line = json.dumps({"command": command, "request_id": self._next_id})
            self._writer.write(line.encode() + b"\n")
            await self._writer.drain()
            message = await asyncio.wait_for(reply, REPLY_TIMEOUT_S)
        except (ConnectionError, TimeoutError) as error:
            raise OutputError("mpv does not answer") from error
        finally:
            self._replies.pop(self._next_id, None)
        if message.get("error") != "success":
            raise OutputError(f"mpv: {command[0]} {command[1]}: {message.get('error')}")
        return message.get("data")

    async def _property(self, name: str) -> Any:
        """A property that mpv does not know at the moment is None."""
        try:
            return await self._command("get_property", name)
        except OutputError:
            if self._writer is None:
                raise
            return None

    async def _shut_down(self) -> None:
        if self._process is not None and self._process.returncode is None:
            self._process.terminate()
            try:
                await asyncio.wait_for(self._process.wait(), REPLY_TIMEOUT_S)
            except TimeoutError:
                self._process.kill()
                await self._process.wait()
        if self._reader is not None:
            self._reader.cancel()
            with suppress(asyncio.CancelledError):
                await self._reader
        if self._writer is not None:
            self._writer.close()
        self._process = self._reader = self._writer = None

    async def close(self) -> None:
        await self._halt()
        await self._shut_down()
        self._directory.cleanup()

    # --- the stream for mpv ---------------------------------------------------------------------------

    async def _start(self, secret: str, position_ms: int) -> None:
        await self._halt()
        await self._ensure_running()
        self._heard = secret, position_ms
        self._paused_at = None
        self._mixer = mixer = Mixer(source_of(self._media[secret]), position_ms)
        await self._tell_mixer()
        self._pipes += 1
        pipe = Path(self._directory.name) / f"{self._pipes}.pcm"
        os.mkfifo(pipe)
        await self._command("set_property", "pause", False)
        await self._command("loadfile", str(pipe), "replace")
        self._feeder = asyncio.create_task(self._feed(mixer, pipe))

    async def _tell_mixer(self) -> None:
        if self._mixer is None:
            return
        if self._next is None or self._next[0] == self._heard[0]:
            await self._mixer.set_next(None, 0)
            return
        secret, fade_ms = self._next
        await self._mixer.set_next(source_of(self._media[secret]), fade_ms)

    async def _feed(self, mixer: Mixer, pipe: Path) -> None:
        """Ends with the stream; mpv then plays what it still has and says that the file is over."""
        writer = _PipeWriter()
        try:
            await writer.open(pipe)
        finally:
            pipe.unlink()
        try:
            while not writer.closed and (chunk := await mixer.read()) is not None:
                await writer.write(chunk)
        finally:
            writer.close()

    async def _halt(self) -> None:
        feeder, self._feeder = self._feeder, None
        if feeder is not None:
            feeder.cancel()
            with suppress(asyncio.CancelledError):
                await feeder
        mixer, self._mixer = self._mixer, None
        if mixer is not None:
            await mixer.close()

    # --- output ---------------------------------------------------------------------------------------

    async def load(self, media: Media, position_ms: int) -> None:
        self._media = {media.secret: media}
        self._next = None
        await self._start(media.secret, position_ms)

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        self._next = (media.secret, fade_ms) if media is not None else None
        if media is not None:
            remember(self._media, media.secret, media, self._heard[0])
        await self._tell_mixer()

    async def play(self) -> None:
        clock = asyncio.get_running_loop().time()
        if self._paused_at is not None and clock - self._paused_at > FRESH_AFTER_S:
            await self._start(*self._heard)
            return
        self._paused_at = None
        await self._command("set_property", "pause", False)

    async def pause(self) -> None:
        await self._command("set_property", "pause", True)
        self._paused_at = asyncio.get_running_loop().time()

    async def seek(self, position_ms: int) -> None:
        paused_at = self._paused_at
        if paused_at is not None:
            # "Play" begins there.
            self._heard = self._heard[0], position_ms
            self._paused_at = float("-inf")
            await self._halt()
            return
        await self._start(self._heard[0], position_ms)

    async def set_volume(self, volume: float) -> None:
        self._last_volume = volume
        await self._ensure_running()
        await self._command("set_property", "volume", volume * 100)

    async def stop(self) -> None:
        await self._halt()
        await self._command("stop")

    async def poll(self) -> Snapshot:
        await self._ensure_running()
        volume = await self._property("volume")
        level = volume / 100 if volume is not None else None
        if self._paused_at == float("-inf"):
            return self._snapshot(Status.PAUSED, level)
        if self._result is not None:
            if self._mixer is not None:
                self._heard = self._mixer.at(self._mixer.read_ms)
            return Snapshot(self._result, volume=level, secret=self._heard[0] or None)
        if not self._started:
            return Snapshot(Status.LOADING, volume=level)
        paused = await self._property("pause")
        position = await self._property("time-pos")
        if position is not None and self._mixer is not None:
            self._heard = self._mixer.at(round(position * 1000))
        return self._snapshot(Status.PAUSED if paused else Status.PLAYING, level)

    def _snapshot(self, status: Status, volume: float | None) -> Snapshot:
        secret, position_ms = self._heard
        media = self._media.get(secret)
        return Snapshot(status, position_ms, media.duration_ms if media else None, volume, secret or None)


class _PipeWriter(asyncio.BaseProtocol):
    """The writing end of a named pipe. `closed` as soon as mpv plays something else or has ended."""

    def __init__(self) -> None:
        self.closed = False
        self._transport: asyncio.WriteTransport | None = None
        self._writable = asyncio.Event()
        self._writable.set()

    async def open(self, pipe: Path) -> None:
        """Opening a pipe waits for its reader, which must not hold up the loop."""
        while True:
            try:
                end = os.open(pipe, os.O_WRONLY | os.O_NONBLOCK)
                break
            except OSError:
                await asyncio.sleep(0.01)
        loop = asyncio.get_running_loop()
        self._transport, _ = await loop.connect_write_pipe(lambda: self, os.fdopen(end, "wb", 0))
        self._transport.set_write_buffer_limits(high=CHUNK_BYTES)

    async def write(self, data: bytes) -> None:
        if self._transport is not None:
            self._transport.write(data)
        await self._writable.wait()

    def close(self) -> None:
        if self._transport is not None:
            self._transport.close()

    def pause_writing(self) -> None:
        self._writable.clear()

    def resume_writing(self) -> None:
        self._writable.set()

    def connection_lost(self, exc: Exception | None) -> None:
        self.closed = True
        self._writable.set()
