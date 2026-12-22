"""Import (SPEC §3.1, §3.2, §3.3, appendix B "Import"): parse the pasted link, fetch video or playlist
metadata through the `Downloader` with a 10-minute cache, map the preview response, and create import jobs:
one job for a single video (reuse an existing track by YouTube id or create a pending track, optionally
appended to a target playlist) or one job for a playlist whose first entries become a new private playlist
(decision 22). Nothing is downloaded here (task 012 does that)."""

import time
from collections.abc import Callable, Sequence
from typing import Literal, cast

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.catalog import get_or_create_album, get_or_create_artist, reindex_tracks
from betterspotify.downloader import (
    Downloader,
    DownloadError,
    PlaylistEntry,
    PlaylistInfo,
    VideoInfo,
)
from betterspotify.errors import AppError
from betterspotify.metadata import extract_metadata
from betterspotify.models import (
    ImportJob,
    ImportJobItem,
    Playlist,
    SpotifyTrackMatch,
    Track,
    User,
    utcnow,
)
from betterspotify.playlists import add_tracks, can_add, get_visible_playlist
from betterspotify.schemas import ApiModel, UserRefOut, UtcDateTime
from betterspotify.soundcloud import SoundcloudRef, parse_soundcloud_url
from betterspotify.youtube_url import UrlError, YoutubeRef, parse_youtube_url, resolve_mode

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


def get_soundcloud_info(downloader: Downloader, cache: PreviewCache, url: str) -> VideoInfo:
    """Cached SoundCloud track metadata, fetched from the downloader on a miss."""
    key = ("soundcloud", url)
    cached = cache.get(key)
    if isinstance(cached, VideoInfo):
        return cached
    info = downloader.fetch_video_info(url)
    cache.put(key, info)
    return info


def _parse_ref(url: str, mode: Literal["video", "playlist"] | None) -> YoutubeRef | SoundcloudRef:
    try:
        return resolve_mode(parse_youtube_url(url), mode)
    except UrlError as youtube_error:
        try:
            ref = parse_soundcloud_url(url)
        except UrlError as soundcloud_error:
            raise youtube_error from soundcloud_error
        if mode == "playlist":
            raise UrlError("unsupported_url", "Cannot import a track as a playlist") from None
        return ref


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
        ref = _parse_ref(url, mode)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc

    try:
        if isinstance(ref, SoundcloudRef):
            info = get_soundcloud_info(downloader, cache, ref.url)
            return VideoPreviewResponse(kind="video", video=_video_preview(db, info))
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


class JobItemOut(ApiModel):
    id: int
    position: int
    youtube_id: str
    title: str
    status: Literal["queued", "downloading", "processing", "done", "reused", "failed", "skipped"]
    progress: float
    attempts: int
    error_code: str | None
    error: str | None
    track_id: int | None
    unresolved: bool


class JobOut(ApiModel):
    id: int
    url: str
    type: Literal["video", "playlist"]
    title: str
    status: Literal["queued", "running", "done", "failed"]
    total: int
    done: int
    failed: int
    skipped: int
    cancelled: int
    unresolved: int
    playlist_id: int | None
    created_at: UtcDateTime
    finished_at: UtcDateTime | None
    archived_at: UtcDateTime | None
    user: UserRefOut


class JobDetailOut(JobOut):
    items: list[JobItemOut]


def job_out(job: ImportJob) -> JobOut:
    return JobOut.model_validate(job)


def job_detail_out(job: ImportJob) -> JobDetailOut:
    return JobDetailOut.model_validate(job)


class ImportRequest(BaseModel):
    url: str
    mode: Literal["video", "playlist"]
    playlist_id: int | None = None
    title: str | None = None
    artist: str | None = None


def refresh_job(job: ImportJob) -> None:
    """Recount the items and set the job status per appendix A: `queued` while no item has started, `running`
    while an item is active and at least one has started, `done`/`failed` once none is active (`failed` when
    every non-skipped item failed or there are no non-skipped items). `finished_at` is set when the job ends
    and cleared when it becomes active again, which also takes it out of the archive."""
    statuses = [item.status for item in job.items]
    job.total = len(statuses)
    job.done = sum(1 for status in statuses if status in ("done", "reused"))
    job.failed = sum(1 for status in statuses if status == "failed")
    job.skipped = sum(1 for status in statuses if status == "skipped")

    active = ("queued", "downloading", "processing")
    started = ("downloading", "processing", "done", "failed")
    if any(status in active for status in statuses):
        job.status = "running" if any(status in started for status in statuses) else "queued"
        job.finished_at = None
        job.archived_at = None
        return
    non_skipped = [status for status in statuses if status != "skipped"]
    ended = "failed" if not non_skipped or all(status == "failed" for status in non_skipped) else "done"
    if job.status != ended:
        job.finished_at = utcnow()
    job.status = ended


def detach_items(db: Session, track: Track) -> None:
    """The track gets another source (SPEC §3.7): its queued items are skipped and its failed ones forget it,
    so that neither loads the old source again."""
    job_ids: set[int] = set()
    for item in db.scalars(select(ImportJobItem).where(ImportJobItem.track_id == track.id)):
        if item.status == "queued":
            item.status = "skipped"
            job_ids.add(item.job_id)
        elif item.status == "failed":
            item.track_id = None
    db.flush()
    for job_id in job_ids:
        job = db.get(ImportJob, job_id)
        if job is not None:
            refresh_job(job)


def move_spotify_matches(db: Session, old_id: str, new_id: str) -> None:
    """Remembered Spotify matches follow a track to its new source (SPEC §3.7)."""
    now = utcnow()
    for match in db.scalars(select(SpotifyTrackMatch).where(SpotifyTrackMatch.youtube_id == old_id)).all():
        match.youtube_id = new_id
        match.updated_at = now


def _override(value: str | None) -> str | None:
    """A request override that counts: stripped and non-empty, else None (appendix B "Import")."""
    if value is None:
        return None
    return value.strip() or None


def _tracks_by_youtube_id(db: Session, youtube_ids: Sequence[str]) -> dict[str, Track]:
    """The `tracks` row per YouTube id, any status; one query for all ids."""
    unique = list(dict.fromkeys(youtube_ids))
    if not unique:
        return {}
    tracks = db.scalars(select(Track).where(Track.youtube_id.in_(unique))).all()
    return {track.youtube_id: track for track in tracks}


def _track_from_playlist_entry(db: Session, user: User, entry: PlaylistEntry, info: PlaylistInfo) -> Track:
    """A pending track from a flat playlist entry (SPEC §3.3, decision 22): flat entries carry no
    YouTube Music fields, so the track gets `needs_metadata = True` and the worker re-derives it
    after the download."""
    metadata = extract_metadata(entry.raw)
    title = entry.title if metadata.title == "Unknown title" else metadata.title
    artist_name = info.channel if metadata.artist == "Unknown artist" else metadata.artist
    artist = get_or_create_artist(db, artist_name)
    album = get_or_create_album(db, artist, metadata.album, metadata.year) if metadata.album else None
    track = Track(
        youtube_id=entry.youtube_id,
        title=title,
        artist=artist,
        album=album,
        year=metadata.year,
        duration_s=entry.duration_s,
        status="pending",
        needs_metadata=True,
        source_title=entry.title,
        source_channel=entry.raw.get("channel") or entry.raw.get("uploader") or info.channel,
        added_by=user.id,
        added_at=utcnow(),
    )
    db.add(track)
    db.flush()
    return track


def create_import(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    user: User,
    req: ImportRequest,
) -> tuple[ImportJob, list[Track]]:
    """Create an import job (SPEC §3.2, §3.3, appendix B "Import"): a playlist link becomes one job whose
    first `PLAYLIST_LIMIT` entries fill a new private playlist, a video becomes one job that reuses an
    existing track (item `reused`), resets a failed one to `pending` or creates a new `pending` track.
    A video with `playlist_id` is appended to that playlist (checked before anything is created); a
    `playlist_id` with `mode: "playlist"` is ignored. Commits; returns the job and the tracks that were
    created or reset (for track events)."""
    try:
        ref = _parse_ref(req.url, req.mode)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc

    target_playlist: Playlist | None = None
    if req.mode == "video" and req.playlist_id is not None:
        target_playlist = get_visible_playlist(db, req.playlist_id, user)
        if not can_add(target_playlist, user):
            raise AppError(403, "forbidden", "You cannot add tracks to this playlist")

    if isinstance(ref, SoundcloudRef):
        return _create_soundcloud_import(db, downloader, cache, user, ref, req, target_playlist)
    if ref.kind == "playlist":
        return _create_playlist_import(db, downloader, cache, user, ref)
    return _create_video_import(db, downloader, cache, user, ref, req, target_playlist)


def _create_video_import(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    user: User,
    ref: YoutubeRef,
    req: ImportRequest,
    target_playlist: Playlist | None,
) -> tuple[ImportJob, list[Track]]:
    try:
        info = get_video_info(downloader, cache, cast(str, ref.video_id))
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc
    return _create_single_track_import(
        db, user, info, req, target_playlist, job_url=ref.canonical_url(), soundcloud_url=None
    )


def _create_soundcloud_import(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    user: User,
    ref: SoundcloudRef,
    req: ImportRequest,
    target_playlist: Playlist | None,
) -> tuple[ImportJob, list[Track]]:
    try:
        info = get_soundcloud_info(downloader, cache, ref.url)
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc
    return _create_single_track_import(
        db, user, info, req, target_playlist, job_url=ref.url, soundcloud_url=ref.url
    )


def _create_single_track_import(
    db: Session,
    user: User,
    info: VideoInfo,
    req: ImportRequest,
    target_playlist: Playlist | None,
    *,
    job_url: str,
    soundcloud_url: str | None,
) -> tuple[ImportJob, list[Track]]:
    video_id = info.youtube_id
    metadata = extract_metadata(info.raw)
    track = db.scalar(select(Track).where(Track.youtube_id == video_id))
    created_or_reset: list[Track] = []
    if track is None:
        title = _override(req.title) or metadata.title
        artist = get_or_create_artist(db, _override(req.artist) or metadata.artist)
        album = get_or_create_album(db, artist, metadata.album, metadata.year) if metadata.album else None
        track = Track(
            youtube_id=video_id,
            soundcloud_url=soundcloud_url,
            title=title,
            artist=artist,
            album=album,
            year=metadata.year,
            duration_s=info.duration_s,
            status="pending",
            source_title=info.title,
            source_channel=info.channel,
            added_by=user.id,
            added_at=utcnow(),
        )
        db.add(track)
        db.flush()
        reindex_tracks(db, [track.id])
        created_or_reset.append(track)
        item_status = "queued"
    elif track.status == "failed":
        track.status = "pending"
        track.error_code = None
        track.error = None
        created_or_reset.append(track)
        item_status = "queued"
    else:
        item_status = "reused"

    job = ImportJob(
        user_id=user.id,
        url=job_url,
        type="video",
        title=track.title,
        status="queued",
        playlist_id=target_playlist.id if target_playlist is not None else None,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()
    db.add(
        ImportJobItem(
            job_id=job.id,
            position=0,
            youtube_id=video_id,
            title=track.title,
            track_id=track.id,
            status=item_status,
        )
    )
    db.flush()
    if target_playlist is not None:
        add_tracks(db, target_playlist, [track.id], user)
    refresh_job(job)
    db.commit()
    return job, created_or_reset


def _create_playlist_import(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    user: User,
    ref: YoutubeRef,
) -> tuple[ImportJob, list[Track]]:
    """Playlist import (SPEC §3.3, appendix B "Import"): one job for the first `PLAYLIST_LIMIT` entries,
    a new private playlist named like the YouTube playlist, one item per entry in YouTube order; every
    non-skipped entry joins the playlist (duplicates are skipped by `add_tracks`)."""
    try:
        info = get_playlist_info(downloader, cache, cast(str, ref.playlist_id))
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc

    entries = info.entries[:PLAYLIST_LIMIT]
    playlist = Playlist(
        owner_id=user.id,
        name=info.title[:100] or "YouTube playlist",
        visibility="private",
        source_youtube_playlist_id=info.playlist_id,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    db.add(playlist)
    db.flush()
    job = ImportJob(
        user_id=user.id,
        url=ref.canonical_url(),
        type="playlist",
        title=info.title,
        status="queued",
        playlist_id=playlist.id,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()

    existing = _tracks_by_youtube_id(db, [entry.youtube_id for entry in entries])
    created_or_reset: list[Track] = []
    playlist_track_ids: list[int] = []
    for position, entry in enumerate(entries):
        track = existing.get(entry.youtube_id)
        track_id: int | None
        if not entry.available:
            item_status = "skipped"
            track_id = None
        elif track is None:
            track = _track_from_playlist_entry(db, user, entry, info)
            created_or_reset.append(track)
            item_status = "queued"
            track_id = track.id
        elif track.status == "failed":
            track.status = "pending"
            track.error_code = None
            track.error = None
            created_or_reset.append(track)
            item_status = "queued"
            track_id = track.id
        else:
            item_status = "reused"
            track_id = track.id
        if track is not None:
            existing[entry.youtube_id] = track
        if track_id is not None:
            playlist_track_ids.append(track_id)
        db.add(
            ImportJobItem(
                job_id=job.id,
                position=position,
                youtube_id=entry.youtube_id,
                title=entry.title,
                track_id=track_id,
                status=item_status,
            )
        )
    db.flush()
    if playlist_track_ids:
        add_tracks(db, playlist, playlist_track_ids, user)
    refresh_job(job)
    reindex_tracks(db, [track.id for track in created_or_reset])
    db.commit()
    return job, created_or_reset
