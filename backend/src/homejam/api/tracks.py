"""Track list, detail and streaming endpoints."""

from __future__ import annotations

import base64
import logging
from collections.abc import Collection
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Path, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, field_validator, model_validator
from sqlalchemy import asc, desc, nulls_last, or_, select
from sqlalchemy.orm import Session, selectinload

from homejam import catalog, paths
from homejam.api.imports import get_downloader, get_preview_cache
from homejam.config import Settings
from homejam.cuts import Cut, set_cut
from homejam.cutting import cut_track
from homejam.db import get_db
from homejam.descriptions import analysis_of, encode_descriptions, set_description
from homejam.downloader import Downloader, DownloadError
from homejam.errors import AppError
from homejam.events import EventBus, track_deleted_event, track_event
from homejam.files import send_file
from homejam.importer import (
    PreviewCache,
    detach_items,
    get_video_info,
    job_event,
    move_spotify_matches,
    refresh_job,
)
from homejam.metadata import title_with_guests
from homejam.models import (
    Album,
    Artist,
    ImportJob,
    ImportJobItem,
    Playlist,
    PlaylistFollow,
    PlaylistTrack,
    Track,
    User,
    utcnow,
)
from homejam.player import PlayerHub
from homejam.playlists import can_remove_entry
from homejam.schemas import ApiModel, TrackOut, track_out, track_outs
from homejam.security import current_user
from homejam.sharing import make_private, make_shared
from homejam.sound import SoundHub
from homejam.uploads import UPLOAD_JOB_URL
from homejam.visibility import (
    get_visible_track,
    get_visible_track_for_any,
    in_library,
    keep_track,
    visible_to,
)
from homejam.worker import Worker
from homejam.youtube_url import UrlError, YoutubeRef, parse_youtube_url

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/tracks", tags=["tracks"])

SearchSort = Literal["added_at", "title", "artist", "album", "duration"]
# The FTS id filter and the `ids` parameter are both capped at 1000.
SEARCH_LIMIT = 1000
MAX_IDS = 1000
# As much as an analyzer may write.
MAX_DESCRIPTION = 4000
# SQLite binds signed 64-bit integers only; larger values would raise OverflowError (500).
MAX_ID = 2**63 - 1
STREAM_CACHE_CONTROL = "private, max-age=31536000, immutable"


class TrackPage(BaseModel):
    items: list[TrackOut]
    next_cursor: str | None


class SimilarOut(BaseModel):
    # False: nothing to compare with yet.
    analyzed: bool
    items: list[TrackOut]


class AnalysisOut(ApiModel):
    """See `descriptions.Analysis`."""

    analyzed: bool
    description: str | None
    edited: bool
    original: str | None


class DescriptionBody(BaseModel):
    # Nothing takes the own text back: what the analyzer wrote counts again.
    description: str | None

    @field_validator("description")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        stripped = (value or "").replace("\r\n", "\n").strip()
        if len(stripped) > MAX_DESCRIPTION:
            raise ValueError(f"must be at most {MAX_DESCRIPTION} characters")
        return stripped or None


class SourceBody(BaseModel):
    url: str


class VisibilityBody(BaseModel):
    private: bool


class TrackPatch(BaseModel):
    title: str | None = None
    artist: str | None = None
    album: str | None = None
    year: int | None = None

    @field_validator("title", "artist")
    @classmethod
    def _strip_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not 1 <= len(stripped) <= 200:
            raise ValueError("must be 1-200 characters")
        if not catalog.normalize_name(stripped):
            raise ValueError("name has no searchable characters")
        return stripped

    @field_validator("album")
    @classmethod
    def _strip_album(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            return None
        if not catalog.normalize_name(stripped):
            raise ValueError("album has no searchable characters")
        return stripped

    @field_validator("year")
    @classmethod
    def _validate_year(cls, value: int | None) -> int | None:
        if value is not None and not 1900 <= value <= 2100:
            raise ValueError("year must be between 1900 and 2100")
        return value

    @model_validator(mode="after")
    def _non_null_required_fields(self) -> TrackPatch:
        for name in ("title", "artist"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} must not be null")
        return self


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _encode_cursor(offset: int) -> str:
    return base64.urlsafe_b64encode(str(offset).encode()).decode()


def _decode_cursor(cursor: str) -> int:
    try:
        offset = int(base64.urlsafe_b64decode(cursor.encode()).decode())
    except ValueError:
        raise AppError(400, "bad_request", "Invalid cursor") from None
    if offset < 0 or offset > 2**63 - 1:
        raise AppError(400, "bad_request", "Invalid cursor")
    return offset


def _track_options() -> tuple[Any, ...]:
    return (
        selectinload(Track.artist),
        selectinload(Track.album),
        selectinload(Track.added_by_user),
    )


@router.get("", response_model=TrackPage)
def list_tracks(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
    query: str | None = None,
    sort: SearchSort | None = None,
    order: Literal["asc", "desc"] | None = None,
    artist_id: int | None = Query(default=None, ge=0, le=MAX_ID),
    album_id: int | None = Query(default=None, ge=0, le=MAX_ID),
    added_by: Literal["me"] | None = None,
    status: Literal["all", "ready"] = "all",
    limit: int = Query(default=50, ge=1, le=200),
    cursor: str | None = None,
    ids: str | None = None,
) -> TrackPage:
    """Track list: filters, FTS search, sorting and offset paging. With `ids` every other
    parameter is ignored and the existing tracks come back in the given order without paging. With `query`
    and no explicit `sort`, the search rank (best first) is the order; typos are allowed only without
    an exact hit."""
    if ids is not None:
        return _list_by_ids(db, ids, user)

    offset = _decode_cursor(cursor) if cursor is not None else 0
    ranked_ids: list[int] | None = None
    if query is not None:
        ranked_ids = catalog.search_track_ids(db, user.id, query, limit=SEARCH_LIMIT)
        if not ranked_ids:
            ranked_ids = catalog.search_track_ids_fuzzy(db, user.id, query, limit=SEARCH_LIMIT)
        if not ranked_ids:
            return TrackPage(items=[], next_cursor=None)

    statement = select(Track).where(in_library(user.id)).options(*_track_options())
    if artist_id is not None:
        statement = statement.where(Track.artist_id == artist_id)
    if album_id is not None:
        statement = statement.where(Track.album_id == album_id)
    if added_by == "me":
        statement = statement.where(Track.added_by == user.id)
    if status == "ready":
        statement = statement.where(Track.status == "ready")
    if ranked_ids is not None:
        statement = statement.where(Track.id.in_(ranked_ids))

    if ranked_ids is not None and sort is None:
        tracks = list(db.scalars(statement))
        rank = {track_id: position for position, track_id in enumerate(ranked_ids)}
        tracks.sort(key=lambda track: rank[track.id])
        page = tracks[offset : offset + limit]
        next_cursor = _encode_cursor(offset + limit) if offset + limit < len(tracks) else None
        return TrackPage(items=track_outs(db, page, user), next_cursor=next_cursor)

    sort_key = sort or "added_at"
    descending = (order or ("desc" if sort_key == "added_at" else "asc")) == "desc"
    tie = desc(Track.id) if descending else asc(Track.id)
    title_key = Track.title.collate("NOCASE")
    if sort_key == "title":
        statement = statement.order_by(desc(title_key) if descending else asc(title_key), tie)
    elif sort_key == "artist":
        statement = statement.join(Track.artist).order_by(
            desc(Artist.name) if descending else asc(Artist.name),
            desc(title_key) if descending else asc(title_key),
            tie,
        )
    elif sort_key == "album":
        album_key = nulls_last(Album.title.desc() if descending else Album.title.asc())
        statement = statement.outerjoin(Track.album).order_by(
            album_key, desc(title_key) if descending else asc(title_key), tie
        )
    elif sort_key == "duration":
        duration_key = nulls_last(Track.duration_s.desc() if descending else Track.duration_s.asc())
        statement = statement.order_by(duration_key, tie)
    else:
        statement = statement.order_by(desc(Track.added_at) if descending else asc(Track.added_at), tie)

    rows = db.scalars(statement.offset(offset).limit(limit + 1)).all()
    has_more = len(rows) > limit
    items = list(rows[:limit]) if has_more else list(rows)
    next_cursor = _encode_cursor(offset + limit) if has_more else None
    return TrackPage(items=track_outs(db, items, user), next_cursor=next_cursor)


def _list_by_ids(db: Session, ids: str, user: User) -> TrackPage:
    raw_ids = ids.split(",")
    if len(raw_ids) > MAX_IDS:
        raise AppError(422, "validation_error", f"At most {MAX_IDS} ids")
    try:
        track_ids = [int(value) for value in raw_ids]
    except ValueError:
        raise AppError(422, "validation_error", "ids must be a comma-separated list of integers") from None
    if any(track_id < 0 or track_id > MAX_ID for track_id in track_ids):
        raise AppError(422, "validation_error", f"ids must be within 0..{MAX_ID}")
    statement = select(Track).where(Track.id.in_(track_ids), visible_to(user.id))
    tracks = db.scalars(statement.options(*_track_options())).all()
    by_id = {track.id: track for track in tracks}
    ordered = [by_id[track_id] for track_id in track_ids if track_id in by_id]
    return TrackPage(items=track_outs(db, ordered, user), next_cursor=None)


@router.get("/{track_id}/similar", response_model=SimilarOut)
def similar_tracks(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    limit: int = Query(default=30, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SimilarOut:
    """Songs of the library that sound like this one, the most similar first."""
    hub: SoundHub = request.app.state.sound
    ids = hub.similar(db, user.id, get_visible_track(db, track_id, user.id), limit)
    if ids is None:
        return SimilarOut(analyzed=False, items=[])
    tracks = {t.id: t for t in db.scalars(select(Track).where(Track.id.in_(ids)).options(*_track_options()))}
    return SimilarOut(analyzed=True, items=track_outs(db, [tracks[i] for i in ids if i in tracks], user))


@router.get("/{track_id}/analysis", response_model=AnalysisOut)
def get_track_analysis(
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> AnalysisOut:
    """What an analyzer found out about the song, and the text a user wrote instead."""
    return AnalysisOut.model_validate(analysis_of(db, get_visible_track(db, track_id, user.id), user))


@router.put("/{track_id}/analysis", response_model=AnalysisOut)
def set_track_description(
    body: DescriptionBody,
    request: Request,
    background: BackgroundTasks,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> AnalysisOut:
    track = get_visible_track(db, track_id, user.id)
    set_description(db, track, user, body.description)
    state = request.app.state
    bus: EventBus = state.events
    bus.publish(track_event(track))
    background.add_task(
        encode_descriptions, state.sessionmaker, state.settings, state.sound, state.text_encoder
    )
    return AnalysisOut.model_validate(analysis_of(db, track, user))


@router.get("/{track_id}", response_model=TrackOut)
def get_track(
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    track = get_visible_track(db, track_id, user.id)
    return track_out(db, track, user)


class TrackPlaylistOut(BaseModel):
    playlist_id: int
    can_remove: bool


@router.get("/{track_id}/playlists", response_model=list[TrackPlaylistOut])
def list_track_playlists(
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[TrackPlaylistOut]:
    """The playlists in the library of the user that have the track."""
    track = get_visible_track(db, track_id, user.id)
    followed_ids = select(PlaylistFollow.playlist_id).where(PlaylistFollow.user_id == user.id)
    rows = db.execute(
        select(Playlist, PlaylistTrack)
        .join(PlaylistTrack, PlaylistTrack.playlist_id == Playlist.id)
        .where(
            PlaylistTrack.track_id == track.id,
            or_(Playlist.owner_id == user.id, Playlist.id.in_(followed_ids)),
        )
        .order_by(Playlist.id)
    )
    return [
        TrackPlaylistOut(playlist_id=playlist.id, can_remove=can_remove_entry(playlist, entry, user))
        for playlist, entry in rows
    ]


def stream_response(
    db: Session,
    settings: Settings,
    track_id: int,
    user_ids: Collection[int],
    version: str | None = None,
    *,
    flac: bool = False,
) -> FileResponse:
    """A ready track that one of the users sees, with HTTP range support; Starlette's FileResponse parses
    `Range`. With the id of the whole audio as `version` a cut track is played uncut."""
    track = get_visible_track_for_any(db, track_id, user_ids)
    if track.status != "ready":
        # A file upgrade keeps the existing version available until the new audio is complete.
        replacing = (
            select(ImportJobItem.id)
            .join(ImportJob)
            .where(
                ImportJobItem.track_id == track.id,
                ImportJobItem.status.in_(("downloading", "processing")),
                ImportJob.url == UPLOAD_JOB_URL,
            )
        )
        if track.file_path is None or db.scalar(replacing.limit(1)) is None:
            raise AppError(409, "track_not_ready", "Track is not ready for streaming")
    if track.file_path is None:
        logger.error("Track %s is ready but has no file path", track_id)
        raise AppError(404, "track_not_found", "Track file not found")
    whole = track.source_id is not None and version == track.source_id
    file_path = paths.absolute(
        settings, paths.audio_rel_path(version) if whole and version else track.file_path
    )
    if flac:
        if (
            not track.source_audio
            or not track.source_audio["flac"]
            or (version and version != track.youtube_id)
        ):
            raise AppError(404, "track_not_found", "No lossless stream for this version")
        file_path = paths.absolute(settings, paths.flac_rel_path(track.youtube_id))
    if not file_path.is_file():
        logger.error("Track %s file is missing: %s", track_id, file_path)
        raise AppError(404, "track_not_found", "Track file not found")
    cache = "private, no-store" if track.private_to is not None else STREAM_CACHE_CONTROL
    return send_file(db, file_path, "audio/flac" if flac else "audio/mp4", cache)


@router.get("/{track_id}/stream.flac")
def stream_flac(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    v: str | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    return stream_response(db, _settings(request), track_id, (user.id,), v, flac=True)


@router.get("/{track_id}/stream")
def stream_track(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    v: str | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> FileResponse:
    return stream_response(db, _settings(request), track_id, (user.id,), v)


@router.patch("/{track_id}", response_model=TrackOut)
def update_track(
    body: TrackPatch,
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    track = get_visible_track(db, track_id, user.id)
    fields = body.model_fields_set
    old_album_title = track.album.title_normalized if track.album is not None else None

    if "title" in fields and body.title is not None:
        track.title = body.title

    if "artist" in fields and body.artist is not None:
        track.title = title_with_guests(track.title, body.artist)
        new_artist = catalog.get_or_create_artist(db, body.artist)
        if new_artist.id != track.artist_id:
            old_album = track.album
            track.artist = new_artist
            if "album" not in fields and old_album is not None:
                track.album = catalog.get_or_create_album(db, new_artist, old_album.title, old_album.year)

    if "album" in fields:
        if body.album is None:
            track.album = None
        else:
            year = body.year if "year" in fields else None
            track.album = catalog.get_or_create_album(db, track.artist, body.album, year)

    if "year" in fields:
        track.year = body.year

    if track.album is None or track.album.title_normalized != old_album_title:
        track.track_number = None

    catalog.delete_orphans(db)
    catalog.reindex_tracks(db, [track.id])
    db.commit()

    bus: EventBus = request.app.state.events
    bus.publish(track_event(track))
    return track_out(db, track, user)


@router.put("/{track_id}/cut", response_model=TrackOut)
def set_track_cut(
    body: Cut,
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    """The part of the audio that the track plays; everything from 0 without an end takes the cut back."""
    track = get_visible_track(db, track_id, user.id)
    cut_track(db, _settings(request), track, body)
    bus: EventBus = request.app.state.events
    bus.publish(track_event(track))
    return track_out(db, track, user)


@router.post("/{track_id}/source", response_model=TrackOut)
def replace_track_source(
    body: SourceBody,
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    user: User = Depends(current_user),
) -> TrackOut:
    track = get_visible_track(db, track_id, user.id)
    if track.status in ("downloading", "processing"):
        raise AppError(409, "track_busy", "Track is being downloaded")

    try:
        ref = parse_youtube_url(body.url)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc
    if ref.kind == "playlist":
        raise AppError(400, "unsupported_url", "Cannot replace the source with a playlist")
    if ref.kind == "needs_choice":
        ref = YoutubeRef("video", ref.video_id)
    video_id = ref.video_id
    assert video_id is not None

    if video_id in (track.youtube_id, track.source_id):
        raise AppError(400, "same_source", "The track already uses this video")
    # Each user and the shared library have every source once.
    other = db.scalar(
        select(Track).where(
            Track.youtube_id == video_id, Track.id != track.id, Track.private_to == track.private_to
        )
    )
    if other is not None:
        raise AppError(
            409,
            "source_in_use",
            "Another track already uses this video",
            extra={"other_id": other.id},
        )

    try:
        info = get_video_info(downloader, cache, video_id)
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc

    old_youtube_id = track.youtube_id
    detach_items(db, track)

    settings = _settings(request)
    old_files = catalog.own_files(db, settings, [track])
    if track.cover_id in (track.youtube_id, track.source_id):
        # It gets the one of the new source. A chosen cover stays.
        track.cover_id = None
        track.cover_hue = None
        track.cover_saturation = None
    set_cut(track, video_id, None)
    for file in set(old_files) - set(catalog.own_files(db, settings, [track])):
        file.unlink(missing_ok=True)
    track.soundcloud_url = None
    track.uploaded = False
    track.status = "pending"
    track.file_path = None
    track.file_size = None
    track.source_audio = None
    track.recording_id = None
    track.isrc = None
    track.codec = None
    track.bitrate = None
    track.loudness_lufs = None
    track.gain_db = None
    track.error_code = None
    track.error = None
    track.duration_s = info.duration_s
    track.source_title = info.title
    track.source_channel = info.channel
    track.needs_metadata = False

    if track.private_to is None:
        move_spotify_matches(db, old_youtube_id, video_id)
    catalog.delete_fingerprints(db)

    job = ImportJob(
        user_id=user.id,
        url=ref.canonical_url(),
        type="video",
        title=track.title,
        status="queued",
        private=track.private_to is not None,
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
            status="queued",
        )
    )
    db.flush()
    refresh_job(job)
    db.commit()

    bus: EventBus = request.app.state.events
    bus.publish(track_event(track))
    bus.publish(job_event(job))
    worker: Worker = request.app.state.worker
    worker.wake()
    return track_out(db, track, user)


@router.post("/{track_id}/keep", response_model=TrackOut)
def keep_radio_track(
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    """Take a song of the radio into the library, shared or private like a new import. Idempotent."""
    track = get_visible_track(db, track_id, user.id)
    keep_track(db, track, user.import_private)
    db.commit()
    return track_out(db, track, user)


@router.put("/{track_id}/visibility", response_model=TrackOut)
def set_track_visibility(
    body: VisibilityBody,
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    """Share a private track or make a shared one private. The answer has another id when the user already had
    the same source on the other side: both become one track."""
    track = get_visible_track(db, track_id, user.id)
    if (track.private_to is not None) == body.private:
        return track_out(db, track, user)
    before = track.private_to
    youtube_id = track.youtube_id
    settings = _settings(request)
    result = make_private(db, settings, track, user) if body.private else make_shared(db, settings, track)

    bus: EventBus = request.app.state.events
    player: PlayerHub = request.app.state.player
    if result.id != track_id:
        bus.publish(track_deleted_event(track_id, youtube_id, before))
        player.track_deleted(track_id)
    elif body.private:
        bus.publish(track_deleted_event(track_id, youtube_id, skip_user=user.id))
        player.track_deleted(track_id, keep_user=user.id)
    bus.publish(track_event(result))
    return track_out(db, result, user)


@router.delete("/{track_id}", status_code=204)
def delete_track(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    track = get_visible_track(db, track_id, user.id)
    if user.role != "admin" and track.added_by != user.id:
        raise AppError(403, "forbidden", "Only the importer or an admin can delete this track")
    if track.status in ("downloading", "processing"):
        raise AppError(409, "track_busy", "Track is being downloaded")

    queued_items = db.scalars(
        select(ImportJobItem).where(ImportJobItem.track_id == track.id, ImportJobItem.status == "queued")
    ).all()
    job_ids: set[int] = set()
    for item in queued_items:
        item.status = "skipped"
        job_ids.add(item.job_id)
    db.flush()
    for job_id in job_ids:
        job = db.get(ImportJob, job_id)
        if job is not None:
            refresh_job(job)

    settings = _settings(request)
    deleted_id = track.id
    deleted_event = track_deleted_event(track.id, track.youtube_id, track.private_to)
    catalog.delete_tracks(db, settings, [track])
    db.commit()

    bus: EventBus = request.app.state.events
    bus.publish(deleted_event)
    player: PlayerHub = request.app.state.player
    player.track_deleted(deleted_id)
