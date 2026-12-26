"""Fake YouTube downloader for tests: no network, only ffmpeg test media."""

import threading
import time
from pathlib import Path
from typing import Any

from homejam.downloader import (
    DownloadError,
    DownloadResult,
    PlaylistInfo,
    ProgressCallback,
    VideoInfo,
)
from tests.media_helpers import make_image, make_tone

_THUMBNAIL_SIZE = (640, 360)


def fake_video(
    youtube_id: str,
    title: str = "Fake Artist - Fake Song (Official Video)",
    channel: str = "FakeArtistVEVO",
    duration_s: int = 3,
    **raw: Any,
) -> VideoInfo:
    """A `VideoInfo` whose `raw` dict has the yt-dlp shape (input for `metadata.extract_metadata`);
    keyword arguments are merged into the raw defaults and can override them."""
    base: dict[str, Any] = {"id": youtube_id, "title": title, "channel": channel, "duration": duration_s}
    base.update(raw)
    thumbnail = base.get("thumbnail")
    return VideoInfo(
        youtube_id=youtube_id,
        title=title,
        channel=channel,
        duration_s=duration_s,
        thumbnail_url=thumbnail if isinstance(thumbnail, str) else None,
        raw=base,
    )


class FakeDownloader:
    """In-memory `Downloader`: known videos and playlists, queued errors and fake audio files."""

    def __init__(self, delay_s: float = 0.0) -> None:
        self.delay_s = delay_s
        self.videos: dict[str, VideoInfo | DownloadError] = {}
        self.urls: dict[str, VideoInfo | DownloadError] = {}
        self.playlists: dict[str, PlaylistInfo | DownloadError] = {}
        self.searches: dict[str, list[VideoInfo] | DownloadError] = {}
        self.video_searches: dict[str, list[VideoInfo] | DownloadError] = {}
        self.soundcloud_searches: dict[str, list[VideoInfo] | DownloadError] = {}
        self.short_links: dict[str, str | DownloadError] = {}
        self.download_errors: dict[str, list[DownloadError]] = {}
        self.audio_codec: dict[str, str] = {}
        self.no_thumbnail: set[str] = set()
        self.calls: list[tuple[str, str]] = []
        self.max_concurrent = 0
        self._lock = threading.Lock()
        self._active = 0

    def video_info(self, video_id: str) -> VideoInfo:
        self._record("video_info", video_id)
        entry = self.videos.get(video_id)
        if isinstance(entry, DownloadError):
            raise entry
        if entry is None:
            raise DownloadError("video_unavailable", f"Unknown video {video_id}")
        return entry

    def fetch_video_info(self, url: str) -> VideoInfo:
        self._record("fetch_video_info", url)
        entry = self.urls.get(url)
        if isinstance(entry, DownloadError):
            raise entry
        if entry is None:
            raise DownloadError("video_unavailable", f"Unknown URL {url}")
        return entry

    def playlist_info(self, playlist_id: str, limit: int = 500) -> PlaylistInfo:
        self._record("playlist_info", playlist_id)
        entry = self.playlists.get(playlist_id)
        if isinstance(entry, DownloadError):
            raise entry
        if entry is None:
            raise DownloadError("video_unavailable", f"Unknown playlist {playlist_id}")
        return entry

    def search(self, query: str, limit: int = 8) -> list[VideoInfo]:
        self._record("search", query)
        entry = self.searches.get(query)
        if isinstance(entry, DownloadError):
            raise entry
        if entry is None:
            return []
        return entry[:limit]

    def search_videos(self, query: str, limit: int = 20) -> list[VideoInfo]:
        self._record("search_videos", query)
        entry = self.video_searches.get(query)
        if isinstance(entry, DownloadError):
            raise entry
        return (entry or [])[:limit]

    def search_soundcloud(self, query: str, limit: int = 20) -> list[VideoInfo]:
        self._record("search_soundcloud", query)
        entry = self.soundcloud_searches.get(query)
        if isinstance(entry, DownloadError):
            raise entry
        return (entry or [])[:limit]

    def resolve_short_link(self, url: str) -> str:
        self._record("resolve_short_link", url)
        entry = self.short_links.get(url)
        if isinstance(entry, DownloadError):
            raise entry
        if entry is None:
            raise DownloadError("video_unavailable", f"Unknown short link {url}")
        return entry

    def download(self, video_id: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
        self._record("download", video_id)
        queued = self.download_errors.get(video_id)
        if queued:
            raise queued.pop(0)
        info = self.videos.get(video_id)
        if isinstance(info, DownloadError):
            raise info
        if info is None:
            raise DownloadError("video_unavailable", f"Unknown video {video_id}")
        return self._write_download(video_id, info, work_dir, progress)

    def download_url(self, url: str, work_dir: Path, progress: ProgressCallback) -> DownloadResult:
        self._record("download_url", url)
        queued = self.download_errors.get(url)
        if queued:
            raise queued.pop(0)
        info = self.urls.get(url)
        if isinstance(info, DownloadError):
            raise info
        if info is None:
            raise DownloadError("video_unavailable", f"Unknown URL {url}")
        return self._write_download(info.youtube_id, info, work_dir, progress)

    def _write_download(
        self, video_id: str, info: VideoInfo, work_dir: Path, progress: ProgressCallback
    ) -> DownloadResult:
        with self._lock:
            self._active += 1
            self.max_concurrent = max(self.max_concurrent, self._active)
        try:
            if self.delay_s > 0:
                time.sleep(self.delay_s)
            codec = self.audio_codec.get(video_id, "aac")
            audio_path = work_dir / f"{video_id}.{'m4a' if codec == 'aac' else 'flac'}"
            make_tone(audio_path, seconds=3, codec=codec)
            thumbnail_path: Path | None = None
            if video_id not in self.no_thumbnail:
                thumbnail_path = work_dir / f"{video_id}.jpg"
                make_image(thumbnail_path, *_THUMBNAIL_SIZE)
            progress(0.5)
            progress(1.0)
        finally:
            with self._lock:
                self._active -= 1
        return DownloadResult(audio_path=audio_path, thumbnail_path=thumbnail_path, info=info)

    def _record(self, kind: str, video_id: str) -> None:
        with self._lock:
            self.calls.append((kind, video_id))
