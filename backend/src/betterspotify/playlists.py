"""Playlist permissions and output helpers (SPEC §2, appendix A, appendix B "Playlists")."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from betterspotify.errors import AppError
from betterspotify.models import (
    Playlist,
    PlaylistFollow,
    PlaylistTrack,
    Track,
    User,
    utcnow,
)
from betterspotify.schemas import ApiModel, TrackOut, UserRefOut, UtcDateTime, track_outs


def can_see(playlist: Playlist, user: User) -> bool:
    return playlist.owner_id == user.id or playlist.visibility in ("shared", "collaborative")


def can_add(playlist: Playlist, user: User) -> bool:
    return playlist.owner_id == user.id or playlist.visibility == "collaborative"


def can_reorder(playlist: Playlist, user: User) -> bool:
    return playlist.owner_id == user.id or playlist.visibility == "collaborative"


def can_remove_entry(playlist: Playlist, entry: PlaylistTrack, user: User) -> bool:
    if playlist.owner_id == user.id:
        return True
    return playlist.visibility == "collaborative" and entry.added_by == user.id


def get_visible_playlist(db: Session, playlist_id: int, user: User) -> Playlist:
    playlist = db.get(Playlist, playlist_id)
    if playlist is None or not can_see(playlist, user):
        raise AppError(404, "playlist_not_found", "Playlist not found")
    return playlist


def require_owner(playlist: Playlist, user: User) -> None:
    if playlist.owner_id != user.id:
        raise AppError(403, "forbidden", "Only the playlist owner can do that")


def touch(playlist: Playlist) -> None:
    playlist.updated_at = utcnow()


class PlaylistOut(ApiModel):
    id: int
    name: str
    description: str
    visibility: str
    owner: UserRefOut
    track_count: int
    duration_s: int
    cover_youtube_ids: list[str]
    has_custom_cover: bool
    followed: bool
    is_owner: bool
    can_add: bool
    can_reorder: bool
    created_at: UtcDateTime
    updated_at: UtcDateTime


class PlaylistEntryOut(ApiModel):
    track: TrackOut
    position: int
    added_by: UserRefOut | None
    added_at: UtcDateTime
    can_remove: bool


class PlaylistDetailOut(PlaylistOut):
    entries: list[PlaylistEntryOut]


def playlist_outs(db: Session, playlists: Sequence[Playlist], user: User) -> list[PlaylistOut]:
    if not playlists:
        return []
    ids = [playlist.id for playlist in playlists]
    owner_ids = {playlist.owner_id for playlist in playlists}
    owners = {owner.id: owner for owner in db.scalars(select(User).where(User.id.in_(owner_ids)))}
    followed_ids = set(
        db.scalars(
            select(PlaylistFollow.playlist_id).where(
                PlaylistFollow.user_id == user.id, PlaylistFollow.playlist_id.in_(ids)
            )
        )
    )
    rows = db.execute(
        select(
            PlaylistTrack.playlist_id,
            Track.youtube_id,
            Track.has_cover,
            Track.status,
            Track.duration_s,
        )
        .join(Track, Track.id == PlaylistTrack.track_id)
        .where(PlaylistTrack.playlist_id.in_(ids))
        .order_by(PlaylistTrack.playlist_id, PlaylistTrack.position)
    ).all()
    counts: dict[int, int] = {playlist_id: 0 for playlist_id in ids}
    durations: dict[int, int] = {playlist_id: 0 for playlist_id in ids}
    covers: dict[int, list[str]] = {playlist_id: [] for playlist_id in ids}
    for playlist_id, youtube_id, has_cover, status, duration_s in rows:
        counts[playlist_id] += 1
        if status == "ready" and duration_s is not None:
            durations[playlist_id] += duration_s
        if has_cover and len(covers[playlist_id]) < 4 and youtube_id not in covers[playlist_id]:
            covers[playlist_id].append(youtube_id)
    return [
        PlaylistOut(
            id=playlist.id,
            name=playlist.name,
            description=playlist.description,
            visibility=playlist.visibility,
            owner=UserRefOut(id=owners[playlist.owner_id].id, username=owners[playlist.owner_id].username),
            track_count=counts[playlist.id],
            duration_s=durations[playlist.id],
            cover_youtube_ids=covers[playlist.id],
            has_custom_cover=playlist.cover_path is not None,
            followed=playlist.id in followed_ids,
            is_owner=playlist.owner_id == user.id,
            can_add=can_add(playlist, user),
            can_reorder=can_reorder(playlist, user),
            created_at=playlist.created_at,
            updated_at=playlist.updated_at,
        )
        for playlist in playlists
    ]


def playlist_detail_out(db: Session, playlist: Playlist, user: User) -> PlaylistDetailOut:
    base = playlist_outs(db, [playlist], user)[0]
    entries = list(
        db.scalars(
            select(PlaylistTrack)
            .where(PlaylistTrack.playlist_id == playlist.id)
            .order_by(PlaylistTrack.position.asc(), PlaylistTrack.track_id.asc())
            .options(
                selectinload(PlaylistTrack.track).selectinload(Track.artist),
                selectinload(PlaylistTrack.track).selectinload(Track.album),
                selectinload(PlaylistTrack.track).selectinload(Track.added_by_user),
                selectinload(PlaylistTrack.added_by_user),
            )
        )
    )
    track_map = {
        track_out.id: track_out for track_out in track_outs(db, [entry.track for entry in entries], user)
    }
    entries_out = [
        PlaylistEntryOut(
            track=track_map[entry.track_id],
            position=entry.position,
            added_by=(
                UserRefOut(id=entry.added_by_user.id, username=entry.added_by_user.username)
                if entry.added_by_user is not None
                else None
            ),
            added_at=entry.added_at,
            can_remove=can_remove_entry(playlist, entry, user),
        )
        for entry in entries
    ]
    return PlaylistDetailOut(**base.model_dump(), entries=entries_out)
