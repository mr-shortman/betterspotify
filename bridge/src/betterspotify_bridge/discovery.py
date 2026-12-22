"""Finds the outputs and keeps the bridge informed about them."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import suppress

from betterspotify_bridge.bridge import Bridge
from betterspotify_bridge.outputs.base import Output, OutputError
from betterspotify_bridge.outputs.cast import CastDiscovery
from betterspotify_bridge.outputs.dlna import DlnaDiscovery
from betterspotify_bridge.outputs.snapcast import SnapcastOutput, Snapserver
from betterspotify_bridge.outputs.sonos import discover_sonos

logger = logging.getLogger(__name__)

SEARCH_INTERVAL_S = 60
# Search answers get lost; an output is gone when it is missing this many times in a row.
MISSES = 3
# snapserver tells changes itself; asking anyway finds connections that died silently.
SNAPCAST_CHECK_S = 10.0
# A speaker with bad reception or a restart of snapserver is not the end of the music.
SNAPCAST_GONE_S = 20.0


class Watch[OutputT: Output]:
    """Repeats a search and turns its results into added and removed outputs."""

    def __init__(
        self, bridge: Bridge, search: Callable[[dict[str, OutputT]], Awaitable[dict[str, OutputT]]]
    ) -> None:
        self._bridge = bridge
        self._search = search
        self._known: dict[str, OutputT] = {}
        self._misses: dict[str, int] = {}

    async def once(self) -> None:
        names = {key: (output.name, output.is_group) for key, output in self._known.items()}
        found = await self._search(dict(self._known))
        for key, output in found.items():
            self._misses[key] = 0
            if key not in self._known:
                self._known[key] = output
                self._bridge.add(output)
            elif names[key] != (output.name, output.is_group):
                self._bridge.changed()
        for key in list(self._known):
            if key in found:
                continue
            self._misses[key] += 1
            if self._misses[key] >= MISSES:
                del self._known[key]
                await self._bridge.remove(key)

    async def run(self) -> None:
        while True:
            try:
                await self.once()
            except (OutputError, OSError) as error:
                logger.warning("Search failed: %s", error)
            except Exception:
                logger.exception("Search failed")
            await asyncio.sleep(SEARCH_INTERVAL_S)


class SnapcastWatch:
    """Keeps the outputs equal to the speakers of snapserver. `clock` is an attribute tests replace."""

    def __init__(self, bridge: Bridge, server: Snapserver) -> None:
        self.clock: Callable[[], float] = time.monotonic
        self._bridge = bridge
        self._server = server
        self._known: dict[str, SnapcastOutput] = {}
        self._seen_at: dict[str, float] = {}
        self._was_connected = False

    async def once(self) -> None:
        self._server.changed.clear()
        connected: set[str] = set()
        if not self._server.connected:
            self._was_connected = False
        else:
            try:
                if self._was_connected:
                    await self._server.refresh()
                else:
                    await self._server.remove_leftovers()
                    self._was_connected = True
            except OutputError as error:
                logger.warning("Reading the speakers failed: %s", error)
            else:
                connected = self._update()
        now = self.clock()
        for client_id in list(self._known):
            if client_id in connected:
                self._seen_at[client_id] = now
            elif now - self._seen_at[client_id] >= SNAPCAST_GONE_S:
                output = self._known.pop(client_id)
                await self._bridge.remove(output.external_id)

    def _update(self) -> set[str]:
        clients = {client.id: client for group in self._server.groups for client in group.clients}
        for client_id, client in clients.items():
            output = self._known.get(client_id)
            if output is not None:
                if output.update():
                    self._bridge.changed()
                output.wake()
            elif client.connected:
                self._known[client_id] = output = SnapcastOutput(self._server, client_id)
                self._bridge.add(output)
        return {client_id for client_id, client in clients.items() if client.connected}

    async def run(self) -> None:
        while True:
            try:
                await self.once()
            except Exception:
                logger.exception("Reading the speakers failed")
            with suppress(TimeoutError):
                await asyncio.wait_for(self._server.changed.wait(), SNAPCAST_CHECK_S)


async def discover(bridge: Bridge, snapserver: Snapserver | None = None) -> None:
    """Search for Chromecast, Sonos and DLNA and follow snapserver until cancelled."""
    removals: set[asyncio.Task[None]] = set()

    def lost(external_id: str) -> None:
        task = asyncio.create_task(bridge.remove(external_id))
        removals.add(task)
        task.add_done_callback(removals.discard)

    cast = CastDiscovery(bridge.add, lost)
    cast.start()
    try:
        searches = [Watch(bridge, discover_sonos).run(), Watch(bridge, DlnaDiscovery().search).run()]
        if snapserver is not None:
            searches.append(SnapcastWatch(bridge, snapserver).run())
        await asyncio.gather(*searches)
    finally:
        await asyncio.to_thread(cast.stop)
