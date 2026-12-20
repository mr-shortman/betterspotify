"""Track list, detail and streaming endpoints (SPEC §5, appendix B "Tracks and covers")."""

from __future__ import annotations

import base64
import logging
from typing import Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import asc, desc, nulls_last, select
from sqlalchemy.orm import Session, selectinload

from betterspotify import catalog, paths
from betterspotify.config import Settings
from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import Album, Artist, Track, User
from betterspotify.schemas import TrackOut, track_out, track_outs
from betterspotify.security import current_user

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/tracks", tags=["tracks"])

SearchSort = Literal["added_at", "title", "artist", "album", "duration"]
# The FTS id filter and the `ids` parameter are both capped at 1000 (appendix B).
SEARCH_LIMIT = 1000
MAX_IDS = 1000
# SQLite binds signed 64-bit integers only; larger values would raise OverflowError (500).
MAX_ID = 2**63 - 1
STREAM_CACHE_CONTROL = "private, max-age=31536000, immutable"


class TrackPage(BaseModel):
    items: list[TrackOut]
    next_cursor: str | None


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
    """Track list (appendix B): filters, FTS search, sorting and offset paging. With `ids` every other
    parameter is ignored and the existing tracks come back in the given order without paging. With `query`
    and no explicit `sort`, the FTS search rank (best first) is the order."""
    if ids is not None:
        return _list_by_ids(db, ids, user)

    offset = _decode_cursor(cursor) if cursor is not None else 0
    ranked_ids: list[int] | None = None
    if query is not None:
        ranked_ids = catalog.search_track_ids(db, query, limit=SEARCH_LIMIT)
        if not ranked_ids:
            return TrackPage(items=[], next_cursor=None)

    statement = select(Track).options(*_track_options())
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
    tracks = db.scalars(select(Track).where(Track.id.in_(track_ids)).options(*_track_options())).all()
    by_id = {track.id: track for track in tracks}
    ordered = [by_id[track_id] for track_id in track_ids if track_id in by_id]
    return TrackPage(items=track_outs(db, ordered, user), next_cursor=None)


@router.get("/{track_id}", response_model=TrackOut)
def get_track(
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> TrackOut:
    track = db.get(Track, track_id)
    if track is None:
        raise AppError(404, "track_not_found", "Track not found")
    return track_out(db, track, user)


@router.get("/{track_id}/stream")
def stream_track(
    request: Request,
    track_id: int = Path(..., ge=0, le=MAX_ID),
    db: Session = Depends(get_db),
    _user: User = Depends(current_user),
) -> FileResponse:
    """Stream a ready track with HTTP range support (SPEC §5); Starlette's FileResponse parses `Range`."""
    track = db.get(Track, track_id)
    if track is None:
        raise AppError(404, "track_not_found", "Track not found")
    if track.status != "ready":
        raise AppError(409, "track_not_ready", "Track is not ready for streaming")
    if track.file_path is None:
        logger.error("Track %s is ready but has no file path", track_id)
        raise AppError(404, "track_not_found", "Track file not found")
    file_path = paths.absolute(_settings(request), track.file_path)
    if not file_path.is_file():
        logger.error("Track %s file is missing: %s", track_id, file_path)
        raise AppError(404, "track_not_found", "Track file not found")
    return FileResponse(file_path, media_type="audio/mp4", headers={"Cache-Control": STREAM_CACHE_CONTROL})
