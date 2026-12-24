"""Fingerprints: what songs sound like, as vectors that can be compared.

Analyzers (`analyzer/`) compute them on a stronger computer and bring them here. The server only stores and
compares them. Two models work together, because they are good at different things:

- `sound` listens: genre, instruments, energy.
- `words` compares descriptions that a language model wrote after listening: mood, lyrics, situations.

Each has a text half that turns a search into a vector of the same kind (`text_encoder.py`). Vectors of
different models have nothing in common and are never compared with each other.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import numpy.typing as npt
from sqlalchemy import ColumnElement, and_, delete, exists, func, or_, select
from sqlalchemy.orm import Session

from homejam.config import Settings
from homejam.errors import AppError
from homejam.models import (
    Fingerprint,
    FingerprintFailure,
    Track,
    TrackDescription,
    User,
    get_server_state,
    set_server_state,
    utcnow,
)
from homejam.visibility import in_library, visible_to

Vector = npt.NDArray[np.float32]


@dataclass(frozen=True)
class SoundModel:
    # Model and version of the way it is used. Another one means that all songs are analyzed again.
    key: str
    kind: str
    dimension: int
    # Goes before a search text.
    prompt: str = ""


# What analyzers have to compute; the same keys are in `analyzer/src/homejam_analyzer/models.py`.
MODELS: tuple[SoundModel, ...] = (
    SoundModel("muq-mulan-large-1", "sound", 512),
    SoundModel(
        "moss-music-8b-qwen3-embedding-0.6b-1",
        "words",
        1024,
        "Instruct: Given a description of music, retrieve the description of the song that fits it best\n"
        "Query:",
    ),
)
MODEL_FILES = ("text.onnx", "tokenizer.json")

LEASE_S = 600
MAX_FAILURES = 3
# A song that only one model knows: how much of its score counts for the other. The two agree only partly.
AGREEMENT = 0.5


def model_of(key: str) -> SoundModel:
    model = next((model for model in MODELS if model.key == key), None)
    if model is None:
        raise AppError(
            409, "unknown_model", "The server uses other models. Update the analyzer or the server."
        )
    return model


def model_file(settings: Settings, key: str, name: str) -> Path:
    return settings.models_dir / key / name


def has_text_half(settings: Settings, key: str) -> bool:
    return all(model_file(settings, key, name).is_file() for name in MODEL_FILES)


# --- what analyzers may have ----------------------------------------------------------------------------


def analyzable_by(owner_id: int) -> ColumnElement[bool]:
    """Ready songs an analyzer of this user gets: the shared ones, the private ones of the user and those of
    users who allow it. Whoever does not allow it stays invisible, in numbers as well.
    Songs of a radio wait until somebody keeps them: most of them are deleted soon."""
    allowed = select(User.id).where(User.analyze_private.is_(True))
    return and_(
        Track.status == "ready",
        Track.file_path.is_not(None),
        Track.temporary_until.is_(None),
        or_(visible_to(owner_id), Track.private_to.in_(allowed)),
    )


def analyzable_track(db: Session, owner_id: int, audio_id: str) -> Track | None:
    statement = select(Track).where(Track.youtube_id == audio_id, analyzable_by(owner_id))
    return db.scalar(statement.limit(1))


@dataclass(frozen=True)
class Progress:
    kind: str
    done: int
    failed: int
    total: int


def progress(db: Session, owner_id: int) -> list[Progress]:
    """Only totals, never which songs."""
    songs = select(Track.youtube_id).where(analyzable_by(owner_id)).distinct().subquery()
    total = db.scalar(select(func.count()).select_from(songs)) or 0
    result = []
    for model in MODELS:
        done = select(func.count()).select_from(songs).where(_has_fingerprint(songs.c.youtube_id, model.key))
        failed = (
            select(func.count())
            .select_from(songs)
            .where(_gave_up(songs.c.youtube_id, model.key), ~_has_fingerprint(songs.c.youtube_id, model.key))
        )
        result.append(Progress(model.kind, db.scalar(done) or 0, db.scalar(failed) or 0, total))
    return result


def _has_fingerprint(audio_id: ColumnElement[str], key: str) -> ColumnElement[bool]:
    return exists().where(Fingerprint.audio_id == audio_id, Fingerprint.model == key)


def _gave_up(audio_id: ColumnElement[str], key: str) -> ColumnElement[bool]:
    return exists().where(
        FingerprintFailure.audio_id == audio_id,
        FingerprintFailure.model == key,
        FingerprintFailure.count >= MAX_FAILURES,
    )


# --- the vectors ----------------------------------------------------------------------------------------


def unit_vector(values: Sequence[float], dimension: int) -> Vector:
    if len(values) != dimension:
        raise AppError(422, "wrong_vector", f"Expected {dimension} values, got {len(values)}")
    # Too large values become infinite here.
    with np.errstate(over="ignore"):
        vector = np.asarray(values, dtype=np.float32)
        length = float(np.linalg.norm(vector.astype(np.float64)))
    if not np.isfinite(vector).all() or not np.isfinite(length) or length < 1e-6:
        raise AppError(422, "wrong_vector", "The vector has values that are no numbers, or only zeros")
    return (vector / length).astype(np.float32)


class Vectors:
    """All fingerprints of one model."""

    def __init__(self, model: SoundModel, rows: Sequence[tuple[str, bytes]]) -> None:
        self.model = model
        self.row_of = {audio_id: index for index, (audio_id, _) in enumerate(rows)}
        self.matrix: Vector = np.frombuffer(b"".join(data for _, data in rows), dtype="<f4").reshape(
            len(rows), model.dimension
        )

    def get(self, audio_id: str) -> Vector | None:
        row = self.row_of.get(audio_id)
        return None if row is None else self.matrix[row]

    def scores(
        self, target: Vector, audio_ids: Sequence[str], own: Mapping[int, Vector] | None = None
    ) -> Vector:
        """How well each audio fits compared with the others, as standard score; NaN without fingerprint.
        `own` has the vectors that count instead of the fingerprint, by position in `audio_ids`.
        Only the given audio counts, so the scores tell nothing about songs the user must not know."""
        rows = np.array([self.row_of.get(audio_id, -1) for audio_id in audio_ids], dtype=np.int64)
        result = np.full(len(audio_ids), np.nan, dtype=np.float32)
        result[rows >= 0] = self.matrix[rows[rows >= 0]] @ target
        for index, vector in (own or {}).items():
            result[index] = vector @ target
        known = ~np.isnan(result)
        if known.any():
            values = result[known]
            spread = float(values.std())
            result[known] = (values - values.mean()) / spread if spread > 1e-6 else 0
        return result


def described_by_users(db: Session, key: str) -> dict[int, Vector]:
    """The vectors of the descriptions users wrote, by track."""
    rows = db.execute(
        select(TrackDescription.track_id, TrackDescription.vector).where(
            TrackDescription.model == key, TrackDescription.vector.is_not(None)
        )
    )
    return {row.track_id: np.frombuffer(row.vector, dtype="<f4") for row in rows}


def combine(scores: Sequence[Vector]) -> Vector:
    """The mean of the models; NaN when none knows the song."""
    table = np.stack(scores)
    known = ~np.isnan(table)
    count = known.sum(axis=0)
    total = np.where(known, table, 0).sum(axis=0)
    mean = total / np.maximum(count, 1)
    filled = (total + (len(scores) - count) * AGREEMENT * mean) / len(scores)
    return np.where(count > 0, filled, np.nan).astype(np.float32)


class SoundHub:
    """Reservations of analyzers and the vectors in memory: 5,000 songs are about 30 MB. After a restart of
    the server nothing is reserved; at worst a song is then computed twice, which does no harm."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        # (audio, model) -> analyzer and until when.
        self._leases: dict[tuple[str, str], tuple[int, float]] = {}
        self._vectors: list[Vectors] | None = None
        self._version = 0
        # Tests replace it.
        self.clock = time.monotonic

    # --- work -------------------------------------------------------------------------------------------

    def take(self, db: Session, analyzer_id: int, owner_id: int, key: str, limit: int) -> list[str]:
        """Reserve songs that still need this model, the newest first. An analyzer that starts again gets its
        own reserved songs back."""
        statement = (
            select(Track.youtube_id)
            .where(
                analyzable_by(owner_id),
                ~_has_fingerprint(Track.__table__.c.youtube_id, key),
                ~_gave_up(Track.__table__.c.youtube_id, key),
            )
            .group_by(Track.youtube_id)
            .order_by(func.max(Track.added_at).desc(), func.max(Track.id).desc())
        )
        with self._lock:
            now = self.clock()
            self._leases = {song: lease for song, lease in self._leases.items() if lease[1] > now}
            taken: list[str] = []
            for audio_id in db.scalars(statement):
                lease = self._leases.get((audio_id, key))
                if lease is not None and lease[0] != analyzer_id:
                    continue
                self._leases[audio_id, key] = (analyzer_id, now + LEASE_S)
                taken.append(audio_id)
                if len(taken) == limit:
                    break
            return taken

    def _release(self, audio_id: str, key: str) -> None:
        with self._lock:
            self._leases.pop((audio_id, key), None)

    def store(self, db: Session, audio_id: str, model: SoundModel, vector: Vector, text: str | None) -> None:
        """Commits. The same result twice, or one that comes late, replaces the first."""
        db.merge(
            Fingerprint(
                audio_id=audio_id,
                model=model.key,
                vector=vector.astype("<f4").tobytes(),
                description=text,
                created_at=utcnow(),
            )
        )
        db.execute(
            delete(FingerprintFailure).where(
                FingerprintFailure.audio_id == audio_id, FingerprintFailure.model == model.key
            )
        )
        db.commit()
        self._release(audio_id, model.key)
        self.changed()

    def failed(self, db: Session, audio_id: str, model: SoundModel) -> None:
        failure = db.get(FingerprintFailure, (audio_id, model.key))
        if failure is None:
            failure = FingerprintFailure(audio_id=audio_id, model=model.key, count=0)
            db.add(failure)
        failure.count += 1
        db.commit()
        self._release(audio_id, model.key)

    # --- the models in use --------------------------------------------------------------------------------

    def switch_models(self, db: Session) -> None:
        """After a change of the model the old one stays in use until the new one knows as many songs and has
        its text half. Then its fingerprints are deleted. Commits."""
        for model in MODELS:
            name = f"sound_model_{model.kind}"
            old = get_server_state(db, name)
            if old == model.key:
                continue
            if old is not None and self._is_better(db, old, model.key):
                continue
            set_server_state(db, name, model.key)
            if old is not None:
                db.execute(delete(Fingerprint).where(Fingerprint.model == old))
                db.execute(delete(FingerprintFailure).where(FingerprintFailure.model == old))
            db.commit()
            if old is not None:
                for file in MODEL_FILES:
                    model_file(self._settings, old, file).unlink(missing_ok=True)
            self.changed()

    def _is_better(self, db: Session, old: str, new: str) -> bool:
        if has_text_half(self._settings, old) and not has_text_half(self._settings, new):
            return True
        missing = select(Fingerprint.audio_id).where(
            Fingerprint.model == old,
            Fingerprint.audio_id.not_in(select(Fingerprint.audio_id).where(Fingerprint.model == new)),
            Fingerprint.audio_id.not_in(
                select(FingerprintFailure.audio_id).where(
                    FingerprintFailure.model == new, FingerprintFailure.count >= MAX_FAILURES
                )
            ),
        )
        return db.scalar(missing.limit(1)) is not None

    def active(self, db: Session) -> list[SoundModel]:
        return [vectors.model for vectors in self.vectors(db)]

    def changed(self) -> None:
        with self._lock:
            self._version += 1
            self._vectors = None

    def vectors(self, db: Session) -> list[Vectors]:
        """The models in use that know at least one song."""
        with self._lock:
            if self._vectors is not None:
                return self._vectors
            version = self._version
        loaded = []
        for model in MODELS:
            key = get_server_state(db, f"sound_model_{model.kind}")
            rows = db.execute(
                select(Fingerprint.audio_id, Fingerprint.vector).where(Fingerprint.model == key)
            ).all()
            if key is None or not rows:
                continue
            # An older model may have another dimension.
            dimension = len(rows[0].vector) // 4
            used = model if key == model.key else SoundModel(key, model.kind, dimension, model.prompt)
            loaded.append(Vectors(used, [(row.audio_id, row.vector) for row in rows]))
        with self._lock:
            if version == self._version:
                self._vectors = loaded
        return loaded

    # --- searching ----------------------------------------------------------------------------------------

    def rank(
        self,
        db: Session,
        user_id: int,
        targets: dict[str, Vector],
        limit: int,
        without: Collection[str] = (),
    ) -> list[int]:
        """Ids of the songs in the library of the user that fit the vectors (one per model) best."""
        rows = db.execute(
            select(Track.id, Track.youtube_id)
            .where(in_library(user_id), Track.status == "ready")
            .order_by(Track.private_to.is_not(None), Track.id)
        ).all()
        # The same audio can be there twice, shared and private.
        track_of = {row.youtube_id: row.id for row in reversed(rows)}
        audio_ids = list(track_of)
        scores = []
        for vectors in self.vectors(db):
            if vectors.model.key in targets:
                by_track = described_by_users(db, vectors.model.key)
                own = {i: by_track[id_] for i, id_ in enumerate(track_of.values()) if id_ in by_track}
                scores.append(vectors.scores(targets[vectors.model.key], audio_ids, own))
        if not scores or not audio_ids:
            return []
        combined = combine(scores)
        skipped = set(without)
        ranked: list[int] = []
        for index in np.argsort(-combined, kind="stable"):  # NaN comes last
            if len(ranked) == limit or np.isnan(combined[index]):
                break
            if audio_ids[index] not in skipped:
                ranked.append(track_of[audio_ids[index]])
        return ranked

    def similar(self, db: Session, user_id: int, track: Track, limit: int) -> list[int] | None:
        """Songs that sound like this one; None when it is not analyzed yet. Other parts of the same audio
        are left out."""
        targets = {}
        for vectors in self.vectors(db):
            vector = described_by_users(db, vectors.model.key).get(track.id)
            if vector is None:
                vector = vectors.get(track.youtube_id)
            if vector is not None:
                targets[vectors.model.key] = vector
        if not targets:
            return None
        whole = track.source_id or track.youtube_id
        same = select(Track.youtube_id).where(or_(Track.youtube_id == whole, Track.source_id == whole))
        return self.rank(db, user_id, targets, limit, {track.youtube_id, *db.scalars(same)})
