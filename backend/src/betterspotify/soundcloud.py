"""Parse and normalize SoundCloud track links."""

import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlsplit

from betterspotify.youtube_url import UrlError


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
