"""Chromecast and other Google Cast devices, also groups made in the Google Home app (PyChromecast)."""

from __future__ import annotations

import asyncio
import logging
import time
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

from homejam_bridge.outputs.base import Media, Output, OutputError, Snapshot, Status

logger = logging.getLogger(__name__)

T = TypeVar("T")
CONNECT_TIMEOUT_S = 15
# The receiver loads the next track this long before the end of the current one.
PRELOAD_S = 20
# Between two tracks of its queue the receiver may be idle for a moment.
CHANGE_WITHIN_S = 3


async def _call[T](function: Callable[[], T]) -> T:
    try:
        return await asyncio.to_thread(function)
    except (PyChromecastError, OSError) as error:
        raise OutputError(str(error) or type(error).__name__) from error


class CastOutput(Output, MediaStatusListener, CastStatusListener, ConnectionStatusListener):
    kind = "cast"
    follows = True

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
        # What the receiver goes on with, the item of its queue, and whether it still has to be told.
        self._following: Media | None = None
        # All of them by address: it may begin one while the next is on its way to it.
        self._told: dict[str, Media] = {}
        self._following_item: int | None = None
        self._untold = False
        self._finished_at: float | None = None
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
        self._media = media
        self._url = self._address(media)
        self._started = self._failed = self._paused = False
        self._position_ms = position_ms
        # A new track is a new queue.
        self._following = self._following_item = self._finished_at = None
        self._untold = False
        self._told = {}
        await _call(
            lambda: self._cast.media_controller.play_media(
                self._url,
                "audio/mp4",
                current_time=position_ms / 1000,
                stream_type=STREAM_TYPE_BUFFERED,
                metadata=self._metadata(media),
            )
        )

    def _address(self, media: Media) -> str:
        return media.m4a_url(self._cast.cast_info.host)

    def _metadata(self, media: Media) -> dict[str, Any]:
        metadata: dict[str, Any] = {
            "metadataType": METADATA_TYPE_MUSICTRACK,
            "title": media.title,
            "artist": media.artist,
            "images": [{"url": media.cover_url(self._cast.cast_info.host)}],
        }
        if media.album:
            metadata["albumName"] = media.album
        return metadata

    async def prepare(self, media: Media | None, fade_ms: int) -> None:
        self._untold = media is not None or self._following is not None
        self._following = media

    async def _tell_following(self) -> None:
        """PyChromecast itself can only add to the queue without loading in advance."""
        self._untold = False
        media, item = self._following, self._following_item
        self._following_item = None
        if item is not None:
            await self._send({"type": "QUEUE_REMOVE", "itemIds": [item]})
        if media is None:
            return
        url = self._address(media)
        self._told[url] = media
        info = {
            "contentId": url,
            "contentType": "audio/mp4",
            "streamType": STREAM_TYPE_BUFFERED,
            "metadata": self._metadata(media),
        }
        entry = {"media": info, "autoplay": True, "startTime": 0, "preloadTime": PRELOAD_S}

        def answered(_sent: bool, answer: dict[str, Any] | None) -> None:
            for status in (answer or {}).get("status") or []:
                for known in status.get("items") or []:
                    if known.get("media", {}).get("contentId") == url:
                        self._following_item = known.get("itemId")

        await self._send({"type": "QUEUE_INSERT", "items": [entry]}, answered)

    async def _send(self, message: dict[str, Any], answered: Callable[..., None] | None = None) -> None:
        controller = self._cast.media_controller
        message["mediaSessionId"] = controller.status.media_session_id
        try:
            await _call(
                lambda: controller.send_message(message, inc_session_id=True, callback_function=answered)
            )
        except OutputError as error:
            # Then it stops at the end, and the server loads the next track.
            logger.info("%s does not take the next track: %s", self.name, error)

    def _went_on(self) -> None:
        """The receiver began the next item of its queue."""
        url = self._cast.media_controller.status.content_id
        following = self._told.get(url or "")
        if following is None:
            return
        self._media, self._url, self._told = following, url, {}
        self._position_ms = 0
        self._following = self._following_item = self._finished_at = None
        self._untold = False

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
            following = self._following
            await self.load(self._media, self._position_ms)
            await self.prepare(following, 0)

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
        self._media = self._url = self._following = None
        self._told = {}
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
        self._went_on()
        result = self._status(status)
        if self._untold and result is Status.PLAYING:
            await self._tell_following()
        if result is Status.PLAYING or (result is Status.PAUSED and self._playable()):
            self._position_ms = round((status.adjusted_current_time or 0) * 1000)
        self._paused = result is Status.PAUSED
        duration = round(status.duration * 1000) if status.duration else None
        return Snapshot(
            result, self._position_ms, duration, volume, self._media.secret if self._media else None
        )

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
        if status.idle_reason == "FINISHED" and self._following is not None and not self._untold:
            now = time.monotonic()
            self._finished_at = self._finished_at or now
            if now - self._finished_at < CHANGE_WITHIN_S:
                return Status.PLAYING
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
