"""Spotify imports: output models, creation from a playlist, artist or CSV,
status bookkeeping and ownership. Matching, review and confirm live in later tasks."""

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from betterspotify.catalog import get_or_create_album, get_or_create_artist, reindex_tracks
from betterspotify.downloader import Downloader, DownloadError, VideoInfo
from betterspotify.errors import AppError
from betterspotify.events import Event, EventPublisher
from betterspotify.importer import PreviewCache, get_video_info, refresh_job
from betterspotify.matching import (
    AUTO_SELECT_SCORE,
    KNOWN_SCORE,
    SEARCH_RESULTS,
    default_query,
    score_candidate,
)
from betterspotify.metadata import title_with_guests
from betterspotify.models import (
    ImportJob,
    ImportJobItem,
    Playlist,
    SpotifyImport,
    SpotifyImportTrack,
    SpotifyTrackMatch,
    Track,
    User,
    utcnow,
)
from betterspotify.playlists import add_tracks
from betterspotify.schemas import ApiModel, UtcDateTime
from betterspotify.spotify import SpotifyError, SpotifyPlaylist
from betterspotify.visibility import existing_track_ids, usable_tracks, visible_to
from betterspotify.youtube_url import UrlError, parse_youtube_url

CandidateSource = Literal["search", "known", "link"]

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
    added_at: UtcDateTime | None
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


def _parse_source_added_at(value: str | None) -> datetime | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(UTC).replace(tzinfo=None)
    return parsed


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
            source_added_at=_parse_source_added_at(track.added_at),
            search_status="pending",
            candidates=[],
        )
        for position, track in enumerate(playlist.tracks)
    ]
    db.add(imp)
    db.commit()
    return imp


def refresh_spotify_import(db: Session, imp: SpotifyImport) -> None:
    """Recount: `searched` = tracks not pending, `total` = all tracks; a
    `searching` import becomes `review` once no track is pending; `imported` never changes."""
    db.flush()
    # Counted by the database: this runs after every search, and there can be thousands of tracks.
    statement = select(func.count(), func.count().filter(SpotifyImportTrack.search_status == "pending"))
    total, pending = db.execute(statement.where(SpotifyImportTrack.import_id == imp.id)).one()
    imp.total = total
    imp.searched = total - pending
    if imp.status == "searching" and pending == 0:
        imp.status = "review"


def get_own_import(db: Session, import_id: int, user: User) -> SpotifyImport:
    imp = db.get(SpotifyImport, import_id)
    if imp is None or imp.user_id != user.id:
        raise AppError(404, "spotify_import_not_found", "Spotify import not found")
    return imp


def import_out(imp: SpotifyImport) -> SpotifyImportOut:
    return SpotifyImportOut.model_validate(imp)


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
        added_at=row.source_added_at,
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


def track_out(db: Session, user_id: int, row: SpotifyImportTrack) -> SpotifyImportTrackOut:
    youtube_ids = [candidate["youtube_id"] for candidate in row.candidates]
    return _track_out(row, existing_track_ids(db, user_id, youtube_ids))


def _candidate_ids(imp: SpotifyImport) -> list[str]:
    ids: list[str] = []
    for row in imp.tracks:
        for candidate in row.candidates:
            youtube_id = candidate.get("youtube_id")
            if isinstance(youtube_id, str):
                ids.append(youtube_id)
    return ids


def import_detail_out(db: Session, imp: SpotifyImport) -> SpotifyImportDetailOut:
    existing = existing_track_ids(db, imp.user_id, _candidate_ids(imp))
    tracks = [_track_out(row, existing) for row in sorted(imp.tracks, key=lambda item: item.position)]
    return SpotifyImportDetailOut(**import_out(imp).model_dump(), tracks=tracks)


def candidate_dict(video: VideoInfo, row: SpotifyImportTrack, source: CandidateSource) -> dict[str, Any]:
    breakdown = score_candidate(row.title, row.artists, row.album, row.duration_ms, video)
    return {
        "youtube_id": video.youtube_id,
        "title": video.title,
        "channel": video.channel,
        "duration_s": video.duration_s,
        "thumbnail_url": video.thumbnail_url,
        "source": source,
        "score": breakdown.total,
        "breakdown": {
            "title": breakdown.title,
            "artist": breakdown.artist,
            "duration": breakdown.duration,
            "channel": breakdown.channel,
            "penalty": breakdown.penalty,
        },
        "penalty_words": list(breakdown.penalty_words),
    }


def _known_candidate(db: Session, user_id: int, row: SpotifyImportTrack) -> dict[str, Any] | None:
    if row.spotify_track_id is None:
        return None
    match = db.get(SpotifyTrackMatch, row.spotify_track_id)
    if match is None:
        return None
    track = db.scalar(select(Track).where(Track.youtube_id == match.youtube_id, visible_to(user_id)).limit(1))
    if track is None:
        return None
    raw: dict[str, Any] = {
        "id": track.youtube_id,
        "title": track.source_title,
        "channel": track.source_channel,
    }
    if track.duration_s is not None:
        raw["duration"] = track.duration_s
    video = VideoInfo(
        youtube_id=track.youtube_id,
        title=track.source_title,
        channel=track.source_channel,
        duration_s=track.duration_s,
        thumbnail_url=None,
        raw=raw,
    )
    candidate = candidate_dict(video, row, "known")
    candidate["score"] = KNOWN_SCORE
    return candidate


def search_candidates(
    db: Session,
    downloader: Downloader,
    user_id: int,
    row: SpotifyImportTrack,
    query: str | None,
) -> None:
    """Search YouTube Music for one Spotify import track and update `row` without
    committing: known matches skip the search, otherwise the candidates are scored and sorted."""
    if query is None:
        known = _known_candidate(db, user_id, row)
        if known is not None:
            row.candidates = [known]
            row.selected_youtube_id = known["youtube_id"]
            row.search_status = "done"
            row.error_code = None
            row.query = None
            return

    stripped = query.strip() if query is not None else ""
    q = stripped if stripped else default_query(row.title, row.artists)
    try:
        results = downloader.search(q, SEARCH_RESULTS)
    except DownloadError as exc:
        row.search_status = "failed"
        row.error_code = exc.code
        row.query = q
        return
    link_candidates = [item for item in row.candidates if item.get("source") == "link"]
    link_ids = {item["youtube_id"] for item in link_candidates}
    candidates = [
        *link_candidates,
        *(candidate_dict(video, row, "search") for video in results if video.youtube_id not in link_ids),
    ]
    candidates.sort(key=lambda item: item.get("score", 0), reverse=True)
    row.candidates = candidates
    row.query = q
    row.search_status = "done"
    row.error_code = None
    selected = row.selected_youtube_id
    keeps_link = any(
        item.get("source") == "link" and item.get("youtube_id") == selected for item in candidates
    )
    if keeps_link:
        row.selected_youtube_id = selected
    elif candidates and candidates[0].get("score", 0) >= AUTO_SELECT_SCORE:
        row.selected_youtube_id = candidates[0]["youtube_id"]
    else:
        row.selected_youtube_id = None


def get_own_track(db: Session, imp: SpotifyImport, track_id: int) -> SpotifyImportTrack:
    row = db.get(SpotifyImportTrack, track_id)
    if row is not None and row.import_id == imp.id:
        return row
    raise AppError(404, "spotify_import_not_found", "Spotify import not found")


def select_candidate(row: SpotifyImportTrack, youtube_id: str | None) -> None:
    if youtube_id is None:
        row.selected_youtube_id = None
        return
    if not any(item.get("youtube_id") == youtube_id for item in row.candidates):
        raise AppError(400, "not_a_candidate", "The video is not a candidate of this track")
    row.selected_youtube_id = youtube_id


def add_link_candidate(
    db: Session,
    downloader: Downloader,
    cache: PreviewCache,
    row: SpotifyImportTrack,
    url: str,
) -> None:
    try:
        ref = parse_youtube_url(url)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc
    if ref.kind == "playlist":
        raise AppError(400, "unsupported_url", "Not a single YouTube video link")
    if ref.video_id is None:
        raise AppError(400, "unsupported_url", "Not a single YouTube video link")
    try:
        info = get_video_info(downloader, cache, ref.video_id)
    except DownloadError as exc:
        raise AppError(422, exc.code, exc.detail) from exc
    candidate = candidate_dict(info, row, "link")
    kept = [item for item in row.candidates if item.get("youtube_id") != info.youtube_id]
    kept.append(candidate)
    kept.sort(key=lambda item: item.get("score", 0), reverse=True)
    row.candidates = kept
    row.selected_youtube_id = info.youtube_id
    row.search_status = "done"
    row.error_code = None


def spotify_import_event(imp: SpotifyImport) -> Event:
    """Only for the user: whether the songs become private is decided at the end of the review."""
    data = import_out(imp).model_dump(mode="json")
    return Event("spotify_import", data, user_id=imp.user_id, private=True)


def publish_spotify_events(
    events: EventPublisher,
    db: Session,
    imp: SpotifyImport,
    row: SpotifyImportTrack,
) -> None:
    events.publish(
        Event(
            type="spotify_import_track",
            data={
                "import_id": imp.id,
                "track": track_out(db, imp.user_id, row).model_dump(mode="json"),
            },
            user_id=imp.user_id,
            private=True,
        )
    )
    events.publish(spotify_import_event(imp))


class SpotifyImportLinkRequest(BaseModel):
    url: str


class SpotifyConfirmRequest(BaseModel):
    private: bool | None = None  # None: the default of the user


class SpotifyTrackSelectRequest(BaseModel):
    selected_youtube_id: str | None


class SpotifyTrackSearchRequest(BaseModel):
    query: str | None = None


def _selected_candidate(row: SpotifyImportTrack) -> dict[str, Any]:
    for candidate in row.candidates:
        if candidate.get("youtube_id") == row.selected_youtube_id:
            return candidate
    raise AppError(400, "nothing_selected", "No candidate is selected for this track")


def _upsert_match(db: Session, spotify_track_id: str, youtube_id: str) -> None:
    match = db.get(SpotifyTrackMatch, spotify_track_id)
    if match is None:
        db.add(
            SpotifyTrackMatch(spotify_track_id=spotify_track_id, youtube_id=youtube_id, updated_at=utcnow())
        )
        db.flush()
    else:
        match.youtube_id = youtube_id
        match.updated_at = utcnow()


def confirm_spotify_import(
    db: Session, user: User, imp: SpotifyImport, private: bool
) -> tuple[ImportJob, list[Track]]:
    """Turn a reviewed Spotify import into a new private playlist and one import job:
    one item per selected track in Spotify order; known library tracks are reused, failed ones reset and new
    ones created as pending tracks with Spotify metadata. Confirmed picks with a Spotify id are remembered for
    everybody, unless the track is private.
    Commits; returns the job and the tracks that were created or reset (for track events)."""
    if imp.status == "imported":
        raise AppError(409, "spotify_import_done", "Spotify import was already imported")
    if imp.status == "searching":
        raise AppError(409, "spotify_import_not_ready", "The search is still running")
    selected_rows = [
        row
        for row in sorted(imp.tracks, key=lambda item: item.position)
        if row.selected_youtube_id is not None
    ]
    if not selected_rows:
        raise AppError(400, "nothing_selected", "No track has a selected candidate")

    now = utcnow()
    playlist = Playlist(
        owner_id=user.id,
        name=imp.name[:100] or "Spotify playlist",
        visibility="private",
        source_spotify_playlist_id=imp.spotify_playlist_id,
        created_at=now,
        updated_at=now,
    )
    db.add(playlist)
    db.flush()
    job = ImportJob(
        user_id=user.id,
        url=imp.url,
        type="playlist",
        title=imp.name,
        status="queued",
        playlist_id=playlist.id,
        private=private,
        created_at=utcnow(),
    )
    db.add(job)
    db.flush()

    selected_ids = [row.selected_youtube_id for row in selected_rows if row.selected_youtube_id is not None]
    existing = usable_tracks(db, user.id, selected_ids, private)
    created_or_reset: list[Track] = []
    playlist_track_ids: list[int] = []
    for item_position, row in enumerate(selected_rows):
        youtube_id = row.selected_youtube_id
        assert youtube_id is not None
        candidate = _selected_candidate(row)
        track = existing.get(youtube_id)
        if track is None:
            artist = get_or_create_artist(db, row.artists[0])
            album = get_or_create_album(db, artist, row.album, row.year) if row.album else None
            duration_s = round(row.duration_ms / 1000) if row.duration_ms else candidate["duration_s"]
            track = Track(
                youtube_id=youtube_id,
                title=title_with_guests(row.title, row.artists[0]),
                artist=artist,
                album=album,
                year=row.year,
                duration_s=duration_s,
                status="pending",
                needs_metadata=False,
                source_title=candidate["title"],
                source_channel=candidate["channel"],
                added_by=user.id,
                added_at=utcnow(),
                private_to=user.id if private else None,
            )
            db.add(track)
            db.flush()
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
        existing[youtube_id] = track
        playlist_track_ids.append(track.id)
        db.add(
            ImportJobItem(
                job_id=job.id,
                position=item_position,
                youtube_id=youtube_id,
                title=row.title,
                track_id=track.id,
                status=item_status,
            )
        )
        if row.spotify_track_id is not None and track.private_to is None:
            _upsert_match(db, row.spotify_track_id, track.youtube_id)
    db.flush()
    added_dates = [row.source_added_at or now for row in selected_rows]
    add_tracks(db, playlist, playlist_track_ids, user, added_at=added_dates)
    refresh_job(job)
    reindex_tracks(db, [track.id for track in created_or_reset])
    imp.status = "imported"
    imp.job_id = job.id
    imp.playlist_id = playlist.id
    db.commit()
    return job, created_or_reset
