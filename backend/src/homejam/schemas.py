"""Shared Pydantic output models."""

from collections.abc import Sequence
from datetime import datetime
from typing import Annotated

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, PlainSerializer
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from homejam.models import Album, AlbumFavorite, Artist, Like, Track, User
from homejam.visibility import in_library


def utc_zulu(value: datetime) -> str:
    return value.replace(microsecond=0).isoformat() + "Z"


UtcDateTime = Annotated[datetime, PlainSerializer(utc_zulu, when_used="json")]


class ApiModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserRefOut(ApiModel):
    id: int
    username: str


class UserOut(UserRefOut):
    role: str
    created_at: UtcDateTime


class MeOut(UserOut):
    locale: str | None
    # The API calls it theme; the column is `brightness` (migration 0011).
    theme: str = Field(validation_alias=AliasChoices("brightness", "theme"))
    color: str
    normalize_volume: bool
    crossfade_s: int
    import_private: bool
    show_radios: bool
    smart_shuffle_every: int
    analyze_private: bool


class InviteOut(ApiModel):
    token: str
    url: str
    created_at: UtcDateTime
    expires_at: UtcDateTime


class AdminInviteOut(InviteOut):
    created_by: UserRefOut


class AdminUserOut(UserOut):
    track_count: int


class ArtistRefOut(ApiModel):
    id: int
    name: str


class AlbumRefOut(ApiModel):
    id: int
    title: str


class CoverColorOut(ApiModel):
    hue: int
    saturation: float


class TrackCutOut(ApiModel):
    """Times in the whole audio, which has the id `source_id`; without an end the rest is played."""

    source_id: str
    start_ms: int
    end_ms: int | None


class SourceAudio(ApiModel):
    codec: str
    bitrate_kbps: int | None
    sample_rate: int | None
    bit_depth: int | None
    channels: int | None
    size_bytes: int
    lossless: bool
    flac: bool


class TrackOut(ApiModel):
    source_audio: SourceAudio | None = None
    stream_codec: str | None = None
    stream_bitrate_kbps: int | None = None
    recording_id: str | None = None
    isrc: str | None = None
    id: int
    youtube_id: str
    soundcloud_url: str | None
    uploaded: bool
    private: bool
    # Loaded by the radio; it disappears unless the user keeps it.
    temporary: bool
    cut: TrackCutOut | None
    title: str
    artist: ArtistRefOut
    album: AlbumRefOut | None
    year: int | None
    duration_s: int | None
    status: str
    error_code: str | None
    error: str | None
    # The picture is `/api/covers/{cover_id}`. Apps from before 2026-12-24 only know `has_cover` and ask for
    # it with the `youtube_id`.
    cover_id: str | None
    has_cover: bool
    cover_color: CoverColorOut | None
    gain_db: float | None
    added_by: UserRefOut | None
    added_at: UtcDateTime
    liked: bool
    can_delete: bool
    can_make_private: bool


def track_outs(db: Session, tracks: Sequence[Track], user: User) -> list[TrackOut]:
    """Track outputs with `user`'s like flags; every like is loaded with one query (no N+1 in lists)."""
    track_ids = [track.id for track in tracks]
    liked_ids: set[int] = set()
    if track_ids:
        liked_ids = set(
            db.scalars(select(Like.track_id).where(Like.user_id == user.id, Like.track_id.in_(track_ids)))
        )
    return [_track_out(track, user, liked_ids) for track in tracks]


def track_out(db: Session, track: Track, user: User) -> TrackOut:
    liked_ids = {
        track_id
        for track_id in db.scalars(
            select(Like.track_id).where(Like.user_id == user.id, Like.track_id == track.id)
        )
    }
    return _track_out(track, user, liked_ids)


def _cover_color_out(track: Track) -> CoverColorOut | None:
    if track.cover_hue is None or track.cover_saturation is None:
        return None
    return CoverColorOut(hue=track.cover_hue, saturation=track.cover_saturation)


def _cut_out(track: Track) -> TrackCutOut | None:
    if track.source_id is None:
        return None
    return TrackCutOut(source_id=track.source_id, start_ms=track.cut_start_ms or 0, end_ms=track.cut_end_ms)


def _track_out(track: Track, user: User, liked_ids: set[int]) -> TrackOut:
    added_by = track.added_by_user
    album = track.album
    return TrackOut(
        id=track.id,
        youtube_id=track.youtube_id,
        soundcloud_url=track.soundcloud_url,
        uploaded=track.uploaded,
        source_audio=SourceAudio.model_validate(track.source_audio) if track.source_audio else None,
        stream_codec=track.codec,
        stream_bitrate_kbps=track.bitrate,
        recording_id=track.recording_id,
        isrc=track.isrc,
        private=track.private_to is not None,
        temporary=track.temporary_until is not None,
        cut=_cut_out(track),
        title=track.title,
        artist=ArtistRefOut.model_validate(track.artist),
        album=AlbumRefOut.model_validate(album) if album is not None else None,
        year=track.year,
        duration_s=track.duration_s,
        status=track.status,
        error_code=track.error_code,
        error=track.error,
        cover_id=track.cover_id,
        has_cover=track.cover_id is not None,
        cover_color=_cover_color_out(track),
        gain_db=track.gain_db,
        added_by=UserRefOut.model_validate(added_by) if added_by is not None else None,
        added_at=track.added_at,
        liked=track.id in liked_ids,
        can_delete=user.role == "admin" or track.added_by == user.id,
        can_make_private=track.private_to is None and track.added_by == user.id,
    )


class ArtistOut(ApiModel):
    id: int
    name: str
    track_count: int


class AlbumOut(ApiModel):
    id: int
    title: str
    year: int | None
    artist: ArtistRefOut
    track_count: int
    # A cover id (`Track.cover_id`); the name is older than those.
    cover_youtube_id: str | None
    favorite: bool


class ArtistDetailOut(ArtistOut):
    albums: list[AlbumOut]
    appears_on: list[AlbumOut]
    tracks: list[TrackOut]
    duration_s: int


class AlbumDetailOut(AlbumOut):
    tracks: list[TrackOut]
    duration_s: int


def artist_outs(db: Session, artists: Sequence[Artist], user: User) -> list[ArtistOut]:
    """Artist outputs with the counts of the tracks `user` has; one grouped query for all (no N+1)."""
    ids = [artist.id for artist in artists]
    if not ids:
        return []
    counts = dict(
        db.execute(
            select(Track.artist_id, func.count(Track.id))
            .where(Track.artist_id.in_(ids), in_library(user.id))
            .group_by(Track.artist_id)
        ).all()
    )
    return [
        ArtistOut(id=artist.id, name=artist.name, track_count=counts.get(artist.id, 0)) for artist in artists
    ]


def album_outs(db: Session, albums: Sequence[Album], user: User) -> list[AlbumOut]:
    """Album outputs as `user` sees them, with their favorites, track counts and the first ready cover track;
    grouped queries, no N+1."""
    ids = [album.id for album in albums]
    if not ids:
        return []
    counts = dict(
        db.execute(
            select(Track.album_id, func.count(Track.id))
            .where(Track.album_id.in_(ids), in_library(user.id))
            .group_by(Track.album_id)
        ).all()
    )
    covers: dict[int, str] = {}
    cover_rows = db.execute(
        select(Track.album_id, Track.cover_id)
        .where(
            Track.album_id.in_(ids),
            Track.status == "ready",
            Track.cover_id.is_not(None),
            in_library(user.id),
        )
        .order_by(Track.added_at.asc(), Track.id.asc())
    ).all()
    for album_id, cover_id in cover_rows:
        if album_id is not None and cover_id is not None:
            covers.setdefault(album_id, cover_id)
    favorites = set(
        db.scalars(
            select(AlbumFavorite.album_id).where(
                AlbumFavorite.user_id == user.id, AlbumFavorite.album_id.in_(ids)
            )
        )
    )
    artist_ids = {album.artist_id for album in albums}
    artists = {artist.id: artist for artist in db.scalars(select(Artist).where(Artist.id.in_(artist_ids)))}
    return [
        AlbumOut(
            id=album.id,
            title=album.title,
            year=album.year,
            artist=ArtistRefOut(id=artists[album.artist_id].id, name=artists[album.artist_id].name),
            track_count=counts.get(album.id, 0),
            cover_youtube_id=covers.get(album.id),
            favorite=album.id in favorites,
        )
        for album in albums
    ]
