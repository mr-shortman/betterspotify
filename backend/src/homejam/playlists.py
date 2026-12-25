"""Playlist permissions and output helpers.

A playlist may contain private tracks. Everybody but their owner gets it without them: they are not in counts,
covers or positions, and changes by others leave them where they are."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from homejam.errors import AppError
from homejam.models import (
    Playlist,
    PlaylistFollow,
    PlaylistPlay,
    PlaylistTrack,
    Track,
    User,
    utcnow,
)
from homejam.schemas import ApiModel, TrackOut, UserRefOut, UtcDateTime, track_outs
from homejam.visibility import ID_CHUNK, is_visible, keep_track, visible_to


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


def playlist_heard(db: Session, user_id: int, playlist_id: int, track_id: int, played_at: datetime) -> None:
    """A play was counted while the playlist was playing. Songs the user queued in between are not from it.
    The caller commits."""
    if db.get(PlaylistTrack, (playlist_id, track_id)) is None:
        return
    play = db.get(PlaylistPlay, (user_id, playlist_id))
    if play is None:
        db.add(PlaylistPlay(user_id=user_id, playlist_id=playlist_id, played_at=played_at))
        db.flush()
    else:
        play.played_at = max(play.played_at, played_at)


def _entries(db: Session, playlist: Playlist) -> list[PlaylistTrack]:
    return list(
        db.scalars(
            select(PlaylistTrack)
            .where(PlaylistTrack.playlist_id == playlist.id)
            .order_by(PlaylistTrack.position.asc(), PlaylistTrack.track_id.asc())
            .options(selectinload(PlaylistTrack.track))
        )
    )


def renumber(db: Session, playlist: Playlist) -> None:
    for index, entry in enumerate(_entries(db, playlist)):
        entry.position = index


def add_tracks(
    db: Session,
    playlist: Playlist,
    track_ids: list[int],
    user: User,
    position: int | None = None,
    added_at: list[datetime] | None = None,
) -> tuple[int, int]:
    if added_at is not None and len(added_at) != len(track_ids):
        raise ValueError("added_at must have the same length as track_ids")
    deduped = list(dict.fromkeys(track_ids))
    if deduped:
        found: set[int] = set()
        for start in range(0, len(deduped), ID_CHUNK):
            chunk = deduped[start : start + ID_CHUNK]
            found.update(db.scalars(select(Track.id).where(Track.id.in_(chunk), visible_to(user.id))))
        missing = [track_id for track_id in deduped if track_id not in found]
        if missing:
            raise AppError(404, "track_not_found", "Track not found")
    entries = _entries(db, playlist)
    existing_ids = {entry.track_id for entry in entries}
    new_ids = [track_id for track_id in deduped if track_id not in existing_ids]
    skipped = len(deduped) - len(new_ids)
    if new_ids:
        # `position` counts the entries the user sees.
        visible = [index for index, entry in enumerate(entries) if is_visible(entry.track, user.id)]
        at_end = position is None or position >= len(visible)
        insert_at = len(entries) if at_end else visible[max(0, position or 0)]
        now = utcnow()
        dates: dict[int, datetime] = {}
        if added_at is not None:
            for track_id, date in zip(track_ids, added_at, strict=True):
                dates.setdefault(track_id, date)
        new_entries = [
            PlaylistTrack(
                playlist_id=playlist.id,
                track_id=track_id,
                position=0,
                added_by=user.id,
                added_at=dates.get(track_id, now),
            )
            for track_id in new_ids
        ]
        db.add_all(new_entries)
        # Putting a song of the radio into a playlist keeps it.
        for start in range(0, len(new_ids), ID_CHUNK):
            chunk = new_ids[start : start + ID_CHUNK]
            temporary = select(Track).where(Track.id.in_(chunk), Track.temporary_until.is_not(None))
            for track in db.scalars(temporary).all():
                keep_track(db, track, user.import_private)
        merged = entries[:insert_at] + new_entries + entries[insert_at:]
        for index, entry in enumerate(merged):
            entry.position = index
    touch(playlist)
    db.commit()
    return len(new_ids), skipped


def add_from_playlists(
    db: Session, target: Playlist, sources: Sequence[Playlist], user: User
) -> tuple[int, int]:
    """Appends what the user sees of the sources, in their order. The tracks keep the dates they were added
    at, so that sorting by date still means something; of several dates the first source counts."""
    track_ids: list[int] = []
    dates: list[datetime] = []
    for source in sources:
        rows = db.execute(
            select(PlaylistTrack.track_id, PlaylistTrack.added_at)
            .join(Track, Track.id == PlaylistTrack.track_id)
            .where(PlaylistTrack.playlist_id == source.id, visible_to(user.id))
            .order_by(PlaylistTrack.position.asc(), PlaylistTrack.track_id.asc())
        )
        for track_id, added_at in rows:
            track_ids.append(track_id)
            dates.append(added_at)
    added, _ = add_tracks(db, target, track_ids, user, added_at=dates)
    return added, len(track_ids) - added


def remove_tracks(db: Session, playlist: Playlist, track_ids: list[int], user: User) -> None:
    ids = set(track_ids)
    if not ids:
        return
    entries = list(
        db.scalars(
            select(PlaylistTrack).where(
                PlaylistTrack.playlist_id == playlist.id, PlaylistTrack.track_id.in_(ids)
            )
        )
    )
    for entry in entries:
        if not is_visible(entry.track, user.id):
            continue
        if not can_remove_entry(playlist, entry, user):
            raise AppError(403, "forbidden", "You cannot remove this track from the playlist")
    for entry in entries:
        if is_visible(entry.track, user.id):
            db.delete(entry)
    db.flush()
    renumber(db, playlist)
    touch(playlist)
    db.commit()


def reorder_tracks(db: Session, playlist: Playlist, track_ids: list[int], user: User) -> None:
    entries = _entries(db, playlist)
    visible = {entry.track_id: entry for entry in entries if is_visible(entry.track, user.id)}
    if len(track_ids) != len(visible) or set(track_ids) != set(visible):
        raise AppError(400, "order_mismatch", "The new order must contain exactly the current tracks")
    new_order = iter(track_ids)
    for position, entry in enumerate(entries):
        (visible[next(new_order)] if entry.track_id in visible else entry).position = position
    touch(playlist)
    db.commit()


class PlaylistOut(ApiModel):
    id: int
    name: str
    description: str
    visibility: str
    owner: UserRefOut
    track_count: int
    duration_s: int
    # Cover ids (`Track.cover_id`); the name is older than those.
    cover_youtube_ids: list[str]
    has_custom_cover: bool
    followed: bool
    is_owner: bool
    can_add: bool
    can_reorder: bool
    created_at: UtcDateTime
    updated_at: UtcDateTime
    # By this user, None: never.
    last_played_at: UtcDateTime | None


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
    last_plays = {
        play.playlist_id: play.played_at
        for play in db.scalars(
            select(PlaylistPlay).where(PlaylistPlay.user_id == user.id, PlaylistPlay.playlist_id.in_(ids))
        )
    }
    rows = db.execute(
        select(
            PlaylistTrack.playlist_id,
            Track.cover_id,
            Track.status,
            Track.duration_s,
        )
        .join(Track, Track.id == PlaylistTrack.track_id)
        .where(PlaylistTrack.playlist_id.in_(ids), visible_to(user.id))
        .order_by(PlaylistTrack.playlist_id, PlaylistTrack.position)
    ).all()
    counts: dict[int, int] = {playlist_id: 0 for playlist_id in ids}
    durations: dict[int, int] = {playlist_id: 0 for playlist_id in ids}
    covers: dict[int, list[str]] = {playlist_id: [] for playlist_id in ids}
    for playlist_id, cover_id, status, duration_s in rows:
        counts[playlist_id] += 1
        if status == "ready" and duration_s is not None:
            durations[playlist_id] += duration_s
        if cover_id is not None and len(covers[playlist_id]) < 4 and cover_id not in covers[playlist_id]:
            covers[playlist_id].append(cover_id)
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
            last_played_at=last_plays.get(playlist.id),
        )
        for playlist in playlists
    ]


def playlist_detail_out(db: Session, playlist: Playlist, user: User) -> PlaylistDetailOut:
    base = playlist_outs(db, [playlist], user)[0]
    entries = list(
        db.scalars(
            select(PlaylistTrack)
            .join(Track, Track.id == PlaylistTrack.track_id)
            .where(PlaylistTrack.playlist_id == playlist.id, visible_to(user.id))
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
            position=position,
            added_by=(
                UserRefOut(id=entry.added_by_user.id, username=entry.added_by_user.username)
                if entry.added_by_user is not None
                else None
            ),
            added_at=entry.added_at,
            can_remove=can_remove_entry(playlist, entry, user),
        )
        for position, entry in enumerate(entries)
    ]
    return PlaylistDetailOut(**base.model_dump(), entries=entries_out)
