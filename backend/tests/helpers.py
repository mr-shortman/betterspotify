"""Shared test helpers."""

from datetime import datetime
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from betterspotify import catalog, media, paths
from betterspotify.config import Settings
from betterspotify.models import Track, User, utcnow
from betterspotify.security import hash_password
from tests.media_helpers import make_image, make_tone


def create_user(db: Session, username: str, password: str = "password123", role: str = "user") -> User:
    user = User(
        username=username,
        password_hash=hash_password(password),
        role=role,
        created_at=utcnow(),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def db_session(client: TestClient) -> Session:
    app = cast(FastAPI, client.app)
    session: Session = app.state.sessionmaker()
    return session


def create_track(
    db: Session,
    settings: Settings,
    youtube_id: str,
    title: str = "Song",
    artist: str = "Artist",
    album: str | None = None,
    status: str = "ready",
    added_by: int | None = None,
    with_file: bool = True,
    added_at: datetime | None = None,
    private_to: int | None = None,
) -> Track:
    """A track as the worker leaves it: catalog entries and, with `with_file`, an audio tone and both
    cover sizes below `settings.data_dir`. Reindexes and commits."""
    artist_obj = catalog.get_or_create_artist(db, artist)
    album_obj = catalog.get_or_create_album(db, artist_obj, album) if album is not None else None
    track = Track(
        youtube_id=youtube_id,
        title=title,
        artist=artist_obj,
        album=album_obj,
        status=status,
        source_title=title,
        source_channel=artist,
        added_by=added_by,
        added_at=added_at if added_at is not None else utcnow(),
        private_to=private_to,
    )
    db.add(track)
    db.flush()
    if with_file:
        audio_rel = paths.audio_rel_path(youtube_id)
        audio_path = paths.absolute(settings, audio_rel)
        audio_path.parent.mkdir(parents=True, exist_ok=True)
        make_tone(audio_path, seconds=3, codec="aac")
        track.file_path = audio_rel
        source = paths.tmp_dir(settings) / f"{youtube_id}-cover-source.png"
        source.parent.mkdir(parents=True, exist_ok=True)
        make_image(source, 640, 360)
        media.make_covers(
            source,
            paths.absolute(settings, paths.cover_rel_path(youtube_id, 600)),
            paths.absolute(settings, paths.cover_rel_path(youtube_id, 120)),
        )
        source.unlink(missing_ok=True)
        track.has_cover = True
    catalog.reindex_tracks(db, [track.id])
    db.commit()
    return track
