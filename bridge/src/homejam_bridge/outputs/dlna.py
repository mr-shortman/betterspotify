"""DLNA renderers (async-upnp-client). Best effort: their quality differs a lot."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from datetime import timedelta
from typing import Any
from urllib.parse import urlsplit

from async_upnp_client.aiohttp import AiohttpRequester
from async_upnp_client.client_factory import UpnpFactory
from async_upnp_client.exceptions import UpnpError
from async_upnp_client.profiles.dlna import DmrDevice
from async_upnp_client.search import async_search

from homejam_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status
from homejam_bridge.outputs.transport import TransportTracker, didl

logger = logging.getLogger(__name__)

SEARCH_TARGET = "urn:schemas-upnp-org:device:MediaRenderer:1"
_AAC_TYPES = ("audio/mp4", "*")


def plays_aac(protocol_info: Sequence[str]) -> bool:
    """Whether `GetProtocolInfo` lists audio/mp4: entries look like `http-get:*:audio/mp4:*`."""
    return any(entry.split(":")[2:3] == [kind] for entry in protocol_info for kind in _AAC_TYPES)


class DlnaOutput(Output):
    kind = "dlna"
    # One poll is up to eight requests, too much for many devices every second.
    poll_interval = 2.0

    def __init__(self, device: DmrDevice, aac: bool) -> None:
        super().__init__(device.udn, device.name, device.model_name)
        self._device = device
        self._speaker = urlsplit(device.profile_device.device_url).hostname or ""
        self._aac = aac
        self.follows = device.has_next_transport_uri
        self._tracker: TransportTracker | None = None
        # An MP3 conversion begins at this position of the track, and the device counts from 0.
        self._offset_ms = 0

    async def load(self, media: Media, position_ms: int) -> None:
        self._tracker = TransportTracker(media, position_ms)
        self._offset_ms = 0 if self._aac else position_ms
        url, metadata = self._address(media, position_ms)
        try:
            if self._device.can_stop:
                await self._device.async_stop()
            await self._device.async_set_transport_uri(url, media.title, metadata)
            await self._device.async_wait_for_can_play()
            await self._device.async_play()
            if self._aac and position_ms >= 1000:
                await self._seek_device(position_ms)
        except (UpnpError, TimeoutError) as error:
            raise OutputError(str(error) or type(error).__name__) from error

    def _address(self, media: Media, position_ms: int) -> tuple[str, str]:
        if self._aac:
            url, mime = media.m4a_url(self._speaker), "audio/mp4"
        else:
            url, mime = media.mp3_url(self._speaker, position_ms), "audio/mpeg"
        return url, didl(media, url, media.cover_url(self._speaker), mime)

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        if self._tracker is not None:
            self._tracker.follow(media)

    async def _tell_following(self, tracker: TransportTracker) -> None:
        tracker.untold = False
        media = tracker.following
        url, metadata = self._address(media, 0) if media is not None else ("", "")
        try:
            await self._run(
                self._device.async_set_next_transport_uri(url, media.title if media else "", metadata)
            )
        except OutputError as error:
            # Then it stops at the end, and the server loads the next track.
            logger.info("%s does not take the next track: %s", self.name, error)

    async def _reload(self, tracker: TransportTracker, position_ms: int) -> None:
        following = tracker.following
        await self.load(tracker.media, position_ms)
        await self.prepare(following, 0)

    async def _seek_device(self, position_ms: int) -> None:
        position = timedelta(seconds=position_ms // 1000)
        if self._device.has_seek_rel_time:
            await self._device.async_seek_rel_time(position)
        else:
            await self._device.async_seek_abs_time(position)

    async def play(self) -> None:
        tracker = self._tracker
        if tracker is not None and tracker.interrupted:
            await self._reload(tracker, tracker.position_ms)
            return
        await self._run(self._device.async_play())

    async def pause(self) -> None:
        if self._device.has_pause:
            await self._run(self._device.async_pause())
            return
        if self._tracker is not None:
            self._tracker.interrupted = True
        await self._run(self._device.async_stop())

    async def seek(self, position_ms: int) -> None:
        if self._tracker is None:
            return
        if not self._aac or self._tracker.interrupted:
            paused = self._tracker.interrupted or self._device.transport_state == "PAUSED_PLAYBACK"
            await self._reload(self._tracker, position_ms)
            if paused:
                await self.pause()
            return
        self._tracker.position_ms = position_ms
        await self._run(self._seek_device(position_ms))

    async def set_volume(self, volume: float) -> None:
        await self._run(self._device.async_set_volume_level(volume))

    async def stop(self) -> None:
        self._tracker = None
        await self._run(self._device.async_stop())

    async def poll(self) -> Snapshot:
        await self._run(self._device.async_update(do_ping=False))
        volume = self._device.volume_level if self._device.has_volume_level else None
        tracker = self._tracker
        if tracker is None:
            return Snapshot(None, volume=volume)
        position = self._device.media_position
        uris = [self._device.av_transport_uri, self._device.current_track_uri]
        if tracker.goes_on_with(uris) is not None:
            self._offset_ms = 0
        status = tracker.update(
            str(self._device.transport_state.value) if self._device.transport_state else "",
            uris,
            position * 1000 + self._offset_ms if position is not None else None,
        )
        if tracker.untold and status is Status.PLAYING:
            await self._tell_following(tracker)
        return Snapshot(status, tracker.position_ms, tracker.duration_ms, volume, tracker.media.secret)

    async def _run(self, call: Any) -> None:
        try:
            await call
        except (UpnpError, TimeoutError) as error:
            raise OutputError(str(error) or type(error).__name__) from error


class DlnaDiscovery:
    def __init__(self) -> None:
        self._factory = UpnpFactory(AiohttpRequester(timeout=10), non_strict=True)
        # Sonos speakers answer here as well; they have their own output.
        self._ignored: set[str] = set()

    async def search(self, known: dict[str, DlnaOutput]) -> dict[str, DlnaOutput]:
        locations: dict[str, str] = {}

        async def found(headers: Any) -> None:
            udn = str(headers.get("_udn") or str(headers.get("usn", "")).partition("::")[0])
            location = headers.get("location")
            if udn and location:
                locations[udn] = str(location)

        await async_search(found, timeout=4, search_target=SEARCH_TARGET)
        result: dict[str, DlnaOutput] = {}
        for udn, location in locations.items():
            if udn in known:
                result[udn] = known[udn]
            elif udn not in self._ignored:
                output = await self._create(udn, location)
                if output is not None:
                    result[udn] = output
        return result

    async def _create(self, udn: str, location: str) -> DlnaOutput | None:
        try:
            upnp_device = await self._factory.async_create_device(location)
            if "sonos" in upnp_device.manufacturer.lower():
                self._ignored.add(udn)
                return None
            device = DmrDevice(upnp_device, None)
            info = await device.async_get_protocol_info() if device.has_get_protocol_info else {"sink": []}
        except (UpnpError, TimeoutError) as error:
            logger.info("A DLNA device does not answer: %s", error)
            return None
        return DlnaOutput(device, plays_aac(info["sink"]))
