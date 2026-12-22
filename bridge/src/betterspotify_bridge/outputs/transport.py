"""Shared by Sonos and DLNA: both are UPnP renderers whose state has to be asked for."""

from __future__ import annotations

from html import escape

from betterspotify_bridge.outputs.base import Media, Status

# A renderer that stops this close to the end has finished the track; positions are only polled.
END_TOLERANCE_MS = 5000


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
    """Turns the polled states of one loaded track into a `Status`."""

    def __init__(self, media: Media, position_ms: int) -> None:
        self._secret = media.secret
        self.duration_ms = media.duration_ms
        self.position_ms = position_ms
        self.started = False
        # The renderer stopped in the middle: it can only go on by loading the track again.
        self.interrupted = False

    def update(self, state: str, uri: str | None, position_ms: int | None) -> Status:
        if uri and self._secret not in uri:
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
