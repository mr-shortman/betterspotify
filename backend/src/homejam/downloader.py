"""All YouTube access goes through the `Downloader` protocol: video metadata,
flat playlist metadata and the audio download with progress. yt-dlp errors become the download
codes of `DOWNLOAD_ERROR_CODES`. Tests use `tests.fakes.FakeDownloader` and never touch the network."""

import http.client
import logging
import random
import re
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import yt_dlp
from yt_dlp.extractor.soundcloud import SoundcloudSearchIE

from homejam.config import Settings
from homejam.soundcloud import parse_soundcloud_url, resolve_short_link
from homejam.youtube_url import PLAYLIST_ID_RE, VIDEO_ID_RE, UrlError
from homejam.ytmusic import WebYtMusicClient, YtmTrack, YtMusicClient, YtMusicError

logger = logging.getLogger(__name__)

DOWNLOAD_ERROR_CODES: tuple[str, ...] = (
    "video_private",
    "age_restricted",
    "geo_blocked",
    "video_unavailable",
    "members_only",
    "drm_protected",
    "live_stream",
    "bot_detected",
    "youtube_rate_limited",
    "network_error",
    "processing_failed",
    "too_large",
    "storage_full",
    "unknown_error",
)
TRANSIENT_CODES = frozenset({"network_error", "unknown_error"})
# YouTube wants nothing more from this server for a while, whatever the video.
BLOCK_CODES = frozenset({"bot_detected", "youtube_rate_limited"})

_IMAGE_EXTENSIONS = ("jpg", "jpeg", "webp", "png")
_AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio/best"
MAX_DOWNLOAD_BYTES = 1024**3
# So many downloads start without a pause after a rest, so that a radio soon has a few songs.
DOWNLOAD_BURST = 3
# This client gets addresses that work without the JavaScript challenge, which takes Deno many seconds on a
# small server, and it needs two requests per video instead of three. YouTube may close it any time, therefore
# the default clients of yt-dlp take over what it cannot load.
_FAST_CLIENT = {"youtube": {"player_client": ["visionos"], "skip": ["hls", "dash"]}}
_DEFAULT_CLIENTS_COST = 1.5
# Errors that other clients may not have. All others are the same for every client, or a block, which another
# try would only make longer.
_CLIENT_CODES = frozenset({"video_unavailable", "drm_protected", "unknown_error"})
# After so many videos in a row that only the default clients could load, the fast one gets a rest.
FAST_CLIENT_FAILURES = 3
FAST_CLIENT_REST_S = 6 * 3600.0
_SOUNDCLOUD_ID = re.compile(r"[0-9]{1,20}")
# Many official songs are only for the player of SoundCloud. The search asks for one page and leaves them out.
SOUNDCLOUD_PAGE = 100
_UNAVAILABLE_TITLES = frozenset({"[Private video]", "[Deleted video]"})
_UNAVAILABLE_AVAILABILITY = frozenset({"private", "premium_only", "subscriber_only", "needs_auth"})
_LIVE_STATUSES = frozenset({"is_live", "is_upcoming"})

# Lowercase substring rules in this order, first hit wins (real yt-dlp messages).
_ERROR_PATTERNS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("video_private", ("private video",)),
    (
        "age_restricted",
        ("confirm your age", "age-restricted", "age restricted", "inappropriate for some users"),
    ),
    ("bot_detected", ("not a bot", "confirm you\u2019re not a bot")),
    (
        "youtube_rate_limited",
        ("rate-limited by youtube", "content isn't available, try again later", "http error 429"),
    ),
    ("members_only", ("members-only", "members only", "join this channel")),
    (
        "geo_blocked",
        ("available in your country", "blocked it in your country", "geo restrict", "geo-restrict"),
    ),
    ("drm_protected", ("drm protected",)),
    ("live_stream", ("live event will begin", "premieres in", "is live")),
    (
        "video_unavailable",
        (
            "video unavailable",
            "has been removed",
            "does not exist",
            "copyright",
            "no longer available",
            "account associated",
            "this video is unavailable",
        ),
    ),
    (
        "network_error",
        (
            "unable to download webpage",
            "timed out",
            "connection reset",
            "temporary failure in name resolution",
            "network is unreachable",
            "http error 5",
            "remote end closed",
            "ssl",
        ),
    ),
)


class DownloadError(Exception):
    """A download failed: `code` is a download error code, `detail` the yt-dlp message."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


@dataclass(frozen=True)
class VideoInfo:
    youtube_id: str
    title: str
    channel: str
    duration_s: int | None
    thumbnail_url: str | None
    raw: dict[str, Any]  # full yt-dlp info dict, input for metadata.extract_metadata


@dataclass(frozen=True)
class PlaylistEntry:
    youtube_id: str
    title: str
    duration_s: int | None
    available: bool
    raw: dict[str, Any]


@dataclass(frozen=True)
class PlaylistInfo:
    playlist_id: str
    title: str
    channel: str
    entries: list[PlaylistEntry]


@dataclass(frozen=True)
class DownloadResult:
    audio_path: Path
    thumbnail_path: Path | None
    info: VideoInfo


ProgressCallback = Callable[[float], None]


class Downloader(Protocol):
    def video_info(self, video_id: str) -> VideoInfo: ...

    def fetch_video_info(self, url: str) -> VideoInfo: ...

    def playlist_info(self, playlist_id: str, limit: int = 500) -> PlaylistInfo: ...

    def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult: ...

    def download_url(self, url: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult: ...

    def search(self, query: str, limit: int = 8) -> list[VideoInfo]: ...

    def search_videos(self, query: str, limit: int = 20) -> list[VideoInfo]: ...

    def search_soundcloud(self, query: str, limit: int = 20) -> list[VideoInfo]: ...

    def resolve_short_link(self, url: str) -> str: ...


def classify_error(message: str) -> str:
    """Map a yt-dlp error message to a download code; first matching rule wins."""
    lowered = message.lower()
    for code, needles in _ERROR_PATTERNS:
        if any(needle in lowered for needle in needles):
            return code
    return "unknown_error"


def ytdlp_version() -> str:
    """The installed yt-dlp version (shown in the admin area)."""
    return yt_dlp.version.__version__


def _optional_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return int(value)


def _is_live(info: Mapping[str, Any]) -> bool:
    return bool(info.get("is_live")) or info.get("live_status") in _LIVE_STATUSES


def _entry_available(entry: Mapping[str, Any]) -> bool:
    if str(entry.get("title") or "") in _UNAVAILABLE_TITLES:
        return False
    return str(entry.get("availability") or "") not in _UNAVAILABLE_AVAILABILITY


def _entry_thumbnail(entry: Mapping[str, Any]) -> str | None:
    """The smallest image, which comes first: flat entries have a list instead of one `thumbnail`."""
    for image in entry.get("thumbnails") or []:
        if isinstance(image, dict) and str(image.get("url") or "").startswith("https://"):
            return str(image["url"])
    return None


def _is_playable(track: Mapping[str, Any]) -> bool:
    """Whether a track of the SoundCloud API has more than encrypted audio and previews."""
    media = track.get("media")
    streams = media.get("transcodings") if isinstance(media, dict) else None
    if not isinstance(streams, list):
        return True  # Unknown format: the download will tell.
    return any(
        isinstance(stream, dict)
        and not stream.get("snipped")
        and not str((stream.get("format") or {}).get("protocol") or "").startswith(("ctr-", "cbc-"))
        for stream in streams
    )


class _SoundcloudSearch(SoundcloudSearchIE):
    """The search of yt-dlp, which does not say what cannot be downloaded and asks for the cover of every
    result, which takes many seconds."""

    def _extract_info_dict(self, info: dict[str, Any], *args: Any, **kwargs: Any) -> dict[str, Any]:
        return {**super()._extract_info_dict(info, *args, **kwargs), "playable": _is_playable(info)}

    def _extract_thumbnails(self, info: dict[str, Any]) -> list[dict[str, Any]]:
        url = info.get("artwork_url") or (info.get("user") or {}).get("avatar_url")
        return [{"url": re.sub(r"-large\.\w+$", "-t300x300.jpg", url)}] if isinstance(url, str) else []


def _soundcloud_info(entry: Mapping[str, Any]) -> VideoInfo | None:
    """A search result with the link it is imported from as `webpage_url`."""
    if not entry.get("playable", True) or not _SOUNDCLOUD_ID.fullmatch(str(entry.get("id") or "")):
        return None
    try:
        url = parse_soundcloud_url(str(entry.get("webpage_url") or "")).url
    except UrlError:
        return None
    return _video_info("", {**entry, "webpage_url": url, "thumbnail": _entry_thumbnail(entry)})


def _progress_hook(progress: ProgressCallback) -> Callable[[dict[str, Any]], None]:
    def hook(status: dict[str, Any]) -> None:
        downloaded = status.get("downloaded_bytes") or 0
        if downloaded > MAX_DOWNLOAD_BYTES:
            raise DownloadError("too_large", "Audio download exceeds the file size limit")
        if status.get("status") != "downloading":
            return
        total = status.get("total_bytes") or status.get("total_bytes_estimate")
        # The worker also checks disk space and cancellation when the size is unknown.
        progress(min(downloaded / total, 1.0) if total else 0.0)

    return hook


def _video_info(youtube_id: str, info: Mapping[str, Any]) -> VideoInfo:
    thumbnail = info.get("thumbnail")
    return VideoInfo(
        youtube_id=str(info.get("id") or youtube_id),
        title=str(info.get("title") or ""),
        channel=str(info.get("channel") or info.get("uploader") or ""),
        duration_s=_optional_int(info.get("duration")),
        thumbnail_url=thumbnail if isinstance(thumbnail, str) else None,
        raw=dict(info),
    )


def _song_info(song: YtmTrack, youtube_id: str) -> VideoInfo:
    """A YouTube Music song as `VideoInfo`, with the channel name and the fields that yt-dlp reports for
    the same video."""
    channel = f"{song.artists[0]} - Topic" if song.artists else ""
    raw: dict[str, Any] = {
        "id": youtube_id,
        "title": song.title,
        "track": song.title,
        "artists": list(song.artists),
        "album": song.album,
        "channel": channel,
        "duration": song.duration_s,
    }
    return VideoInfo(
        youtube_id=youtube_id,
        title=song.title,
        channel=channel,
        duration_s=song.duration_s,
        thumbnail_url=song.thumbnail_url,
        raw=raw,
    )


def _download_file(path: Path, work_dir: Path) -> bool:
    return path.is_file() and not path.is_symlink() and path.parent.resolve() == work_dir.resolve()


def _find_thumbnail(video_id: str, work_dir: Path) -> Path | None:
    for ext in _IMAGE_EXTENSIONS:
        path = work_dir / f"{video_id}.{ext}"
        if _download_file(path, work_dir):
            return path
    return None


def _find_audio(video_id: str, work_dir: Path, info: Mapping[str, Any]) -> Path:
    requested = info.get("requested_downloads")
    if isinstance(requested, list) and requested and isinstance(requested[0], dict):
        filepath = requested[0].get("filepath")
        if isinstance(filepath, str) and filepath and _download_file(Path(filepath), work_dir):
            return Path(filepath)
    for path in sorted(work_dir.glob(f"{video_id}.*")):
        if path.suffix[1:].lower() not in (*_IMAGE_EXTENSIONS, "part", "ytdl") and _download_file(
            path, work_dir
        ):
            return path
    raise DownloadError("unknown_error", "No audio file was downloaded")


def _soundcloud_url(url: str) -> str:
    # Check stored URLs on every retry as well as when a link is first submitted.
    try:
        return parse_soundcloud_url(url).url
    except UrlError as exc:
        raise DownloadError("video_unavailable", "Invalid SoundCloud track URL") from exc


class DownloadPacer:
    """Spaces out download starts across all worker threads: on average at least `pause_s` lie between two,
    plus up to 50 % random jitter. After a rest the first `burst` starts do not wait; the pauses they left
    out come after them."""

    def __init__(
        self,
        pause_s: float,
        *,
        burst: int = 1,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._pause_s = pause_s
        # So much earlier than its turn a start may come: the longest pauses of the others of a burst.
        self._ahead_s = (burst - 1) * pause_s * 1.5
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        # When the next start has its turn.
        self._next_turn = 0.0

    def wait(self, cost: float = 1.0) -> None:
        """Reserve the next free start and sleep until then. The lock is not held while sleeping. A start
        with a higher `cost` makes the pause after it longer."""
        with self._lock:
            now = self._clock()
            start = max(now, self._next_turn - self._ahead_s)
            self._reserve(now, cost)
        if start > now:
            self._sleep(start - now)

    def charge(self, cost: float) -> None:
        """What a start needed on top: the next ones wait longer."""
        with self._lock:
            self._reserve(self._clock(), cost)

    def _reserve(self, now: float, cost: float) -> None:
        self._next_turn = max(now, self._next_turn) + cost * self._pause_s * random.uniform(1.0, 1.5)


class FastClientHealth:
    """Whether the fast client is worth a try. Thread-safe."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._failures = 0
        self._rests_until: float | None = None

    def usable(self) -> bool:
        with self._lock:
            return self._rests_until is None or self._clock() >= self._rests_until

    def worked(self) -> None:
        with self._lock:
            self._failures = 0
            self._rests_until = None

    def failed(self) -> None:
        """It could not load a video that the default clients got. After a rest one failure is enough."""
        with self._lock:
            self._failures += 1
            if self._failures < FAST_CLIENT_FAILURES:
                return
            self._rests_until = self._clock() + FAST_CLIENT_REST_S
        logger.warning("The fast YouTube client fails, the default clients load everything for some hours")


class YtDlpDownloader:
    """The production `Downloader`: yt-dlp as a library, never as a subprocess."""

    def __init__(self, settings: Settings, music: YtMusicClient | None = None) -> None:
        self._settings = settings
        self._music = music if music is not None else WebYtMusicClient()
        self._pacer = DownloadPacer(settings.download_pause_s, burst=DOWNLOAD_BURST)
        self._search_pacer = DownloadPacer(settings.search_pause_s)
        self._fast_client = FastClientHealth()

    def build_options(
        self,
        *,
        work_dir: Path | None = None,
        progress: ProgressCallback | None = None,
        flat_playlist_limit: int | None = None,
    ) -> dict[str, Any]:
        """yt-dlp options for one call. `work_dir` selects the download options, `flat_playlist_limit`
         the playlist options; `cookiefile` is only set when the cookie file exists at call
        time. yt-dlp sends its warnings and errors to `logger` even with `no_warnings`."""
        options: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "logger": logger,
            "allowed_extractors": [
                "youtube",
                "youtube:tab",
                "youtube:playlist",
                "youtube:search",
                "soundcloud",
            ],
            "enable_file_urls": False,
            "remote_components": [],
            "socket_timeout": 30,
            "max_filesize": MAX_DOWNLOAD_BYTES,
            # `media.to_m4a` writes a new container anyway.
            "fixup": "never",
        }
        if flat_playlist_limit is not None:
            options["extract_flat"] = "in_playlist"
            options["playlistend"] = flat_playlist_limit
        else:
            options["noplaylist"] = True
            if work_dir is not None:
                options["format"] = _AUDIO_FORMAT
                options["outtmpl"] = str(work_dir / "%(id)s.%(ext)s")
                options["writethumbnail"] = True
            if progress is not None:
                options["progress_hooks"] = [_progress_hook(progress)]
        cookiefile = self._settings.cookies_path
        if cookiefile.exists():
            options["cookiefile"] = str(cookiefile)
        return options

    def video_info(self, video_id: str) -> VideoInfo:
        if not VIDEO_ID_RE.fullmatch(video_id):
            raise DownloadError("video_unavailable", "Invalid YouTube video id")
        url = f"https://www.youtube.com/watch?v={video_id}"
        info = self._extract_video(url, self.build_options())
        if _is_live(info):
            raise DownloadError("live_stream", f"Video {video_id} is live or an upcoming premiere")
        if info.get("id", video_id) != video_id:
            raise DownloadError("video_unavailable", "Unexpected YouTube video id")
        return _video_info(video_id, info)

    def fetch_video_info(self, url: str) -> VideoInfo:
        info = self._extract(_soundcloud_url(url), self.build_options())
        if not _SOUNDCLOUD_ID.fullmatch(str(info.get("id", ""))):
            raise DownloadError("video_unavailable", "Invalid SoundCloud track id")
        if _is_live(info):
            raise DownloadError("live_stream", f"{url} is live or an upcoming premiere")
        return _video_info(str(info.get("id") or ""), info)

    def playlist_info(self, playlist_id: str, limit: int = 500) -> PlaylistInfo:
        if not PLAYLIST_ID_RE.fullmatch(playlist_id):
            raise DownloadError("video_unavailable", "Invalid YouTube playlist id")
        url = f"https://www.youtube.com/playlist?list={playlist_id}"
        info = self._extract(url, self.build_options(flat_playlist_limit=limit))
        entries = [
            PlaylistEntry(
                youtube_id=str(entry.get("id") or ""),
                title=str(entry.get("title") or ""),
                duration_s=_optional_int(entry.get("duration")),
                available=_entry_available(entry),
                raw=dict(entry),
            )
            for entry in info.get("entries") or []
            if isinstance(entry, dict) and VIDEO_ID_RE.fullmatch(str(entry.get("id") or ""))
        ]
        return PlaylistInfo(
            playlist_id=str(info.get("id") or playlist_id),
            title=str(info.get("title") or ""),
            channel=str(info.get("channel") or info.get("uploader") or ""),
            entries=entries,
        )

    def search(self, query: str, limit: int = 8) -> list[VideoInfo]:
        """Songs on YouTube Music only, never regular YouTube videos."""
        self._search_pacer.wait()
        try:
            songs = self._music.search_songs(query)
        except YtMusicError as exc:
            code = exc.code if exc.code == "ytmusic_rate_limited" else "network_error"
            raise DownloadError(code, exc.detail) from exc
        return [_song_info(song, song.youtube_id) for song in songs if song.youtube_id is not None][:limit]

    def search_videos(self, query: str, limit: int = 20) -> list[VideoInfo]:
        """Regular YouTube videos, without live streams, channels and playlists."""
        info = self._extract(f"ytsearch{limit}:{query}", self.build_options(flat_playlist_limit=limit))
        return [
            _video_info("", {**entry, "thumbnail": _entry_thumbnail(entry)})
            for entry in info.get("entries") or []
            if isinstance(entry, dict)
            and VIDEO_ID_RE.fullmatch(str(entry.get("id") or ""))
            and _entry_available(entry)
            and not _is_live(entry)
        ]

    def search_soundcloud(self, query: str, limit: int = 20) -> list[VideoInfo]:
        """Songs on SoundCloud that can be downloaded."""
        options = self.build_options(flat_playlist_limit=SOUNDCLOUD_PAGE)
        info = self._extract(f"scsearch{SOUNDCLOUD_PAGE}:{query}", options, only=_SoundcloudSearch)
        found = [_soundcloud_info(entry) for entry in info.get("entries") or [] if isinstance(entry, dict)]
        return [track for track in found if track is not None][:limit]

    def resolve_short_link(self, url: str) -> str:
        """The link behind a short one of SoundCloud."""
        try:
            target = resolve_short_link(url)
        except (OSError, http.client.HTTPException) as exc:
            raise DownloadError("soundcloud_unavailable", "SoundCloud did not answer") from exc
        if target is None:
            raise DownloadError("video_unavailable", "SoundCloud does not know this link")
        return target

    def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
        if not VIDEO_ID_RE.fullmatch(video_id):
            raise DownloadError("video_unavailable", "Invalid YouTube video id")
        url = f"https://www.youtube.com/watch?v={video_id}"
        return self._download_url(url, video_id, work_dir, progress)

    def download_url(self, url: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
        return self._download_url(_soundcloud_url(url), "", work_dir, progress)

    def _download_url(
        self, url: str, fallback_id: str, work_dir: Path, progress: ProgressCallback
    ) -> DownloadResult:
        work_dir.mkdir(parents=True, exist_ok=True)
        self._pacer.wait(_DEFAULT_CLIENTS_COST if fallback_id and not self._use_fast_client() else 1.0)
        progress(0.0)  # the import may have been cancelled during the pause
        options = self.build_options(work_dir=work_dir, progress=progress)
        extract = self._extract_video if fallback_id else self._extract
        info = extract(url, options, download=True)
        video_id = str(info.get("id") or fallback_id)
        if (fallback_id and video_id != fallback_id) or (
            not fallback_id and not _SOUNDCLOUD_ID.fullmatch(video_id)
        ):
            raise DownloadError("video_unavailable", "Unexpected track id")
        audio = _find_audio(video_id, work_dir, info)
        if audio.stat().st_size > MAX_DOWNLOAD_BYTES:
            raise DownloadError("too_large", "Audio download exceeds the file size limit")
        return DownloadResult(
            audio_path=audio,
            thumbnail_path=_find_thumbnail(video_id, work_dir),
            info=_video_info(video_id, info),
        )

    def _use_fast_client(self) -> bool:
        """Not with the cookies of an account, which this client does not support."""
        if not self._fast_client.usable():
            return False
        try:
            return "LOGIN_INFO" not in self._settings.cookies_path.read_text(
                encoding="utf-8", errors="replace"
            )
        except OSError:
            return True

    def _extract_video(self, url: str, options: dict[str, Any], *, download: bool = False) -> dict[str, Any]:
        """A YouTube video with the fast client, or else with the default clients."""
        if not self._use_fast_client():
            return self._extract(url, options, download=download)
        try:
            info = self._extract(url, {**options, "extractor_args": _FAST_CLIENT}, download=download)
        except DownloadError as exc:
            if exc.code not in _CLIENT_CODES:
                raise
        else:
            self._fast_client.worked()
            return info
        self._pacer.charge(_DEFAULT_CLIENTS_COST)
        info = self._extract(url, options, download=download)
        # Live streams have only what the fast client skips.
        if not _is_live(info):
            self._fast_client.failed()
        return info

    def _extract(
        self,
        url: str,
        options: dict[str, Any],
        *,
        download: bool = False,
        only: type[_SoundcloudSearch] | None = None,
    ) -> dict[str, Any]:
        """`only` replaces the allowed extractors."""
        try:
            with yt_dlp.YoutubeDL(options, auto_init=only is None) as ydl:
                if only is not None:
                    ydl.add_info_extractor(only())
                info = ydl.extract_info(url, download=download)
        except (yt_dlp.utils.DownloadError, yt_dlp.utils.ExtractorError) as exc:
            # Raw errors may include signed URLs. The UI translates the classified error code.
            raise DownloadError(classify_error(str(exc)), "The provider could not deliver the track") from exc
        if not isinstance(info, dict):
            raise DownloadError("unknown_error", "yt-dlp returned no track information")
        return info
