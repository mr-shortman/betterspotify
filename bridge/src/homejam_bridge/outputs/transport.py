"""Shared by Sonos and DLNA: both are UPnP renderers whose state has to be asked for."""

from __future__ import annotations

from collections.abc import Sequence
from html import escape

from homejam_bridge.outputs.base import Media, Status

# A renderer that stops this close to the end has finished the track; positions are only polled.
END_TOLERANCE_MS = 5000
KNOWN_TRACKS = 5


def didl(media: Media, url: str, cover_url: str, mime: str) -> str:
    """Title, artist and cover for the display of the speaker and the app of its maker."""
    duration = f' duration="{clock_time(media.duration_ms)}"' if media.duration_ms else ""
    album = f"<upnp:album>{escape(media.album)}</upnp:album>" if media.album else ""
    return (
        '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"'
        ' xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"'
        ' xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">'
        f'<item id="{media.track_id}" parentID="-1" restricted="1">'
        f"<dc:title>{escape(media.title)}</dc:title>"
        f"<dc:creator>{escape(media.artist)}</dc:creator>"
        f"<upnp:artist>{escape(media.artist)}</upnp:artist>{album}"
        f"<upnp:albumArtURI>{escape(cover_url)}</upnp:albumArtURI>"
        "<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
        f'<res protocolInfo="http-get:*:{mime}:*"{duration}>{escape(url)}</res>'
        "</item></DIDL-Lite>"
    )


def clock_time(position_ms: int) -> str:
    seconds = position_ms // 1000
    return f"{seconds // 3600:02}:{seconds // 60 % 60:02}:{seconds % 60:02}"


def parse_clock_time(value: str | None) -> int | None:
    """`H:MM:SS` or `H:MM:SS.mmm` in milliseconds; renderers also answer NOT_IMPLEMENTED or nothing."""
    try:
        hours, minutes, seconds = (value or "").split(":")
        return round((int(hours) * 3600 + int(minutes) * 60 + float(seconds)) * 1000)
    except ValueError:
        return None


class TransportTracker:
    """Turns the polled states of the loaded track, and of the one that follows it, into a `Status`."""

    def __init__(self, media: Media, position_ms: int) -> None:
        self.media = media
        # What the renderer goes on with by itself.
        self.following: Media | None = None
        # Everything it was told; it may begin one while the next is on its way to it.
        self._told: list[Media] = []
        # It still has to be told.
        self.untold = False
        self.duration_ms = media.duration_ms
        self.position_ms = position_ms
        self.started = False
        # The renderer stopped in the middle: it can only go on by loading the track again.
        self.interrupted = False

    def follow(self, media: Media | None) -> None:
        self.untold = media is not None or self.following is not None
        self.following = media
        if media is not None:
            self._told = [*self._told, media][-KNOWN_TRACKS:]

    def goes_on_with(self, uris: Sequence[str | None]) -> Media | None:
        return next((media for media in self._told if any(uri and media.secret in uri for uri in uris)), None)

    def update(self, state: str, uris: Sequence[str | None], position_ms: int | None) -> Status:
        """`uris` are those of the current track; renderers differ in where they show it."""
        known = [uri for uri in uris if uri]
        following = self.goes_on_with(known)
        if following is not None:
            self.media, self.following, self._told = following, None, []
            self.untold = False
            self.duration_ms = self.media.duration_ms
            self.position_ms = 0
            self.started = True
            self.interrupted = False
        if known and not any(self.media.secret in uri for uri in known):
            return Status.TAKEN_OVER if self.started else Status.LOADING
        if state == "PLAYING":
            self.started = True
            self.interrupted = False
            self._moved(position_ms)
            return Status.PLAYING
        if state.startswith("PAUSED"):
            self.started = True
            self._moved(position_ms)
            return Status.PAUSED
        if not self.started:
            return Status.LOADING
        if state in ("STOPPED", "NO_MEDIA_PRESENT"):
            if self.interrupted:
                return Status.PAUSED
            if self.duration_ms is None or self.position_ms >= self.duration_ms - END_TOLERANCE_MS:
                return Status.ENDED
            self.interrupted = True
            return Status.PAUSED
        return Status.PLAYING

    def _moved(self, position_ms: int | None) -> None:
        if position_ms is not None:
            self.position_ms = position_ms
