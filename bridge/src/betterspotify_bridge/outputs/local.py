"""Local output: mpv on the sound card of the bridge, controlled through its JSON IPC socket."""

from __future__ import annotations

import asyncio
import json
import logging
import tempfile
from contextlib import suppress
from pathlib import Path
from typing import Any

from betterspotify_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status

logger = logging.getLogger(__name__)

START_TIMEOUT_S = 10
REPLY_TIMEOUT_S = 5


class LocalOutput(Output):
    kind = "local"

    def __init__(self, name: str, device: str) -> None:
        super().__init__("local", name, "mpv")
        self._device = device
        self._directory = tempfile.TemporaryDirectory(prefix="betterspotify-bridge-")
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
            if reason == "eof":
                self._result = Status.ENDED
            elif reason == "error":
                logger.warning("mpv could not play the track: %s", message.get("file_error"))
                self._result = Status.ERROR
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
        await self._shut_down()
        self._directory.cleanup()

    # --- output ---------------------------------------------------------------------------------------

    async def load(self, media: Media, position_ms: int) -> None:
        await self._ensure_running()
        gain = min(media.gain_db or 0.0, 0.0)
        await self._command("set_property", "af", f"lavfi=[volume={gain:.2f}dB]" if gain < 0 else "")
        await self._command("set_property", "start", str(position_ms / 1000))
        await self._command("set_property", "pause", False)
        await self._command("loadfile", media.m4a_url(None), "replace")

    async def play(self) -> None:
        await self._command("set_property", "pause", False)

    async def pause(self) -> None:
        await self._command("set_property", "pause", True)

    async def seek(self, position_ms: int) -> None:
        await self._command("seek", position_ms / 1000, "absolute")

    async def set_volume(self, volume: float) -> None:
        self._last_volume = volume
        await self._ensure_running()
        await self._command("set_property", "volume", volume * 100)

    async def stop(self) -> None:
        await self._command("stop")

    async def poll(self) -> Snapshot:
        await self._ensure_running()
        volume = await self._property("volume")
        level = volume / 100 if volume is not None else None
        if self._result is not None:
            return Snapshot(self._result, volume=level)
        if not self._started:
            return Snapshot(Status.LOADING, volume=level)
        paused = await self._property("pause")
        position = await self._property("time-pos")
        duration = await self._property("duration")
        return Snapshot(
            Status.PAUSED if paused else Status.PLAYING,
            position_ms=round((position or 0) * 1000),
            duration_ms=round(duration * 1000) if duration else None,
            volume=level,
        )
