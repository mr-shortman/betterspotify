"""Who may see a track. A private track (`tracks.private_to`) exists only for the user who imported it; for
everybody else, admins included, it is as if it did not exist.

Every query that shows, counts, plays or compares tracks for a user has to use `visible_to`."""

from collections.abc import Iterable, Iterator, Sequence

from sqlalchemy import ColumnElement, or_, select
from sqlalchemy.orm import Session

from betterspotify.errors import AppError
from betterspotify.models import Album, Track, User

# SQLite allows 32,766 values in one statement; CSV imports can have more tracks.
ID_CHUNK = 10_000


def visible_to(user_id: int) -> ColumnElement[bool]:
    return or_(Track.private_to.is_(None), Track.private_to == user_id)


def is_visible(track: Track, user_id: int) -> bool:
    return track.private_to is None or track.private_to == user_id


def get_visible_track(db: Session, track_id: int, user_id: int) -> Track:
    track = db.get(Track, track_id)
    if track is None or not is_visible(track, user_id):
        raise AppError(404, "track_not_found", "Track not found")
    return track


def is_artist_visible(db: Session, artist_id: int, user_id: int) -> bool:
    """Whether the user sees a track of the artist, or one on an album of the artist."""
    albums = select(Album.id).where(Album.artist_id == artist_id)
    statement = select(Track.id).where(
        or_(Track.artist_id == artist_id, Track.album_id.in_(albums)), visible_to(user_id)
    )
    return db.scalar(statement.limit(1)) is not None


def wants_private(user: User, private: bool | None) -> bool:
    """What an import asks for; without an answer (shortcut, older apps) the user's default decides."""
    return user.import_private if private is None else private


def _chunks(youtube_ids: Iterable[str]) -> Iterator[list[str]]:
    unique = list(dict.fromkeys(youtube_ids))
    return (unique[start : start + ID_CHUNK] for start in range(0, len(unique), ID_CHUNK))


def existing_track_ids(db: Session, user_id: int, youtube_ids: Sequence[str]) -> dict[str, int]:
    """Id of the track the user sees per YouTube id, any status: the one with the whole audio, else a cut."""
    found: dict[str, int] = {}
    for chunk in _chunks(youtube_ids):
        for column in (Track.source_id, Track.youtube_id):  # the later ones replace the earlier ones
            rows = db.execute(
                select(column, Track.id)
                .where(column.in_(chunk), visible_to(user_id))
                .order_by(Track.private_to.is_not(None), Track.id.desc())
            )
            found.update({youtube_id: track_id for youtube_id, track_id in rows if youtube_id is not None})
    return found


def usable_tracks(
    db: Session, user_id: int, youtube_ids: Sequence[str], private: bool, *, cuts: bool = True
) -> dict[str, Track]:
    """The tracks an import uses instead of new ones. The user's own private track always counts. A shared one
    counts for a private import only when it is ready: loading it would show everybody what was imported.
    With `cuts` a ready cut of a video counts where its whole audio is missing."""
    shared: ColumnElement[bool] = Track.private_to.is_(None)
    if private:
        shared = shared & (Track.status == "ready")
    statement = (
        select(Track)
        .where(or_(shared, Track.private_to == user_id))
        .order_by(Track.private_to.is_(None) if private else Track.private_to.is_not(None), Track.id)
    )
    found: dict[str, Track] = {}
    for chunk in _chunks(youtube_ids):
        for track in db.scalars(statement.where(Track.youtube_id.in_(chunk))):
            found.setdefault(track.youtube_id, track)
        if cuts:
            for track in db.scalars(statement.where(Track.source_id.in_(chunk), Track.status == "ready")):
                found.setdefault(track.source_id or "", track)
    return found
