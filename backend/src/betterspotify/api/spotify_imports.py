"""Spotify import endpoints (SPEC §3.6, appendix B "Spotify imports"): create from link or CSV,
list, detail and delete."""

from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.db import get_db
from betterspotify.errors import AppError
from betterspotify.models import SpotifyImport, User
from betterspotify.security import current_user
from betterspotify.spotify import (
    SpotifyClient,
    SpotifyError,
    canonical_playlist_url,
    parse_spotify_csv,
    parse_spotify_playlist_url,
)
from betterspotify.spotify_import import (
    SpotifyImportDetailOut,
    SpotifyImportLinkRequest,
    SpotifyImportOut,
    create_spotify_import,
    get_own_import,
    import_detail_out,
    import_out,
    spotify_app_error,
)
from betterspotify.youtube_url import UrlError

router = APIRouter(prefix="/api/spotify-imports", tags=["spotify-imports"])

# 2 MB CSV; one byte more means the upload is too large (SPEC appendix B).
MAX_CSV_BYTES = 2 * 1024 * 1024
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
            raise AppError(413, "too_large", "CSV file must be at most 2 MB")
    return b"".join(chunks)


@router.post("", response_model=SpotifyImportDetailOut, status_code=201)
def create_spotify_import_from_link(
    body: SpotifyImportLinkRequest,
    request: Request,
    db: Session = Depends(get_db),
    client: SpotifyClient = Depends(get_spotify_client),
    user: User = Depends(current_user),
) -> SpotifyImportDetailOut:
    try:
        playlist_id = parse_spotify_playlist_url(body.url)
    except UrlError as exc:
        raise AppError(400, exc.code, str(exc)) from exc
    try:
        playlist = client.fetch_playlist(playlist_id)
    except SpotifyError as exc:
        raise spotify_app_error(exc) from exc
    imp = create_spotify_import(
        db,
        user,
        playlist,
        source="link",
        url=canonical_playlist_url(playlist_id),
    )
    request.app.state.matcher.wake()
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
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> None:
    imp = get_own_import(db, import_id, user)
    db.delete(imp)
    db.commit()
