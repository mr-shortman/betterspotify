"""Changing who sees a track: a private one becomes shared, a shared one private."""

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session, aliased

from homejam import catalog
from homejam.config import Settings
from homejam.errors import AppError
from homejam.models import (
    ImportJob,
    ImportJobItem,
    Like,
    PlayHistory,
    Playlist,
    PlaylistTrack,
    Track,
    TrackDescription,
    User,
)

_AUDIO_FIELDS = (
    "status",
    "error_code",
    "error",
    "file_path",
    "file_size",
    "source_audio",
    "recording_id",
    "isrc",
    "codec",
    "bitrate",
    "duration_s",
    "loudness_lufs",
    "gain_db",
    "cover_id",
    "cover_hue",
    "cover_saturation",
    "needs_metadata",
)


def make_shared(db: Session, settings: Settings, track: Track) -> Track:
    """Everybody sees the private `track` from now on. Commits; returns the shared track, which is
    another one when the library has the same source meanwhile."""
    return _move(db, settings, track, None)


def make_private(db: Session, settings: Settings, track: Track, user: User) -> Track:
    """Only `user` sees the shared `track` from now on. That must not take it away from anybody: it has to be
    their own import, and nobody else may have it in their likes or playlists. Commits; returns the private
    track, which is another one when the user already had the same source in private."""
    if track.added_by != user.id:
        raise AppError(403, "forbidden", "Only the importer can make this track private")
    if _is_used_by_others(db, track, user):
        raise AppError(409, "track_used_by_others", "Others have this track in their likes or playlists")
    _require_idle(db, track)
    # The imports of others forget it, so they neither show it nor load it again.
    foreign_jobs = select(ImportJob.id).where(ImportJob.user_id != user.id)
    db.execute(
        update(ImportJobItem)
        .where(ImportJobItem.track_id == track.id, ImportJobItem.job_id.in_(foreign_jobs))
        .values(track_id=None)
    )
    return _move(db, settings, track, user.id)


def _is_used_by_others(db: Session, track: Track, user: User) -> bool:
    liked = select(Like.track_id).where(Like.track_id == track.id, Like.user_id != user.id)
    listed = (
        select(PlaylistTrack.track_id)
        .join(Playlist, Playlist.id == PlaylistTrack.playlist_id)
        .where(
            PlaylistTrack.track_id == track.id,
            or_(Playlist.owner_id != user.id, PlaylistTrack.added_by != user.id),
        )
    )
    return any(db.scalar(statement.limit(1)) is not None for statement in (liked, listed))


def _require_idle(db: Session, track: Track) -> None:
    """The worker must not load the track while it changes sides."""
    active = select(ImportJobItem.id).where(
        ImportJobItem.track_id == track.id, ImportJobItem.status.in_(("queued", "downloading", "processing"))
    )
    if track.status not in ("ready", "failed") or db.scalar(active.limit(1)) is not None:
        raise AppError(409, "track_busy", "Track is being downloaded")


def _move(db: Session, settings: Settings, track: Track, private_to: int | None) -> Track:
    _require_idle(db, track)
    twin = db.scalar(
        select(Track).where(Track.youtube_id == track.youtube_id, Track.private_to == private_to)
    )
    if twin is None:
        track.private_to = private_to
        track.temporary_until = None
        db.commit()
        return track
    if twin.status != "ready" and track.status == "ready":
        _require_idle(db, twin)
        for name in _AUDIO_FIELDS:
            setattr(twin, name, getattr(track, name))
    elif twin.source_audio is None and track.source_audio is not None:
        # Both have the same source, but only the import of `track` kept and measured the original.
        twin.source_audio = track.source_audio
        twin.recording_id = twin.recording_id or track.recording_id
        twin.isrc = twin.isrc or track.isrc
    _hand_over(db, track.id, twin.id)
    catalog.delete_tracks(db, settings, [track])
    db.commit()
    return twin


def _hand_over(db: Session, source_id: int, target_id: int) -> None:
    """Likes, playlists, plays, imports and the own description of one track go to another one. Where both
    are, the target stays and the entry of the source goes with it."""
    liked = select(Like.user_id).where(Like.track_id == target_id)
    listed = select(PlaylistTrack.playlist_id).where(PlaylistTrack.track_id == target_id)
    other = aliased(TrackDescription)
    described = select(other.track_id).where(other.track_id == target_id).exists()
    for statement in (
        update(Like).where(Like.track_id == source_id, Like.user_id.not_in(liked)),
        update(PlaylistTrack).where(
            PlaylistTrack.track_id == source_id, PlaylistTrack.playlist_id.not_in(listed)
        ),
        update(TrackDescription).where(TrackDescription.track_id == source_id, ~described),
        update(PlayHistory).where(PlayHistory.track_id == source_id),
        update(ImportJobItem).where(ImportJobItem.track_id == source_id),
    ):
        db.execute(statement.values(track_id=target_id).execution_options(synchronize_session=False))
