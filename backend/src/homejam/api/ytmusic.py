"""YouTube Music catalog endpoints: search, album and artist
details, and the import of whole albums and artists."""

from collections.abc import Sequence
from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from homejam.api.imports import publish_import
from homejam.db import get_db
from homejam.errors import AppError
from homejam.importer import JobDetailOut, job_detail_out
from homejam.models import User
from homejam.schemas import ApiModel
from homejam.security import current_user
from homejam.visibility import existing_track_ids, wants_private
from homejam.ytmusic import (
    ALBUM_ID_RE,
    CHANNEL_ID_RE,
    YtmArtistRef,
    YtmRelease,
    YtmTrack,
    YtMusicClient,
    YtMusicError,
)
from homejam.ytmusic_import import (
    MAX_IMPORT_RELEASES,
    import_album,
    import_artist,
    ytmusic_app_error,
)
from homejam.ytmusic_library import Imported, ReleaseLookup, imported_releases, remember_releases

router = APIRouter(prefix="/api/ytmusic", tags=["ytmusic"])

MAX_QUERY_LENGTH = 200


def get_ytmusic(request: Request) -> YtMusicClient:
    client: YtMusicClient = request.app.state.ytmusic
    return client


class YtmTrackOut(ApiModel):
    youtube_id: str | None
    title: str
    artists: list[str]
    artist_ids: list[str | None]
    album: str | None
    duration_s: int | None
    thumbnail_url: str | None
    existing_track_id: int | None


class YtmReleaseOut(ApiModel):
    browse_id: str
    title: str
    artists: list[str]
    artist_ids: list[str | None]
    kind: Literal["album", "ep", "single"]
    year: int | None
    thumbnail_url: str | None


class YtmAlbumOut(YtmReleaseOut):
    tracks: list[YtmTrackOut]


class YtmArtistRefOut(ApiModel):
    channel_id: str
    name: str
    thumbnail_url: str | None


class YtmArtistReleaseOut(YtmReleaseOut):
    # What the library of the user has of it; None: nothing, or nothing that is known yet.
    imported: Imported | None


class YtmArtistOut(ApiModel):
    channel_id: str
    name: str
    releases: list[YtmArtistReleaseOut]
    truncated: bool
    max_import_releases: int


class YtmSearchOut(ApiModel):
    songs: list[YtmTrackOut]
    albums: list[YtmReleaseOut]
    artists: list[YtmArtistRefOut]


class AlbumImportRequest(BaseModel):
    private: bool | None = None  # None: the default of the user


class ArtistImportRequest(AlbumImportRequest):
    album_ids: list[str] = Field(min_length=1, max_length=MAX_IMPORT_RELEASES)


def _artist_ids(item: YtmTrack | YtmRelease) -> list[str | None]:
    return list(item.artist_ids) or [None] * len(item.artists)


def _track_outs(db: Session, user: User, tracks: Sequence[YtmTrack]) -> list[YtmTrackOut]:
    ids = [track.youtube_id for track in tracks if track.youtube_id is not None]
    existing = existing_track_ids(db, user.id, ids)
    return [
        YtmTrackOut(
            youtube_id=track.youtube_id,
            title=track.title,
            artists=list(track.artists),
            artist_ids=_artist_ids(track),
            album=track.album,
            duration_s=track.duration_s,
            thumbnail_url=track.thumbnail_url,
            existing_track_id=existing.get(track.youtube_id) if track.youtube_id is not None else None,
        )
        for track in tracks
    ]


def _release_out(release: YtmRelease) -> YtmReleaseOut:
    return YtmReleaseOut(
        browse_id=release.browse_id,
        title=release.title,
        artists=list(release.artists),
        artist_ids=_artist_ids(release),
        kind=release.kind,
        year=release.year,
        thumbnail_url=release.thumbnail_url,
    )


def _artist_ref_out(artist: YtmArtistRef) -> YtmArtistRefOut:
    return YtmArtistRefOut(channel_id=artist.channel_id, name=artist.name, thumbnail_url=artist.thumbnail_url)


def _check_album_id(browse_id: str) -> str:
    if not ALBUM_ID_RE.fullmatch(browse_id):
        raise AppError(404, "ytmusic_not_found", "Not a YouTube Music album id")
    return browse_id


def _check_channel_id(channel_id: str) -> str:
    if not CHANNEL_ID_RE.fullmatch(channel_id):
        raise AppError(404, "ytmusic_not_found", "Not a YouTube Music artist id")
    return channel_id


AlbumId = Annotated[str, Depends(_check_album_id)]
ChannelId = Annotated[str, Depends(_check_channel_id)]


@router.get("/search", response_model=YtmSearchOut)
def search_ytmusic(
    q: str = Query("", max_length=MAX_QUERY_LENGTH),
    db: Session = Depends(get_db),
    client: YtMusicClient = Depends(get_ytmusic),
    user: User = Depends(current_user),
) -> YtmSearchOut:
    query = q.strip()
    if not query:
        return YtmSearchOut(songs=[], albums=[], artists=[])
    try:
        result = client.search(query)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc
    return YtmSearchOut(
        songs=_track_outs(db, user, result.songs),
        albums=[_release_out(release) for release in result.albums],
        artists=[_artist_ref_out(artist) for artist in result.artists],
    )


@router.get("/albums/{browse_id}", response_model=YtmAlbumOut)
def get_ytmusic_album(
    browse_id: AlbumId,
    db: Session = Depends(get_db),
    client: YtMusicClient = Depends(get_ytmusic),
    user: User = Depends(current_user),
) -> YtmAlbumOut:
    try:
        album = client.album(browse_id)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc
    remember_releases(db, [album])
    db.commit()
    return YtmAlbumOut(**_release_out(album.release).model_dump(), tracks=_track_outs(db, user, album.tracks))


@router.post("/albums/{browse_id}/import", response_model=JobDetailOut, status_code=201)
def import_ytmusic_album(
    browse_id: AlbumId,
    request: Request,
    body: AlbumImportRequest | None = None,
    db: Session = Depends(get_db),
    client: YtMusicClient = Depends(get_ytmusic),
    user: User = Depends(current_user),
) -> JobDetailOut:
    try:
        album = client.album(browse_id)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc
    job, tracks = import_album(db, user, album, wants_private(user, body.private if body else None))
    publish_import(request, job, tracks)
    return job_detail_out(job)


@router.get("/artists/{channel_id}", response_model=YtmArtistOut)
def get_ytmusic_artist(
    channel_id: ChannelId,
    request: Request,
    background: BackgroundTasks,
    db: Session = Depends(get_db),
    client: YtMusicClient = Depends(get_ytmusic),
    user: User = Depends(current_user),
) -> YtmArtistOut:
    try:
        artist = client.artist(channel_id)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc
    imported, unknown = imported_releases(db, user.id, artist)
    if unknown:
        lookup: ReleaseLookup = request.app.state.release_lookup
        background.add_task(lookup.run, client, user.id, unknown)
    # The lookup can take a minute and must not hold a connection of the database for so long.
    db.close()
    return YtmArtistOut(
        channel_id=artist.channel_id,
        name=artist.name,
        releases=[
            YtmArtistReleaseOut(
                **_release_out(release).model_dump(), imported=imported.get(release.browse_id)
            )
            for release in artist.releases
        ],
        truncated=artist.truncated,
        max_import_releases=MAX_IMPORT_RELEASES,
    )


@router.post("/artists/{channel_id}/import", response_model=JobDetailOut, status_code=201)
def import_ytmusic_artist(
    body: ArtistImportRequest,
    channel_id: ChannelId,
    request: Request,
    db: Session = Depends(get_db),
    client: YtMusicClient = Depends(get_ytmusic),
    user: User = Depends(current_user),
) -> JobDetailOut:
    try:
        artist = client.artist(channel_id)
        private = wants_private(user, body.private)
        job, tracks = import_artist(db, client, user, artist, body.album_ids, private)
    except YtMusicError as exc:
        raise ytmusic_app_error(exc) from exc
    publish_import(request, job, tracks)
    return job_detail_out(job)
