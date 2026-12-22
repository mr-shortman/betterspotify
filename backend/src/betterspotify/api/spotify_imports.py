"""Spotify import endpoints: create from link or CSV,
list, detail and delete."""

from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.api.imports import get_downloader, get_preview_cache
from betterspotify.api.playlists import publish_playlist
from betterspotify.db import get_db
from betterspotify.downloader import Downloader
from betterspotify.errors import AppError
from betterspotify.events import Event, EventPublisher, publish_changed
from betterspotify.importer import JobDetailOut, PreviewCache, job_detail_out, job_out
from betterspotify.models import Playlist, SpotifyImport, SpotifyImportTrack, User
from betterspotify.security import current_user
from betterspotify.spotify import (
    SpotifyClient,
    SpotifyError,
    canonical_artist_url,
    canonical_playlist_url,
    parse_spotify_artist_url,
    parse_spotify_csv,
    parse_spotify_playlist_url,
)
from betterspotify.spotify_import import (
    SpotifyImportDetailOut,
    SpotifyImportLinkRequest,
    SpotifyImportOut,
    SpotifyImportTrackOut,
    SpotifyTrackSearchRequest,
    SpotifyTrackSelectRequest,
    add_link_candidate,
    confirm_spotify_import,
    create_spotify_import,
    get_own_import,
    get_own_track,
    import_detail_out,
    import_out,
    publish_spotify_events,
    refresh_spotify_import,
    search_candidates,
    select_candidate,
    spotify_app_error,
    track_out,
)
from betterspotify.worker import Worker
from betterspotify.youtube_url import UrlError

router = APIRouter(prefix="/api/spotify-imports", tags=["spotify-imports"])

# No limit for playlists (that is more than 100,000 tracks), only for files that are something else.
MAX_CSV_BYTES = 50 * 1024 * 1024
LIST_LIMIT = 50


def get_spotify_client(request: Request) -> SpotifyClient:
    client: SpotifyClient = request.app.state.spotify_client
    return client


async def _read_csv(file: UploadFile) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while chunk := await file.read(64 * 1024):
        chunks.append(chunk)
        total += len(chunk)
        if total > MAX_CSV_BYTES:
            raise AppError(413, "too_large", "CSV file must be at most 50 MB")
    return b"".join(chunks)


@router.post("", response_model=SpotifyImportDetailOut, status_code=201)
def create_spotify_import_from_link(
    body: SpotifyImportLinkRequest,
    request: Request,
    db: Session = Depends(get_db),
    client: SpotifyClient = Depends(get_spotify_client),
    user: User = Depends(current_user),
) -> SpotifyImportDetailOut:
    artist_id: str | None = None
    playlist_id: str | None = None
    try:
        playlist_id = parse_spotify_playlist_url(body.url)
    except UrlError as playlist_error:
        try:
            artist_id = parse_spotify_artist_url(body.url)
        except UrlError:
            raise AppError(400, playlist_error.code, str(playlist_error)) from playlist_error
    try:
        if artist_id is not None:
            playlist = client.fetch_artist(artist_id)
            canonical_url = canonical_artist_url(artist_id)
        else:
            assert playlist_id is not None
            playlist = client.fetch_playlist(playlist_id)
            canonical_url = canonical_playlist_url(playlist_id)
    except SpotifyError as exc:
        raise spotify_app_error(exc) from exc
    imp = create_spotify_import(
        db,
        user,
        playlist,
        source="link",
        url=canonical_url,
    )
    request.app.state.matcher.wake()
    publish_changed(request, "spotify_imports", user.id)
    return import_detail_out(db, imp)


@router.post("/csv", response_model=SpotifyImportDetailOut, status_code=201)
async def create_spotify_import_from_csv(
    request: Request,
    file: UploadFile = File(...),
    name: str | None = Form(None),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SpotifyImportDetailOut:
    data = await _read_csv(file)
    filename = file.filename or "playlist.csv"
    form_name = name.strip() if name is not None else ""
    playlist_name = form_name or Path(filename).stem.strip() or "Spotify playlist"
    try:
        playlist = parse_spotify_csv(data, playlist_name)
    except SpotifyError as exc:
        raise spotify_app_error(exc) from exc
    imp = create_spotify_import(db, user, playlist, source="csv", url=filename)
    request.app.state.matcher.wake()
    publish_changed(request, "spotify_imports", user.id)
    return import_detail_out(db, imp)


@router.get("", response_model=list[SpotifyImportOut])
def list_spotify_imports(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[SpotifyImportOut]:
    statement = (
        select(SpotifyImport)
        .where(SpotifyImport.user_id == user.id)
        .order_by(SpotifyImport.id.desc())
        .limit(LIST_LIMIT)
    )
    return [import_out(imp) for imp in db.scalars(statement)]


@router.get("/{import_id}", response_model=SpotifyImportDetailOut)
def get_spotify_import(
    import_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SpotifyImportDetailOut:
    imp = get_own_import(db, import_id, user)
    return import_detail_out(db, imp)


@router.delete("/{import_id}", status_code=204)
def delete_spotify_import(
    import_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    imp = get_own_import(db, import_id, user)
    db.delete(imp)
    db.commit()
    publish_changed(request, "spotify_imports", user.id)


def _editable_track(db: Session, imp: SpotifyImport, track_id: int) -> SpotifyImportTrack:
    row = get_own_track(db, imp, track_id)
    if imp.status == "imported":
        raise AppError(409, "spotify_import_done", "Spotify import was already imported")
    return row


def _finish_track_action(
    request: Request, db: Session, imp: SpotifyImport, row: SpotifyImportTrack
) -> SpotifyImportTrackOut:
    refresh_spotify_import(db, imp)
    db.commit()
    events: EventPublisher = request.app.state.events
    publish_spotify_events(events, db, imp, row)
    return track_out(db, row)


@router.patch("/{import_id}/tracks/{track_id}", response_model=SpotifyImportTrackOut)
def select_spotify_import_candidate(
    import_id: int,
    track_id: int,
    body: SpotifyTrackSelectRequest,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SpotifyImportTrackOut:
    imp = get_own_import(db, import_id, user)
    row = _editable_track(db, imp, track_id)
    select_candidate(row, body.selected_youtube_id)
    return _finish_track_action(request, db, imp, row)


@router.post("/{import_id}/tracks/{track_id}/search", response_model=SpotifyImportTrackOut)
def search_spotify_import_track(
    import_id: int,
    track_id: int,
    body: SpotifyTrackSearchRequest,
    request: Request,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    user: User = Depends(current_user),
) -> SpotifyImportTrackOut:
    imp = get_own_import(db, import_id, user)
    row = _editable_track(db, imp, track_id)
    search_candidates(db, downloader, row, body.query or None)
    return _finish_track_action(request, db, imp, row)


@router.post("/{import_id}/tracks/{track_id}/link", response_model=SpotifyImportTrackOut)
def link_spotify_import_track(
    import_id: int,
    track_id: int,
    body: SpotifyImportLinkRequest,
    request: Request,
    db: Session = Depends(get_db),
    downloader: Downloader = Depends(get_downloader),
    cache: PreviewCache = Depends(get_preview_cache),
    user: User = Depends(current_user),
) -> SpotifyImportTrackOut:
    imp = get_own_import(db, import_id, user)
    row = _editable_track(db, imp, track_id)
    add_link_candidate(db, downloader, cache, row, body.url)
    return _finish_track_action(request, db, imp, row)


@router.post("/{import_id}/confirm", response_model=JobDetailOut, status_code=201)
def confirm_spotify_import_route(
    import_id: int,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> JobDetailOut:
    imp = get_own_import(db, import_id, user)
    job, tracks = confirm_spotify_import(db, user, imp)
    bus: EventPublisher = request.app.state.events
    bus.publish(Event(type="job", data=job_out(job).model_dump(mode="json"), user_id=user.id))
    for track in tracks:
        bus.publish(
            Event(type="track", data={"id": track.id, "youtube_id": track.youtube_id, "status": track.status})
        )
    bus.publish(
        Event(type="spotify_import", data=import_out(imp).model_dump(mode="json"), user_id=imp.user_id)
    )
    playlist = db.get(Playlist, job.playlist_id) if job.playlist_id is not None else None
    if playlist is not None:
        publish_playlist(request, playlist)
    worker: Worker = request.app.state.worker
    worker.wake()
    return job_detail_out(job)
