"""Connection to the server: receives commands, reports states and publishes the list of outputs."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from typing import Any

import httpx

from betterspotify_bridge.audio import AudioServer
from betterspotify_bridge.channel import Channel, Report
from betterspotify_bridge.config import Config
from betterspotify_bridge.outputs.base import Output

logger = logging.getLogger(__name__)

RETRY_S = (1, 2, 4, 8)
# A wrong token does not get better by asking often.
REFUSED_RETRY_S = 60
# The server sends a ping every 15 s.
SILENCE_S = 40
# The server has given up on the outputs by then (SPEC §5.2 "lost").
STOP_AFTER_S = 45
OUTPUTS_DELAY_S = 0.5
RESYNC_TIMEOUT_S = 5


class Refused(Exception):
    """The server does not accept the token."""


class Bridge:
    """`clock` is an attribute tests replace; `transport` replaces the network in tests."""

    def __init__(
        self, config: Config, audio: AudioServer, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.clock: Callable[[], float] = time.monotonic
        self.channels: dict[str, Channel] = {}
        self.connected = False
        self._audio = audio
        self._offline_since = self.clock()
        self._stopped = False
        self._outputs_changed = asyncio.Event()
        self._http = httpx.AsyncClient(
            base_url=config.server_url,
            headers={"Authorization": f"Bearer {config.token}"},
            timeout=httpx.Timeout(10),
            transport=transport,
        )

    # --- outputs --------------------------------------------------------------------------------------

    def add(self, output: Output) -> None:
        if output.external_id in self.channels:
            return
        logger.info("Found %s output %s", output.kind, output.name)
        channel = Channel(output, self._audio, self._send_report)
        self.channels[output.external_id] = channel
        channel.start()
        self.changed()

    async def remove(self, external_id: str) -> None:
        channel = self.channels.pop(external_id, None)
        if channel is None:
            return
        logger.info("Lost %s output %s", channel.output.kind, channel.output.name)
        self.changed()
        await channel.close()

    def changed(self) -> None:
        """An output came, went or has another name."""
        self._outputs_changed.set()

    # --- requests -------------------------------------------------------------------------------------

    async def _send_report(self, report: Report) -> bool:
        try:
            response = await self._http.post("/api/bridge/report", json=report)
            response.raise_for_status()
        except httpx.HTTPError as error:
            logger.info("Report not sent: %s", error)
            return False
        return True

    async def _put_outputs(self) -> None:
        outputs = [channel.output.describe() for channel in self.channels.values()]
        response = await self._http.put("/api/bridge/outputs", json=outputs)
        response.raise_for_status()

    async def _announce(self) -> None:
        """What still plays first, then the list, then every change of the list."""
        resyncs = [asyncio.create_task(channel.resync()) for channel in self.channels.values()]
        if resyncs:
            # A speaker that does not answer must not keep the others from the list.
            await asyncio.wait(resyncs, timeout=RESYNC_TIMEOUT_S)
        while True:
            self._outputs_changed.clear()
            try:
                await self._put_outputs()
            except httpx.HTTPError as error:
                logger.warning("The list of outputs was not accepted: %s", error)
                await asyncio.sleep(RETRY_S[-1])
                continue
            await self._outputs_changed.wait()
            await asyncio.sleep(OUTPUTS_DELAY_S)

    # --- connection -------------------------------------------------------------------------------------

    async def run(self) -> None:
        watchdog = asyncio.create_task(self._watch())
        try:
            attempt = 0
            while True:
                try:
                    await self._listen()
                    attempt = 0
                except Refused:
                    logger.error("The server refuses BRIDGE_TOKEN. Was the bridge deleted?")
                    await asyncio.sleep(REFUSED_RETRY_S)
                    continue
                except (httpx.HTTPError, httpx.InvalidURL) as error:
                    logger.warning("No connection to the server: %s", error or type(error).__name__)
                delay = RETRY_S[min(attempt, len(RETRY_S) - 1)]
                attempt += 1
                await asyncio.sleep(delay)
        finally:
            watchdog.cancel()
            await asyncio.gather(*(channel.close() for channel in self.channels.values()))
            await self._http.aclose()

    async def _listen(self) -> None:
        timeout = httpx.Timeout(10, read=SILENCE_S)
        announcing: asyncio.Task[None] | None = None
        try:
            async with self._http.stream("GET", "/api/bridge/events", timeout=timeout) as response:
                if response.status_code == 401:
                    raise Refused
                response.raise_for_status()
                async for event, data in sse_events(response.aiter_lines()):
                    if announcing is None:
                        # The first line says that the server knows the connection.
                        logger.info("Connected to the server")
                        self.connected = True
                        self._stopped = False
                        announcing = asyncio.create_task(self._announce())
                    if event == "command":
                        self._dispatch(json.loads(data))
        finally:
            if self.connected:
                self.connected = False
                self._offline_since = self.clock()
            if announcing is not None:
                announcing.cancel()

    def _dispatch(self, command: dict[str, Any]) -> None:
        channel = self.channels.get(command["external_id"])
        if channel is None:
            logger.warning("Command for an unknown output ignored")
            return
        channel.put(command)

    async def _watch(self) -> None:
        while True:
            await asyncio.sleep(1)
            self.stop_when_offline()

    def stop_when_offline(self) -> None:
        if self.connected or self._stopped or self.clock() - self._offline_since < STOP_AFTER_S:
            return
        self._stopped = True
        for channel in self.channels.values():
            if channel.loaded:
                logger.warning("No connection for %s s: %s stops", STOP_AFTER_S, channel.output.name)
                channel.stop_soon()


async def sse_events(lines: AsyncIterator[str]) -> AsyncIterator[tuple[str | None, str]]:
    """Events of a stream; comments come as an event without a name."""
    name: str | None = None
    data: list[str] = []
    async for line in lines:
        if line.startswith(":"):
            yield None, line[1:].strip()
        elif not line:
            if data:
                yield name or "message", "\n".join(data)
            name, data = None, []
        else:
            field, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if field == "event":
                name = value
            elif field == "data":
                data.append(value)
