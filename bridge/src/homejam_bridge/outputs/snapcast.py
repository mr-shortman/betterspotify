"""Snapcast (snapserver). A speaker in a group plays in the whole group.

Every speaker that plays gets a stream of its own on snapserver, so any number of them can play different
music at the same time. Streams exist only while needed; afterwards the group gets its former one back.
"""

from __future__ import annotations

import asyncio
import json
import logging
import socket
from contextlib import suppress
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

from homejam_bridge.config import SNAPSERVER_BUFFER_MS
from homejam_bridge.outputs.base import FINAL, Media, Output, OutputError, Snapshot, Status
from homejam_bridge.outputs.mixer import remember, source_of
from homejam_bridge.outputs.pcm import SAMPLE_FORMAT, PcmStream

logger = logging.getLogger(__name__)

STREAM_PREFIX = "Homejam "
CONNECT_TIMEOUT_S = 10
RETRY_S = 5
REPLY_TIMEOUT_S = 5
# The status contains every speaker and stream in one line.
MAX_LINE_BYTES = 4 * 1024 * 1024
# After the last track the group goes back to its own stream; the next track comes much sooner than this.
IDLE_RELEASE_S = 30.0


@dataclass(frozen=True)
class Client:
    id: str
    name: str
    connected: bool
    percent: int
    muted: bool


@dataclass(frozen=True)
class Group:
    id: str
    muted: bool
    stream_id: str
    clients: tuple[Client, ...]

    def active(self) -> list[Client]:
        """The speakers the volume is about: connected and not muted, unless all of them are muted."""
        connected = [client for client in self.clients if client.connected] or list(self.clients)
        return [client for client in connected if not client.muted] or connected

    @property
    def volume(self) -> float:
        clients = self.active()
        if self.muted or all(client.muted for client in clients):
            return 0.0
        return sum(client.percent for client in clients) / len(clients) / 100


def scaled(percents: list[int], target: float) -> list[int]:
    """New volumes with the average `target`; quiet speakers stay quieter than loud ones."""
    average = sum(percents) / len(percents)
    if target < average:
        return [round(percent * target / average) for percent in percents]
    if average >= 100:
        return percents
    return [round(percent + (100 - percent) * (target - average) / (100 - average)) for percent in percents]


def _parse_group(data: dict[str, Any]) -> Group:
    clients = tuple(
        Client(
            id=client["id"],
            name=client["config"]["name"] or client["host"]["name"] or client["id"],
            connected=client["connected"],
            percent=client["config"]["volume"]["percent"],
            muted=client["config"]["volume"]["muted"],
        )
        for client in data["clients"]
    )
    return Group(data["id"], data["muted"], data["stream_id"], clients)


class Snapserver:
    """Connection to the control port of snapserver. It is opened again whenever it breaks.

    `buffer_ms` is the `buffer` in its configuration, which it does not tell.
    """

    def __init__(self, host: str, port: int, buffer_ms: int = SNAPSERVER_BUFFER_MS) -> None:
        self.buffer_ms = buffer_ms
        self.groups: list[Group] = []
        # Name of every stream with its address (`host:port`, empty for other kinds).
        self.streams: dict[str, str] = {}
        # The own address as snapserver sees it.
        self.address = ""
        # Something is different on snapserver, or the connection came or went.
        self.changed = asyncio.Event()
        self._host = host
        self._port = port
        self._task: asyncio.Task[None] | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._replies: dict[int, asyncio.Future[Any]] = {}
        self._next_id = 0
        # Changes of streams, so that two speakers of one group do not undo each other's.
        self._lock = asyncio.Lock()
        self._own: set[str] = set()
        # What a group played before it got one of the own streams.
        self._previous: dict[str, str] = {}

    # --- connection -----------------------------------------------------------------------------------

    @property
    def connected(self) -> bool:
        return self._writer is not None

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name="snapserver")

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task

    async def _run(self) -> None:
        complained = False
        while True:
            try:
                await self._listen()
                complained = False
            except (OSError, ValueError) as error:
                if not complained:
                    logger.warning("No connection to snapserver: %s", error or type(error).__name__)
                complained = True
            await asyncio.sleep(RETRY_S)

    async def _listen(self) -> None:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(self._host, self._port, family=socket.AF_INET, limit=MAX_LINE_BYTES),
            CONNECT_TIMEOUT_S,
        )
        logger.info("Connected to snapserver")
        self.address = writer.get_extra_info("sockname")[0]
        self._writer = writer
        self.changed.set()
        try:
            while line := await reader.readline():
                message = json.loads(line)
                if "id" not in message:
                    self.changed.set()
                    continue
                reply = self._replies.pop(message["id"], None)
                if reply is not None and not reply.done():
                    reply.set_result(message)
            logger.warning("snapserver closed the connection")
        finally:
            self._writer = None
            writer.close()
            for reply in self._replies.values():
                if not reply.done():
                    reply.set_exception(OutputError("snapserver closed the connection"))
            self._replies.clear()
            self.changed.set()

    async def call(self, method: str, **params: Any) -> Any:
        writer = self._writer
        if writer is None:
            raise OutputError("no connection to snapserver")
        self._next_id += 1
        request_id = self._next_id
        reply = asyncio.get_running_loop().create_future()
        self._replies[request_id] = reply
        request = {"id": request_id, "jsonrpc": "2.0", "method": method, "params": params}
        try:
            writer.write(json.dumps(request).encode() + b"\r\n")
            await writer.drain()
            message = await asyncio.wait_for(reply, REPLY_TIMEOUT_S)
        except (OSError, TimeoutError) as error:
            # Ends `_listen`, which connects again.
            writer.close()
            raise OutputError("snapserver does not answer") from error
        finally:
            self._replies.pop(request_id, None)
        if "error" in message:
            detail = message["error"]
            raise OutputError(f"snapserver: {method}: {detail.get('data') or detail.get('message')}")
        return message["result"]

    # --- state ----------------------------------------------------------------------------------------

    async def refresh(self) -> None:
        status = (await self.call("Server.GetStatus"))["server"]
        try:
            self.groups = [_parse_group(group) for group in status["groups"]]
            self.streams = {stream["id"]: stream["uri"].get("host", "") for stream in status["streams"]}
        except (KeyError, TypeError) as error:
            raise OutputError(f"unknown answer of snapserver: {error!r}") from error

    def group_of(self, client_id: str) -> Group:
        for group in self.groups:
            if any(client.id == client_id for client in group.clients):
                return group
        raise OutputError("snapserver does not know the speaker any more")

    # --- streams --------------------------------------------------------------------------------------

    async def attach(self, client_id: str, name: str, address: str, stream_id: str | None) -> str:
        """Let the group of the speaker play the audio at `address`; returns the name of the stream."""
        async with self._lock:
            await self.refresh()
            group = self.group_of(client_id)
            if stream_id is None or stream_id not in self.streams:
                stream_id = self._free_name(name)
                query = f"name={quote(stream_id, safe='')}&mode=client&sampleformat={SAMPLE_FORMAT}"
                await self.call("Stream.AddStream", streamUri=f"tcp://{address}?{query}")
                self._own.add(stream_id)
            if group.stream_id != stream_id:
                if group.stream_id not in self._own:
                    self._previous[group.id] = group.stream_id
                await self.call("Group.SetStream", id=group.id, stream_id=stream_id)
            await self.refresh()
            return stream_id

    def _free_name(self, name: str) -> str:
        wanted = stream_id = f"{STREAM_PREFIX}{name}"
        number = 2
        while stream_id in self.streams:
            stream_id = f"{wanted} {number}"
            number += 1
        return stream_id

    async def detach(self, stream_id: str) -> None:
        """Remove an own stream."""
        async with self._lock:
            self._own.discard(stream_id)
            await self.refresh()
            await self._remove(stream_id)
            await self.refresh()

    async def _remove(self, stream_id: str) -> None:
        if stream_id not in self.streams:
            return
        # snapserver would leave the groups on a stream that does not exist.
        others = [other for other in self.streams if not other.startswith(STREAM_PREFIX)]
        for group in self.groups:
            if group.stream_id != stream_id:
                continue
            previous = self._previous.pop(group.id, None)
            target = previous if previous in others else next(iter(others), None)
            if target is not None:
                await self.call("Group.SetStream", id=group.id, stream_id=target)
        await self.call("Stream.RemoveStream", id=stream_id)

    async def remove_leftovers(self) -> None:
        """Streams of this computer that nobody feeds, from a bridge that did not end properly."""
        async with self._lock:
            await self.refresh()
            for stream_id, address in list(self.streams.items()):
                ours = stream_id.startswith(STREAM_PREFIX) and address.partition(":")[0] == self.address
                if ours and stream_id not in self._own:
                    await self._remove(stream_id)
            await self.refresh()


class SnapcastOutput(Output):
    kind = "snapcast"
    follows = fades = True

    def __init__(self, server: Snapserver, client_id: str) -> None:
        super().__init__(f"snapcast:{client_id}", client_id, "Snapcast")
        self._server = server
        self._client_id = client_id
        self._client_name = client_id
        self._stream: PcmStream | None = None
        self._stream_id: str | None = None
        self._durations: dict[str, int | None] = {}
        self._idle: asyncio.TimerHandle | None = None
        self._releasing: set[asyncio.Task[None]] = set()
        self.update()

    def update(self) -> bool:
        """Take over the name from snapserver; returns whether it changed."""
        group = self._server.group_of(self._client_id)
        self._client_name = next(client.name for client in group.clients if client.id == self._client_id)
        others = sum(1 for client in group.clients if client.connected and client.id != self._client_id)
        before = self.name, self.is_group
        self.name = f"{self._client_name} + {others}" if others else self._client_name
        self.is_group = others > 0
        return before != (self.name, self.is_group)

    async def _attach(self, stream: PcmStream) -> None:
        self._stream_id = await self._server.attach(
            self._client_id, self._client_name, stream.address, self._stream_id
        )

    async def load(self, media: Media, position_ms: int) -> None:
        self._keep()
        if not self._server.connected:
            raise OutputError("no connection to snapserver")
        if self._stream is None:
            stream = PcmStream(lambda: self.wake(), self._server.buffer_ms)
            await stream.open(self._server.address)
            self._stream = stream
        self._durations = {media.secret: media.duration_ms}
        try:
            await self._attach(self._stream)
        except OutputError:
            self._release_later()
            raise
        await self._stream.load(source_of(media), position_ms)

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        stream = self._loaded()
        if media is not None:
            remember(self._durations, media.secret, media.duration_ms, stream.heard[0])
        await stream.set_next(source_of(media) if media is not None else None, fade_ms)

    def _loaded(self) -> PcmStream:
        if self._stream is None:
            raise OutputError("nothing is loaded")
        return self._stream

    async def play(self) -> None:
        await self._loaded().play()

    async def pause(self) -> None:
        await self._loaded().pause()

    async def seek(self, position_ms: int) -> None:
        await self._loaded().seek(position_ms)

    async def set_volume(self, volume: float) -> None:
        group = self._server.group_of(self._client_id)
        clients = group.active()
        levels = scaled([client.percent for client in clients], volume * 100)
        for client, percent in zip(clients, levels, strict=True):
            level = {"muted": client.muted and volume == 0, "percent": percent}
            await self._server.call("Client.SetVolume", id=client.id, volume=level)
        if group.muted and volume > 0:
            await self._server.call("Group.SetMute", id=group.id, mute=False)
        await self._server.refresh()

    async def stop(self) -> None:
        await self._release()

    async def close(self) -> None:
        await self._release()
        await asyncio.gather(*self._releasing)

    async def poll(self) -> Snapshot:
        if not self._server.connected:
            raise OutputError("no connection to snapserver")
        group = self._server.group_of(self._client_id)
        stream = self._stream
        if stream is None or stream.status is None:
            return Snapshot(None, volume=group.volume)
        if stream.status in FINAL:
            self._release_later()
        elif self._stream_id not in self._server.streams:
            # snapserver was started again and has forgotten the stream.
            await self._attach(stream)
        elif group.stream_id != self._stream_id:
            await self._release()
            return Snapshot(Status.TAKEN_OVER, volume=group.volume)
        secret, position_ms = stream.heard
        return Snapshot(stream.status, position_ms, self._durations.get(secret), group.volume, secret)

    # --- the stream on snapserver ---------------------------------------------------------------------

    def _keep(self) -> None:
        if self._idle is not None:
            self._idle.cancel()
            self._idle = None

    def _release_later(self) -> None:
        def start() -> None:
            task = asyncio.create_task(self._release())
            self._releasing.add(task)
            task.add_done_callback(self._releasing.discard)

        self._keep()
        self._idle = asyncio.get_running_loop().call_later(IDLE_RELEASE_S, start)

    async def _release(self) -> None:
        self._keep()
        stream, self._stream = self._stream, None
        stream_id, self._stream_id = self._stream_id, None
        if stream is None:
            return
        await stream.close()
        if stream_id is not None:
            try:
                await self._server.detach(stream_id)
            except OutputError as error:
                # `remove_leftovers` does it after the next connection.
                logger.info("Stream not removed: %s", error)
