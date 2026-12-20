"""Import preview (SPEC §3.1, §3.2, appendix B "Import"): parse the pasted link, fetch video or playlist
metadata through the `Downloader` with a 10-minute cache, and map the result to the preview response shapes.
Nothing is downloaded and no tracks or jobs are created here (task 011 does that, reusing the cache)."""

import time
from collections.abc import Callable, Sequence
from typing import Literal, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.downloader import Downloader, DownloadError, PlaylistInfo, VideoInfo
from betterspotify.errors import AppError
from betterspotify.metadata import extract_metadata
from betterspotify.models import Track
from betterspotify.schemas import ApiModel
from betterspotify.youtube_url import UrlError, parse_youtube_url, resolve_mode

PLAYLIST_LIMIT = 500
PREVIEW_TTL_S = 600


class PreviewCache:
    """In-memory preview cache keyed by `("video", id)` / `("playlist", id)`, entries expire after `ttl_s`
    (SPEC §3.2). `clock` is injectable so tests can expire entries without waiting."""

    def __init__(self, ttl_s: float = PREVIEW_TTL_S, clock: Callable[[], float] = time.monotonic) -> None:
        self._ttl_s = ttl_s
        self._clock = clock
        self._entries: dict[tuple[str, str], tuple[float, VideoInfo | PlaylistInfo]] = {}

    def get(self, key: tuple[str, str]) -> VideoInfo | PlaylistInfo | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        stored_at, value = entry
        if self._clock() - stored_at >= self._ttl_s:
            del self._entries[key]
            return None
        return value

    def put(self, key: tuple[str, str], value: VideoInfo | PlaylistInfo) -> None:
        self._entries[key] = (self._clock(), value)


def get_video_info(downloader: Downloader, cache: PreviewCache, video_id: str) -> VideoInfo:
    """Cached video metadata, fetched from the downloader on a miss (no download happens here)."""
    key = ("video", video_id)
    cached = cache.get(key)
    if isinstance(cached, VideoInfo):
        return cached
    info = downloader.video_info(video_id)
    cache.put(key, info)
    return info


def get_playlist_info(downloader: Downloader, cache: PreviewCache, playlist_id: str) -> PlaylistInfo:
    """Cached playlist metadata. Fetched with one extra slot so the caller can tell a truncated playlist
    (more than `PLAYLIST_LIMIT` entries) from a full one; the returned entries are not trimmed here."""
    key = ("playlist", playlist_id)
    cached = cache.get(key)
    if isinstance(cached, PlaylistInfo):
        return cached
    info = downloader.playlist_info(playlist_id, limit=PLAYLIST_LIMIT + 1)
    cache.put(key, info)
    return info


class VideoPreviewOut(ApiModel):
    youtube_id: str
    title: str
    artist: str
    album: str | None
    year: int | None
    duration_s: int | None
    thumbnail_url: str | None
    source_title: str
    source_channel: str
    existing_track_id: int | None


class PlaylistPreviewEntryOut(ApiModel):
    youtube_id: str
    title: str
    duration_s: int | None
    available: bool
    existing_track_id: int | None


class PlaylistPreviewOut(ApiModel):
    youtube_playlist_id: str
    title: str
    channel: str
    count: int
    truncated: bool
    entries: list[PlaylistPreviewEntryOut]


class NeedsChoiceOut(ApiModel):
    kind: Literal["needs_choice"]
    video_id: str
    playlist_id: str


class VideoPreviewResponse(ApiModel):
    kind: Literal["video"]
    video: VideoPreviewOut


class PlaylistPreviewResponse(ApiModel):
    kind: Literal["playlist"]
    playlist: PlaylistPreviewOut


PreviewOut = NeedsChoiceOut | VideoPreviewResponse | PlaylistPreviewResponse


def _existing_track_ids(db: Session, youtube_ids: Sequence[str]) -> dict[str, int]:
    """Id of the `tracks` row per YouTube id, any status; one query for all ids (SPEC §3.2)."""
    unique = list(dict.fromkeys(youtube_ids))
    if not unique:
        return {}
    rows = db.execute(select(Track.youtube_id, Track.id).where(Track.youtube_id.in_(unique))).all()
    return {youtube_id: track_id for youtube_id, track_id in rows}


def _video_preview(db: Session, info: VideoInfo) -> VideoPreviewOut:
    metadata = extract_metadata(info.raw)
    existing = _existing_track_ids(db, [info.youtube_id]).get(info.youtube_id)
    return VideoPreviewOut(
        youtube_id=info.youtube_id,
        title=metadata.title,
        artist=metadata.artist,
        album=metadata.album,
        year=metadata.year,
        duration_s=info.duration_s,
        thumbnail_url=info.thumbnail_url,
        source_title=info.title,
        source_channel=info.channel,
        existing_track_id=existing,
    )


def _playlist_preview(db: Session, info: PlaylistInfo) -> PlaylistPreviewOut:
    truncated = len(info.entries) > PLAYLIST_LIMIT
    kept = info.entries[:PLAYLIST_LIMIT]
    existing = _existing_track_ids(db, [entry.youtube_id for entry in kept])
    entries = [
        PlaylistPreviewEntryOut(
            youtube_id=entry.youtube_id,
            title=entry.title,
            duration_s=entry.duration_s,
            available=entry.available,
            existing_track_id=existing.get(entry.youtube_id),
        )
        for entry in kept
    ]
    return PlaylistPreviewOut(
        youtube_playlist_id=info.playlist_id,
        title=info.title,
        channel=info.channel,
        count=len(kept),
        truncated=truncated,
        entries=entries,
    )


def preview(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    url: str,
    mode: Literal["video", "playlist"] | None,
) -> PreviewOut:
    try:
        ref = resolve_mode(parse_youtube_url(url), mode)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc

    try:
        if ref.kind == "needs_choice":
            return NeedsChoiceOut(
                kind="needs_choice",
                video_id=cast(str, ref.video_id),
                playlist_id=cast(str, ref.playlist_id),
            )
        if ref.kind == "video":
            info = get_video_info(downloader, cache, cast(str, ref.video_id))
            return VideoPreviewResponse(kind="video", video=_video_preview(db, info))
        playlist = get_playlist_info(downloader, cache, cast(str, ref.playlist_id))
        return PlaylistPreviewResponse(kind="playlist", playlist=_playlist_preview(db, playlist))
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc
