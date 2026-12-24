"""What a song sounds like in words: written by an analyzer, or by a user, whose text then counts instead.

The text of a user belongs to the track and not to the audio like a fingerprint: somebody else can have the
same audio in private, and must neither see the text nor learn from it that the song is here twice."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import Select, or_, select, update
from sqlalchemy.orm import Session, sessionmaker

from homejam.config import Settings
from homejam.errors import AppError
from homejam.models import Fingerprint, Track, TrackDescription, User
from homejam.sound import SoundHub, SoundModel, has_text_half
from homejam.text_encoder import TextEncoder

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Analysis:
    # Whether an analyzer listened to the song.
    analyzed: bool
    # What counts: the text of a user, else the one of the analyzer.
    description: str | None
    edited: bool
    # What the analyzer wrote.
    original: str | None


def analysis_of(db: Session, track: Track, user: User) -> Analysis:
    rows: Sequence[Fingerprint] = ()
    if _may_know_fingerprint(db, track, user):
        rows = db.scalars(
            select(Fingerprint)
            .where(Fingerprint.audio_id == track.youtube_id)
            .order_by(Fingerprint.created_at.desc())
        ).all()
    original = next((row.description for row in rows if row.description is not None), None)
    own = db.get(TrackDescription, track.id)
    return Analysis(bool(rows), own.text if own else original, own is not None, original)


def _may_know_fingerprint(db: Session, track: Track, user: User) -> bool:
    """Whoever does not let private songs be analyzed can only have a result because somebody else has the
    same song, and must not learn that."""
    if track.private_to is None or user.analyze_private:
        return True
    shared = select(Track.id).where(Track.youtube_id == track.youtube_id, Track.private_to.is_(None))
    return db.scalar(shared.limit(1)) is not None


def set_description(db: Session, track: Track, user: User, text: str | None) -> None:
    """Commits. Nothing, or the words of the analyzer, takes the own text back."""
    own = db.get(TrackDescription, track.id)
    if text is None or text == analysis_of(db, track, user).original:
        if own is not None:
            db.delete(own)
    elif own is None:
        db.add(TrackDescription(track_id=track.id, text=text))
    elif own.text != text:
        own.text = text
        own.model = own.vector = None
    db.commit()


def model_to_encode(db: Session, settings: Settings, hub: SoundHub) -> SoundModel | None:
    """The model that compares descriptions, when texts of users still need its vectors."""
    if not settings.sound_search:
        return None
    model = next((model for model in hub.active(db) if model.kind == "words"), None)
    if model is None or not has_text_half(settings, model.key):
        return None
    return model if db.scalar(_without_vector(model).limit(1)) is not None else None


def _without_vector(model: SoundModel) -> Select[int]:
    return select(TrackDescription.track_id).where(
        or_(TrackDescription.model.is_(None), TrackDescription.model != model.key)
    )


def encode_descriptions(
    sessions: sessionmaker[Session], settings: Settings, hub: SoundHub, encoder: TextEncoder
) -> None:
    """Make the texts of users searchable. Runs in the background after a change, because loading the model
    takes a while, and after a search by sound for what was not possible before: without a text half on the
    server, after an error, or with another model."""
    with sessions() as db:
        model = model_to_encode(db, settings, hub)
        if model is None:
            return
        for track_id in db.scalars(_without_vector(model)).all():
            text = db.scalar(select(TrackDescription.text).where(TrackDescription.track_id == track_id))
            db.commit()
            if text is None:
                continue
            try:
                vector = encoder.encode_document(text, model)
            except AppError:
                logger.warning("A description could not be made searchable, the next search tries it again")
                return
            # Only if nobody changed the text meanwhile.
            db.execute(
                update(TrackDescription)
                .where(TrackDescription.track_id == track_id, TrackDescription.text == text)
                .values(model=model.key, vector=vector.astype("<f4").tobytes())
            )
            db.commit()
