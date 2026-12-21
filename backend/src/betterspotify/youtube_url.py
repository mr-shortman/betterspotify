"""Parse and normalize YouTube links (SPEC §3.1)."""

import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import parse_qs, urlsplit

Kind = Literal["video", "playlist", "needs_choice"]

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
PLAYLIST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{10,64}$")
ALLOWED_HOSTS = frozenset({"youtube.com", "music.youtube.com", "youtu.be", "youtube-nocookie.com"})
VIDEO_PATH_PREFIXES = ("/shorts/", "/live/", "/embed/")
_YOUTUBE_URL_RE = re.compile(r"https?://\S*(?:youtube\.com|youtu\.be)\S*")


@dataclass(frozen=True)
class YoutubeRef:
    kind: Kind
    video_id: str | None = None
    playlist_id: str | None = None

    def canonical_url(self) -> str:
        if self.kind == "video":
            return f"https://www.youtube.com/watch?v={self.video_id}"
        if self.kind == "playlist":
            return f"https://www.youtube.com/playlist?list={self.playlist_id}"
        return f"https://www.youtube.com/watch?v={self.video_id}&list={self.playlist_id}"


class UrlError(Exception):
    def __init__(self, code: Literal["invalid_url", "unsupported_url"], message: str) -> None:
        super().__init__(message)
        self.code = code


def _video_ref(video_id: str, list_id: str | None) -> YoutubeRef:
    if list_id and not list_id.startswith("RD") and PLAYLIST_ID_RE.fullmatch(list_id):
        return YoutubeRef("needs_choice", video_id, list_id)
    return YoutubeRef("video", video_id, None)


def _query_param(query: dict[str, list[str]], name: str) -> str | None:
    values = query.get(name)
    return values[0] if values else None


def parse_youtube_url(text: str) -> YoutubeRef:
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
    if host not in ALLOWED_HOSTS:
        raise UrlError("unsupported_url", "Unsupported URL")

    query = parse_qs(parsed.query)
    list_id = _query_param(query, "list")

    if host == "youtu.be":
        parts = parsed.path.split("/")
        if len(parts) == 2 and parts[0] == "" and VIDEO_ID_RE.fullmatch(parts[1]):
            return _video_ref(parts[1], list_id)
        raise UrlError("unsupported_url", "Unsupported URL")

    if parsed.path == "/watch":
        video_id = _query_param(query, "v")
        if not video_id or not VIDEO_ID_RE.fullmatch(video_id):
            raise UrlError("unsupported_url", "Unsupported URL")
        return _video_ref(video_id, list_id)

    for prefix in VIDEO_PATH_PREFIXES:
        if parsed.path.startswith(prefix):
            video_id = parsed.path[len(prefix) :]
            if "/" not in video_id and VIDEO_ID_RE.fullmatch(video_id):
                return _video_ref(video_id, list_id)
            raise UrlError("unsupported_url", "Unsupported URL")

    if parsed.path == "/playlist":
        if list_id and not list_id.startswith("RD") and PLAYLIST_ID_RE.fullmatch(list_id):
            return YoutubeRef("playlist", None, list_id)
        raise UrlError("unsupported_url", "Unsupported URL")

    raise UrlError("unsupported_url", "Unsupported URL")


def find_youtube_url(text: str) -> str:
    """The first YouTube URL in free text, without trailing `.,)` (same rule as `extractYoutubeUrl` in
    the frontend); without one the stripped text, so `parse_youtube_url` decides."""
    match = _YOUTUBE_URL_RE.search(text)
    if match is None:
        return text.strip()
    return re.sub(r"[.,)]+$", "", match.group(0))


def resolve_mode(ref: YoutubeRef, mode: Literal["video", "playlist"] | None) -> YoutubeRef:
    if mode is None or ref.kind == mode:
        return ref
    if ref.kind == "needs_choice":
        if mode == "video":
            return YoutubeRef("video", ref.video_id, None)
        return YoutubeRef("playlist", None, ref.playlist_id)
    raise UrlError("unsupported_url", f"Cannot import a {ref.kind} as a {mode}")


def split_lines(text: str) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line and line not in seen:
            seen.add(line)
            result.append(line)
    return result
