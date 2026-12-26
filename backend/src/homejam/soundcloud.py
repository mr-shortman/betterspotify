"""Parse and normalize SoundCloud track links."""

import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

from homejam.spotify import NoRedirect
from homejam.youtube_url import UrlError

_SHORT_LINK_RE = re.compile(r"(?:https?://)?on\.soundcloud\.com/([A-Za-z0-9_-]{1,40})/?(?:[?#]\S*)?", re.I)


@dataclass(frozen=True)
class SoundcloudRef:
    kind: Literal["track"]
    url: str


def parse_soundcloud_url(text: str) -> SoundcloudRef:
    stripped = text.strip()
    if not stripped or any(ch.isspace() for ch in stripped):
        raise UrlError("invalid_url", "Not a valid URL")
    if "://" not in stripped:
        stripped = "https://" + stripped
    try:
        parsed = urlsplit(stripped)
        host = (parsed.hostname or "").lower()
    except ValueError as exc:
        raise UrlError("invalid_url", "Not a valid URL") from exc
    if not host or "." not in host:
        raise UrlError("invalid_url", "Not a valid URL")
    host = host.removeprefix("www.").removeprefix("m.")
    if host != "soundcloud.com" or parsed.scheme not in ("https", "http"):
        raise UrlError("unsupported_url", "Unsupported URL")

    trimmed = parsed.path.strip("/")
    segments = trimmed.split("/") if trimmed else []
    if (
        len(segments) != 2
        or "sets" in segments
        or not all(re.fullmatch(r"[a-zA-Z0-9_-]+", s) for s in segments)
    ):
        raise UrlError("unsupported_url", "Unsupported URL")
    artist, slug = segments
    return SoundcloudRef(kind="track", url=f"https://soundcloud.com/{artist}/{slug}")


def parse_short_link(text: str) -> str | None:
    """The short link that the SoundCloud app shares, or None for every other text."""
    match = _SHORT_LINK_RE.fullmatch(text.strip())
    return f"https://on.soundcloud.com/{match.group(1)}" if match else None


def resolve_short_link(url: str) -> str | None:
    """Where a link of `parse_short_link` leads, or None when SoundCloud does not know it. Only this one
    address is asked; the target is not opened, it goes through `parse_soundcloud_url` like a pasted link."""
    opener = urllib.request.build_opener(NoRedirect)
    try:
        response = opener.open(urllib.request.Request(url), timeout=20)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        if response.status >= 500 or response.status == 429:
            raise OSError(f"SoundCloud answered with status {response.status}")
        location = response.headers.get("Location")
    return location if isinstance(location, str) else None
