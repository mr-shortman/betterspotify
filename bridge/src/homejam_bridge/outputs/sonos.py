"""Sonos rooms (soco). A room in a group plays in the whole group."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any, TypeVar

import requests
import soco
from soco.exceptions import SoCoException

from homejam_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status
from homejam_bridge.outputs.transport import TransportTracker, clock_time, didl, parse_clock_time

logger = logging.getLogger(__name__)

T = TypeVar("T")


async def _call[T](function: Callable[[], T]) -> T:
    try:
        return await asyncio.to_thread(function)
    except (SoCoException, requests.RequestException, OSError) as error:
        raise OutputError(str(error) or type(error).__name__) from error


def group_name(zone: Any) -> tuple[str, bool]:
    """The name of a room, with the number of other rooms of its group: "Kitchen + 2"."""
    group = zone.group
    others = sum(1 for member in group.members if member.is_visible) - 1 if group is not None else 0
    return (f"{zone.player_name} + {others}", True) if others > 0 else (zone.player_name, False)


class SonosOutput(Output):
    kind = "sonos"
    follows = True

    def __init__(self, zone: Any, name: str, model: str | None, is_group: bool) -> None:
        super().__init__(zone.uid, name, model, is_group)
        self._zone = zone
        self._tracker: TransportTracker | None = None

    def _coordinator(self) -> Any:
        group = self._zone.group
        return group.coordinator if group is not None and group.coordinator is not None else self._zone

    async def load(self, media: Media, position_ms: int) -> None:
        self._tracker = TransportTracker(media, position_ms)
        url, metadata = self._address(media)

        def start() -> None:
            coordinator = self._coordinator()
            coordinator.play_uri(url, meta=metadata, start=False)
            if position_ms < 1000:
                coordinator.play()
                return
            try:
                coordinator.seek(clock_time(position_ms))
                coordinator.play()
            except SoCoException:
                # Some models only seek in a track that plays.
                coordinator.play()
                coordinator.seek(clock_time(position_ms))

        await _call(start)

    def _address(self, media: Media) -> tuple[str, str]:
        speaker: str = self._zone.ip_address
        url = media.m4a_url(speaker)
        return url, didl(media, url, media.cover_url(speaker), "audio/mp4")

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        if self._tracker is not None:
            self._tracker.follow(media)

    async def _tell_following(self, tracker: TransportTracker) -> None:
        tracker.untold = False
        url, metadata = self._address(tracker.following) if tracker.following is not None else ("", "")
        arguments = [("InstanceID", 0), ("NextURI", url), ("NextURIMetaData", metadata)]
        try:
            await _call(lambda: self._coordinator().avTransport.SetNextAVTransportURI(arguments))
        except OutputError as error:
            # Then it stops at the end, and the server loads the next track.
            logger.info("%s does not take the next track: %s", self.name, error)

    async def play(self) -> None:
        tracker = self._tracker
        if tracker is not None and tracker.interrupted:
            following = tracker.following
            await self.load(tracker.media, tracker.position_ms)
            await self.prepare(following, 0)
            return
        await _call(lambda: self._coordinator().play())

    async def pause(self) -> None:
        await _call(lambda: self._coordinator().pause())

    async def seek(self, position_ms: int) -> None:
        if self._tracker is not None:
            self._tracker.position_ms = position_ms
        await _call(lambda: self._coordinator().seek(clock_time(position_ms)))

    async def set_volume(self, volume: float) -> None:
        level = round(volume * 100)

        def apply() -> None:
            if self._grouped():
                self._zone.group.volume = level
            else:
                self._zone.volume = level

        await _call(apply)

    def _grouped(self) -> bool:
        group = self._zone.group
        return group is not None and len(group.members) > 1

    async def stop(self) -> None:
        self._tracker = None
        await _call(lambda: self._coordinator().stop())

    async def poll(self) -> Snapshot:
        tracker = self._tracker

        def read() -> tuple[int, str, dict[str, str]]:
            level = self._zone.group.volume if self._grouped() else self._zone.volume
            if tracker is None:
                return level, "", {}
            coordinator = self._coordinator()
            state = coordinator.get_current_transport_info()["current_transport_state"]
            return level, state, coordinator.get_current_track_info()

        level, state, track = await _call(read)
        volume = level / 100
        if tracker is None:
            return Snapshot(None, volume=volume)
        status = tracker.update(state, [track.get("uri")], parse_clock_time(track.get("position")))
        if tracker.untold and status is Status.PLAYING:
            await self._tell_following(tracker)
        duration = parse_clock_time(track.get("duration")) or tracker.duration_ms
        return Snapshot(status, tracker.position_ms, duration, volume, tracker.media.secret)


async def discover_sonos(known: dict[str, SonosOutput]) -> dict[str, SonosOutput]:
    """All visible rooms; rooms already in `known` keep their object and get their current name."""

    def search() -> list[tuple[Any, str, str, bool, str | None]]:
        found = []
        for zone in soco.discover(timeout=5) or ():
            try:
                name, is_group = group_name(zone)
                model = None if zone.uid in known else zone.get_speaker_info().get("model_name")
            except (SoCoException, requests.RequestException, OSError) as error:
                logger.info("A Sonos room does not answer: %s", error)
                continue
            found.append((zone, zone.uid, name, is_group, model))
        return found

    result = {}
    for zone, uid, name, is_group, model in await _call(search):
        output = known.get(uid) or SonosOutput(zone, name, model, is_group)
        output.name, output.is_group = name, is_group
        result[uid] = output
    return result
