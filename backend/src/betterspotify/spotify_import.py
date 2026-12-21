"""Spotify imports (SPEC §3.6, appendix A/B): output models, creation from a playlist or CSV,
status bookkeeping and ownership. Matching, review and confirm live in later tasks."""

from collections.abc import Sequence
from typing import Literal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.errors import AppError
from betterspotify.models import SpotifyImport, SpotifyImportTrack, Track, User, utcnow
from betterspotify.schemas import ApiModel, UtcDateTime
from betterspotify.spotify import SpotifyError, SpotifyPlaylist

_SPOTIFY_ERROR_STATUS: dict[str, int] = {
    "spotify_playlist_not_found": 404,
    "spotify_unavailable": 502,
    "invalid_csv": 400,
    "empty_playlist": 422,
}


class ScoreBreakdownOut(ApiModel):
    title: int
    artist: int
    duration: int
    channel: int
    penalty: int


class SpotifyCandidateOut(ApiModel):
    youtube_id: str
    title: str
    channel: str
    duration_s: int | None
    thumbnail_url: str | None
    source: Literal["search", "known", "link"]
    score: int
    breakdown: ScoreBreakdownOut
    penalty_words: list[str]
    existing_track_id: int | None


class SpotifyImportTrackOut(ApiModel):
    id: int
    position: int
    spotify_track_id: str | None
    title: str
    artists: list[str]
    album: str | None
    year: int | None
    duration_ms: int | None
    search_status: Literal["pending", "done", "failed"]
    error_code: str | None
    query: str | None
    candidates: list[SpotifyCandidateOut]
    selected_youtube_id: str | None


class SpotifyImportOut(ApiModel):
    id: int
    source: Literal["link", "csv"]
    url: str
    name: str
    spotify_playlist_id: str | None
    cover_url: str | None
    status: Literal["searching", "review", "imported"]
    total: int
    searched: int
    truncated: bool
    job_id: int | None
    playlist_id: int | None
    created_at: UtcDateTime


class SpotifyImportDetailOut(SpotifyImportOut):
    tracks: list[SpotifyImportTrackOut]


def spotify_app_error(exc: SpotifyError) -> AppError:
    status = _SPOTIFY_ERROR_STATUS.get(exc.code, 502)
    return AppError(status, exc.code, exc.detail)


def create_spotify_import(
    db: Session,
    user: User,
    playlist: SpotifyPlaylist,
    *,
    source: Literal["link", "csv"],
    url: str,
) -> SpotifyImport:
    imp = SpotifyImport(
        user_id=user.id,
        source=source,
        url=url,
        name=playlist.name,
        spotify_playlist_id=playlist.playlist_id,
        cover_url=playlist.cover_url,
        status="searching",
        total=len(playlist.tracks),
        searched=0,
        truncated=playlist.truncated,
        created_at=utcnow(),
    )
    imp.tracks = [
        SpotifyImportTrack(
            position=position,
            spotify_track_id=track.spotify_id,
            title=track.title,
            artists=list(track.artists),
            album=track.album,
            year=track.year,
            duration_ms=track.duration_ms,
            search_status="pending",
            candidates=[],
        )
        for position, track in enumerate(playlist.tracks)
    ]
    db.add(imp)
    db.commit()
    return imp


def refresh_spotify_import(imp: SpotifyImport) -> None:
    """Recount appendix A rules: `searched` = tracks not pending, `total` = all tracks; a
    `searching` import becomes `review` once no track is pending; `imported` never changes."""
    statuses = [track.search_status for track in imp.tracks]
    imp.total = len(statuses)
    imp.searched = sum(1 for status in statuses if status != "pending")
    if imp.status == "searching" and not any(status == "pending" for status in statuses):
        imp.status = "review"


def get_own_import(db: Session, import_id: int, user: User) -> SpotifyImport:
    imp = db.get(SpotifyImport, import_id)
    if imp is None or imp.user_id != user.id:
        raise AppError(404, "spotify_import_not_found", "Spotify import not found")
    return imp


def import_out(imp: SpotifyImport) -> SpotifyImportOut:
    return SpotifyImportOut.model_validate(imp)


def _existing_track_ids(db: Session, youtube_ids: Sequence[str]) -> dict[str, int]:
    unique = list(dict.fromkeys(youtube_ids))
    if not unique:
        return {}
    rows = db.execute(select(Track.youtube_id, Track.id).where(Track.youtube_id.in_(unique))).all()
    return {youtube_id: track_id for youtube_id, track_id in rows}


def _track_out(row: SpotifyImportTrack, existing: dict[str, int]) -> SpotifyImportTrackOut:
    candidates = sorted(row.candidates, key=lambda item: item.get("score", 0), reverse=True)
    return SpotifyImportTrackOut(
        id=row.id,
        position=row.position,
        spotify_track_id=row.spotify_track_id,
        title=row.title,
        artists=list(row.artists),
        album=row.album,
        year=row.year,
        duration_ms=row.duration_ms,
        search_status=row.search_status,
        error_code=row.error_code,
        query=row.query,
        candidates=[
            SpotifyCandidateOut.model_validate(
                {**candidate, "existing_track_id": existing.get(candidate["youtube_id"])}
            )
            for candidate in candidates
        ],
        selected_youtube_id=row.selected_youtube_id,
    )


def track_out(db: Session, row: SpotifyImportTrack) -> SpotifyImportTrackOut:
    youtube_ids = [candidate["youtube_id"] for candidate in row.candidates]
    return _track_out(row, _existing_track_ids(db, youtube_ids))


def _candidate_ids(imp: SpotifyImport) -> list[str]:
    ids: list[str] = []
    for row in imp.tracks:
        for candidate in row.candidates:
            youtube_id = candidate.get("youtube_id")
            if isinstance(youtube_id, str):
                ids.append(youtube_id)
    return ids


def import_detail_out(db: Session, imp: SpotifyImport) -> SpotifyImportDetailOut:
    existing = _existing_track_ids(db, _candidate_ids(imp))
    tracks = [_track_out(row, existing) for row in sorted(imp.tracks, key=lambda item: item.position)]
    return SpotifyImportDetailOut(**import_out(imp).model_dump(), tracks=tracks)


class SpotifyImportLinkRequest(BaseModel):
    url: str
