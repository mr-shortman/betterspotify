"""Chromecast and other Google Cast devices, also groups made in the Google Home app (PyChromecast)."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any, TypeVar
from uuid import UUID

import pychromecast
import zeroconf
from pychromecast.config import APP_BACKDROP, APP_MEDIA_RECEIVER
from pychromecast.controllers.media import (
    MEDIA_PLAYER_STATE_BUFFERING,
    MEDIA_PLAYER_STATE_PAUSED,
    MEDIA_PLAYER_STATE_PLAYING,
    METADATA_TYPE_MUSICTRACK,
    STREAM_TYPE_BUFFERED,
    MediaStatus,
    MediaStatusListener,
)
from pychromecast.controllers.receiver import CastStatus, CastStatusListener
from pychromecast.discovery import CastBrowser, SimpleCastListener
from pychromecast.error import PyChromecastError
from pychromecast.models import CastInfo
from pychromecast.socket_client import (
    CONNECTION_STATUS_CONNECTED,
    ConnectionStatus,
    ConnectionStatusListener,
)

from betterspotify_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status

logger = logging.getLogger(__name__)

T = TypeVar("T")
CONNECT_TIMEOUT_S = 15


async def _call[T](function: Callable[[], T]) -> T:
    try:
        return await asyncio.to_thread(function)
    except (PyChromecastError, OSError) as error:
        raise OutputError(str(error) or type(error).__name__) from error


class CastOutput(Output, MediaStatusListener, CastStatusListener, ConnectionStatusListener):
    kind = "cast"

    def __init__(self, cast: Any) -> None:
        info = cast.cast_info
        Output.__init__(
            self,
            str(info.uuid),
            info.friendly_name or info.host,
            info.model_name,
            is_group=info.cast_type == "group",
        )
        self._cast = cast
        self._connected = False
        self._media: Media | None = None
        self._url: str | None = None
        self._started = False
        self._failed = False
        self._paused = False
        self._position_ms = 0
        cast.register_status_listener(self)
        cast.register_connection_listener(self)
        cast.media_controller.register_status_listener(self)

    # --- callbacks from the threads of the library ------------------------------------------------------

    def new_cast_status(self, status: CastStatus) -> None:
        self.wake()

    def new_media_status(self, status: MediaStatus) -> None:
        self.wake()

    def load_media_failed(self, queue_item_id: int, error_code: int) -> None:
        logger.warning("%s could not play the track, code %s", self.name, error_code)
        self._failed = True
        self.wake()

    def new_connection_status(self, status: ConnectionStatus) -> None:
        self._connected = status.status == CONNECTION_STATUS_CONNECTED
        self.wake()

    # --- output -------------------------------------------------------------------------------------------

    def connect(self) -> None:
        self._cast.wait(timeout=CONNECT_TIMEOUT_S)

    async def close(self) -> None:
        await _call(lambda: self._cast.disconnect(timeout=5))

    async def load(self, media: Media, position_ms: int) -> None:
        speaker: str = self._cast.cast_info.host
        self._media = media
        self._url = media.m4a_url(speaker)
        self._started = self._failed = self._paused = False
        self._position_ms = position_ms
        metadata: dict[str, Any] = {
            "metadataType": METADATA_TYPE_MUSICTRACK,
            "title": media.title,
            "artist": media.artist,
            "images": [{"url": media.cover_url(speaker)}],
        }
        if media.album:
            metadata["albumName"] = media.album
        await _call(
            lambda: self._cast.media_controller.play_media(
                self._url,
                "audio/mp4",
                current_time=position_ms / 1000,
                stream_type=STREAM_TYPE_BUFFERED,
                metadata=metadata,
            )
        )

    def _has_track(self) -> bool:
        return self._cast.media_controller.status.content_id == self._url and self._url is not None

    def _playable(self) -> bool:
        """The receiver still holds the track; it closes itself after a longer pause."""
        state = self._cast.media_controller.status.player_state
        return self._has_track() and state in (
            MEDIA_PLAYER_STATE_PLAYING,
            MEDIA_PLAYER_STATE_BUFFERING,
            MEDIA_PLAYER_STATE_PAUSED,
        )

    async def play(self) -> None:
        if self._playable() or self._media is None:
            await _call(lambda: self._cast.media_controller.play())
        else:
            await self.load(self._media, self._position_ms)

    async def pause(self) -> None:
        await _call(lambda: self._cast.media_controller.pause())

    async def seek(self, position_ms: int) -> None:
        self._position_ms = position_ms
        if not self._playable():
            return
        paused = self._cast.media_controller.status.player_state == MEDIA_PLAYER_STATE_PAUSED

        def jump() -> None:
            # Seeking starts a paused track.
            self._cast.media_controller.seek(position_ms / 1000)
            if paused:
                self._cast.media_controller.pause()

        await _call(jump)

    async def set_volume(self, volume: float) -> None:
        await _call(lambda: self._cast.set_volume(volume))

    async def stop(self) -> None:
        self._media = self._url = None
        # Never close the app of somebody else.
        if self._cast.app_id == APP_MEDIA_RECEIVER:
            await _call(lambda: self._cast.quit_app())

    async def poll(self) -> Snapshot:
        if not self._connected:
            raise OutputError("no connection")
        status = self._cast.media_controller.status
        volume = self._cast.status.volume_level if self._cast.status is not None else None
        if self._url is None:
            return Snapshot(None, volume=volume)
        result = self._status(status)
        if result is Status.PLAYING or (result is Status.PAUSED and self._playable()):
            self._position_ms = round((status.adjusted_current_time or 0) * 1000)
        self._paused = result is Status.PAUSED
        duration = round(status.duration * 1000) if status.duration else None
        return Snapshot(result, self._position_ms, duration, volume)

    def _status(self, status: MediaStatus) -> Status:
        if self._failed:
            return Status.ERROR
        if not self._has_track():
            if not self._started:
                return Status.LOADING
            # The receiver closed after a long pause; "play" loads the track again.
            if self._paused and self._cast.app_id in (None, APP_BACKDROP, APP_MEDIA_RECEIVER):
                return Status.PAUSED
            return Status.TAKEN_OVER
        if status.player_state == MEDIA_PLAYER_STATE_PLAYING:
            self._started = True
            return Status.PLAYING
        if status.player_state == MEDIA_PLAYER_STATE_PAUSED:
            self._started = True
            return Status.PAUSED
        if status.player_state == MEDIA_PLAYER_STATE_BUFFERING:
            return Status.PLAYING if self._started else Status.LOADING
        reasons = {
            "FINISHED": Status.ENDED,
            "ERROR": Status.ERROR,
            "INTERRUPTED": Status.TAKEN_OVER,
            # Stopped in the Google Home app.
            "CANCELLED": Status.PAUSED,
        }
        return reasons.get(status.idle_reason or "", Status.PAUSED if self._paused else Status.LOADING)


class CastDiscovery:
    """Finds devices for as long as it runs; `found` and `lost` are called in the event loop."""

    def __init__(self, found: Callable[[CastOutput], None], lost: Callable[[str], None]) -> None:
        self._found = found
        self._lost = lost
        self._zeroconf = zeroconf.Zeroconf()
        self._casts: dict[UUID, asyncio.Task[None]] = {}
        loop = asyncio.get_running_loop()

        def added(uuid: UUID, _service: str) -> None:
            loop.call_soon_threadsafe(self._added, uuid)

        def removed(uuid: UUID, _service: str, _info: CastInfo) -> None:
            loop.call_soon_threadsafe(self._removed, uuid)

        self._browser = CastBrowser(SimpleCastListener(added, removed), self._zeroconf)

    def start(self) -> None:
        self._browser.start_discovery()

    def stop(self) -> None:
        self._browser.stop_discovery()

    def _added(self, uuid: UUID) -> None:
        if uuid not in self._casts:
            self._casts[uuid] = asyncio.create_task(self._connect(uuid))

    def _removed(self, uuid: UUID) -> None:
        task = self._casts.pop(uuid, None)
        if task is not None:
            task.cancel()
            self._lost(str(uuid))

    async def _connect(self, uuid: UUID) -> None:
        """Try until the device answers: many only announce themselves while they start."""
        while (info := self._browser.devices.get(uuid)) is not None:
            cast = pychromecast.get_chromecast_from_cast_info(info, self._zeroconf, timeout=10, retry_wait=10)
            output = CastOutput(cast)
            try:
                await _call(output.connect)
            except OutputError as error:
                logger.info("%s does not answer: %s", output.name, error)
                await output.close()
                await asyncio.sleep(30)
                continue
            self._found(output)
            return
