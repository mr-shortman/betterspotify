"""Schema tests: the migration creates every table, and constraints and cascades work."""

from datetime import datetime
from typing import Any, cast

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from homejam.config import Settings
from homejam.db import make_engine
from homejam.main import create_app
from homejam.migrate import alembic_config
from homejam.models import (
    Artist,
    Base,
    ImportJob,
    ImportJobItem,
    Like,
    PlayerState,
    PlayHistory,
    Playlist,
    PlaylistFollow,
    PlaylistTrack,
    SpotifyImport,
    SpotifyImportTrack,
    SpotifyTrackMatch,
    Track,
    User,
    UserSession,
    get_server_state,
    set_server_state,
    utcnow,
)
from homejam.schemas import MeOut, UserOut

EXPECTED_TABLES = {
    "users",
    "invites",
    "sessions",
    "api_tokens",
    "artists",
    "albums",
    "tracks",
    "playlists",
    "playlist_tracks",
    "playlist_follows",
    "likes",
    "album_favorites",
    "play_history",
    "player_state",
    "bridges",
    "outputs",
    "user_outputs",
    "devices",
    "uploads",
    "import_jobs",
    "import_job_items",
    "spotify_imports",
    "spotify_import_tracks",
    "spotify_track_matches",
    "server_state",
    "tracks_fts",
    "alembic_version",
}


def app_for(client: TestClient) -> FastAPI:
    """The client fixture's app is a FastAPI instance; starlette types TestClient.app as an ASGI callable."""
    return cast(FastAPI, client.app)


def make_user(session: Session, username: str = "ada", role: str = "admin") -> User:
    user = User(username=username, password_hash="hash", role=role, created_at=utcnow())
    session.add(user)
    return user


def make_track(
    session: Session, youtube_id: str = "dQw4w9WgXcQ", artist: Artist | None = None, **overrides: Any
) -> Track:
    if artist is None:
        artist = Artist(name=f"Artist {youtube_id}", name_normalized=f"artist-{youtube_id}")
        session.add(artist)
    values: dict[str, Any] = {
        "title": "Halo",
        "status": "ready",
        "source_title": "Halo",
        "source_channel": "Beyoncé",
        "added_at": utcnow(),
    }
    values.update(overrides)
    track = Track(youtube_id=youtube_id, artist=artist, **values)
    session.add(track)
    return track


def test_all_tables_created(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        names = {
            row[0] for row in session.execute(text("SELECT name FROM sqlite_master WHERE type = 'table'"))
        }
    assert names >= EXPECTED_TABLES


def test_pragmas_on_session_connection(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        assert session.execute(text("PRAGMA journal_mode")).scalar() == "wal"
        assert session.execute(text("PRAGMA foreign_keys")).scalar() == 1


def test_duplicate_youtube_id(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        artist = Artist(name="Shared", name_normalized="shared")
        session.add(artist)
        make_track(session, "dup", artist=artist)
        session.commit()
        make_track(session, "dup", artist=artist)
        with pytest.raises(IntegrityError):
            session.flush()


def test_username_is_case_insensitive(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        make_user(session, "Ada")
        session.commit()
        make_user(session, "ada")
        with pytest.raises(IntegrityError):
            session.flush()


def test_status_check_constraint(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        track = make_track(session)
        track.status = "weird"
        with pytest.raises(IntegrityError):
            session.flush()


def test_deleting_user_cascades(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        track = make_track(session, added_by=user.id)
        playlist = Playlist(owner_id=user.id, name="Mix", created_at=utcnow(), updated_at=utcnow())
        session.add(playlist)
        session.commit()
        session.add(
            UserSession(
                id="sess", user_id=user.id, created_at=utcnow(), last_seen_at=utcnow(), expires_at=utcnow()
            )
        )
        session.add(
            PlaylistTrack(
                playlist_id=playlist.id, track_id=track.id, position=0, added_by=user.id, added_at=utcnow()
            )
        )
        session.add(PlaylistFollow(user_id=user.id, playlist_id=playlist.id, created_at=utcnow()))
        session.add(Like(user_id=user.id, track_id=track.id, created_at=utcnow()))
        session.add(PlayHistory(user_id=user.id, track_id=track.id, played_at=utcnow(), played_ms=5000))
        session.add(PlayerState(user_id=user.id, state={"volume": 0.8}, updated_at=utcnow()))
        job = ImportJob(
            user_id=user.id,
            url="https://youtu.be/x",
            type="video",
            title="t",
            status="queued",
            created_at=utcnow(),
        )
        session.add(job)
        session.commit()
        session.add(ImportJobItem(job_id=job.id, position=0, youtube_id="x", title="Halo", status="queued"))
        session.commit()

        session.delete(user)
        session.commit()

        for table in (
            "sessions",
            "playlists",
            "playlist_tracks",
            "playlist_follows",
            "likes",
            "play_history",
            "player_state",
            "import_jobs",
            "import_job_items",
        ):
            assert session.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar() == 0, table
        assert session.execute(text("SELECT added_by FROM tracks")).scalar() is None


def test_deleting_track_cascades(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        track = make_track(session)
        playlist = Playlist(owner_id=user.id, name="Mix", created_at=utcnow(), updated_at=utcnow())
        session.add(playlist)
        session.commit()
        session.add(
            PlaylistTrack(
                playlist_id=playlist.id, track_id=track.id, position=0, added_by=user.id, added_at=utcnow()
            )
        )
        session.add(Like(user_id=user.id, track_id=track.id, created_at=utcnow()))
        session.add(PlayHistory(user_id=user.id, track_id=track.id, played_at=utcnow(), played_ms=5000))
        job = ImportJob(
            user_id=user.id,
            url="https://youtu.be/x",
            type="video",
            title="t",
            status="queued",
            created_at=utcnow(),
        )
        session.add(job)
        session.commit()
        session.add(
            ImportJobItem(
                job_id=job.id, position=0, youtube_id="x", title="Halo", track_id=track.id, status="done"
            )
        )
        session.commit()

        session.delete(track)
        session.commit()

        assert session.execute(text("SELECT COUNT(*) FROM playlist_tracks")).scalar() == 0
        assert session.execute(text("SELECT COUNT(*) FROM likes")).scalar() == 0
        assert session.execute(text("SELECT COUNT(*) FROM play_history")).scalar() == 0
        assert session.execute(text("SELECT track_id FROM import_job_items")).all() == [(None,)]


def test_fts_prefix_and_diacritics(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        session.execute(
            text("INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (1, 'Halo', 'Beyoncé', NULL)")
        )
        session.commit()
        rows = (
            session.execute(text("SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH '\"beyo\"*'"))
            .scalars()
            .all()
        )
    assert rows == [1]


def _skip_fts(table_name: str | None, referrers: Any, parent_names: Any) -> bool:
    return not (table_name or "").startswith("tracks_fts")


def test_models_match_migration(client: TestClient) -> None:
    with app_for(client).state.engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"include_name": _skip_fts})
        assert compare_metadata(context, Base.metadata) == []


def test_server_state_insert_or_update(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        assert get_server_state(session, "ytdlp_last_check_at") is None
        set_server_state(session, "ytdlp_last_check_at", "2026-01-01T00:00:00Z")
        session.commit()
        set_server_state(session, "ytdlp_last_check_at", "2026-01-02T00:00:00Z")
        session.commit()
        assert get_server_state(session, "ytdlp_last_check_at") == "2026-01-02T00:00:00Z"
        count = session.execute(
            text("SELECT COUNT(*) FROM server_state WHERE key = 'ytdlp_last_check_at'")
        ).scalar()
        assert count == 1


def test_utc_datetime_serialization() -> None:
    user = UserOut(id=1, username="ada", role="admin", created_at=datetime(2026, 12, 20, 10, 0, 0))
    assert user.model_dump(mode="json")["created_at"] == "2026-12-20T10:00:00Z"
    assert "2026-12-20T10:00:00Z" in user.model_dump_json()
    with_micro = UserOut(
        id=1, username="ada", role="admin", created_at=datetime(2026, 12, 20, 10, 0, 0, 123456)
    )
    assert with_micro.model_dump(mode="json")["created_at"] == "2026-12-20T10:00:00Z"
    assert utcnow().tzinfo is None


def test_me_out_fields() -> None:
    me = MeOut(
        id=1,
        username="ada",
        role="admin",
        created_at=datetime(2026, 12, 20, 10, 0, 0),
        locale=None,
        theme="dark",
        color="cover",
        normalize_volume=True,
        crossfade_s=5,
        import_private=False,
        analyze_private=False,
        show_radios=True,
        smart_shuffle_every=3,
    )
    assert me.model_dump(mode="json") == {
        "id": 1,
        "username": "ada",
        "role": "admin",
        "created_at": "2026-12-20T10:00:00Z",
        "locale": None,
        "theme": "dark",
        "color": "cover",
        "normalize_volume": True,
        "crossfade_s": 5,
        "import_private": False,
        "analyze_private": False,
        "show_radios": True,
        "smart_shuffle_every": 3,
    }


def test_database_defaults(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        session.execute(
            text(
                "INSERT INTO users (username, password_hash, role, created_at) "
                "VALUES ('x', 'h', 'admin', '2026-01-01 00:00:00')"
            )
        )
        user_id = session.execute(text("SELECT id FROM users WHERE username = 'x'")).scalar_one()
        defaults = session.execute(
            text("SELECT brightness, color, normalize_volume, crossfade_s FROM users WHERE id = :id"),
            {"id": user_id},
        ).one()
        assert tuple(defaults) == ("system", "cover", 1, 0)

        session.execute(text("INSERT INTO artists (name, name_normalized) VALUES ('A', 'a')"))
        artist_id = session.execute(text("SELECT id FROM artists WHERE name_normalized = 'a'")).scalar_one()
        session.execute(
            text(
                "INSERT INTO tracks "
                "(youtube_id, title, artist_id, status, source_title, source_channel, added_at) "
                "VALUES ('y', 'T', :artist_id, 'pending', 'T', 'C', '2026-01-01 00:00:00')"
            ),
            {"artist_id": artist_id},
        )
        track_defaults = session.execute(
            text("SELECT cover_id, needs_metadata FROM tracks WHERE youtube_id = 'y'")
        ).one()
        assert tuple(track_defaults) == (None, 0)

        session.execute(
            text(
                "INSERT INTO playlists (owner_id, name, created_at, updated_at) "
                "VALUES (:owner_id, 'P', '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            ),
            {"owner_id": user_id},
        )
        playlist_id = session.execute(text("SELECT id FROM playlists WHERE name = 'P'")).scalar_one()
        playlist_defaults = session.execute(
            text("SELECT description, visibility FROM playlists WHERE id = :id"), {"id": playlist_id}
        ).one()
        assert tuple(playlist_defaults) == ("", "private")

        session.execute(
            text(
                "INSERT INTO import_jobs (user_id, url, type, title, status, created_at) "
                "VALUES (:user_id, 'u', 'video', 'J', 'queued', '2026-01-01 00:00:00')"
            ),
            {"user_id": user_id},
        )
        job_id = session.execute(text("SELECT id FROM import_jobs WHERE url = 'u'")).scalar_one()
        job_defaults = session.execute(
            text("SELECT total, done, failed, skipped FROM import_jobs WHERE id = :id"), {"id": job_id}
        ).one()
        assert tuple(job_defaults) == (0, 0, 0, 0)

        session.execute(
            text(
                "INSERT INTO import_job_items (job_id, position, youtube_id, title, status) "
                "VALUES (:job_id, 0, 'y', 'T', 'queued')"
            ),
            {"job_id": job_id},
        )
        item_defaults = session.execute(
            text("SELECT progress, attempts FROM import_job_items WHERE job_id = :id"), {"id": job_id}
        ).one()
        assert tuple(item_defaults) == (0, 0)


def make_spotify_import(session: Session, user: User, **overrides: Any) -> SpotifyImport:
    values: dict[str, Any] = {
        "user_id": user.id,
        "source": "link",
        "url": "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
        "name": "Spotify Mix",
        "status": "searching",
        "created_at": utcnow(),
    }
    values.update(overrides)
    spotify_import = SpotifyImport(**values)
    session.add(spotify_import)
    return spotify_import


def make_spotify_track(
    session: Session, spotify_import: SpotifyImport, **overrides: Any
) -> SpotifyImportTrack:
    values: dict[str, Any] = {
        "import_id": spotify_import.id,
        "position": 0,
        "title": "Halo",
        "artists": ["Beyoncé"],
    }
    values.update(overrides)
    track = SpotifyImportTrack(**values)
    session.add(track)
    return track


def test_startup_creates_spotify_schema(client: TestClient) -> None:
    with app_for(client).state.engine.connect() as connection:
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(playlists)"))}
    assert version == "0029"
    assert "source_spotify_playlist_id" in columns


def test_upgrade_from_0001_preserves_data(tmp_path: Any) -> None:
    engine = make_engine(tmp_path / "upgrade.db")
    config = alembic_config(engine)
    command.upgrade(config, "0001")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, username, password_hash, role, created_at) "
                "VALUES (1, 'ada', 'hash', 'admin', '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text("INSERT INTO artists (id, name, name_normalized) VALUES (1, 'Beyoncé', 'beyonce')")
        )
        connection.execute(
            text(
                "INSERT INTO tracks "
                "(id, youtube_id, title, artist_id, status, source_title, source_channel, added_by, "
                "added_at) VALUES (1, 'yt1', 'Halo', 1, 'ready', 'Halo', 'Beyoncé', 1, "
                "'2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO playlists (id, owner_id, name, created_at, updated_at) "
                "VALUES (1, 1, 'Mix', '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_by, added_at) "
                "VALUES (1, 1, 0, 1, '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO playlist_follows (user_id, playlist_id, created_at) "
                "VALUES (1, 1, '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO import_jobs "
                "(id, user_id, url, type, title, status, playlist_id, created_at) "
                "VALUES (1, 1, 'https://youtu.be/list', 'playlist', 'Mix', 'done', 1, '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO import_job_items "
                "(id, job_id, position, youtube_id, title, status) "
                "VALUES (1, 1, 0, 'yt1', 'Halo', 'done')"
            )
        )

    command.upgrade(config, "head")

    with engine.connect() as connection:
        assert connection.execute(text("SELECT COUNT(*) FROM users")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM tracks")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM playlists")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM playlist_tracks")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM playlist_follows")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM import_jobs")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM import_job_items")).scalar_one() == 1
        assert connection.execute(text("SELECT playlist_id FROM import_jobs WHERE id = 1")).scalar_one() == 1
        assert (
            connection.execute(
                text("SELECT source_spotify_playlist_id FROM playlists WHERE id = 1")
            ).scalar_one()
            is None
        )
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
    assert version == "0029"
    engine.dispose()


def test_migration_0004_adds_and_drops_source_added_at(tmp_path: Any) -> None:
    engine = make_engine(tmp_path / "added-at.db")
    config = alembic_config(engine)
    command.upgrade(config, "0004")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0004"
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(spotify_import_tracks)"))}
    assert "source_added_at" in columns

    command.downgrade(config, "0003")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0003"
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(spotify_import_tracks)"))}
    assert "source_added_at" not in columns
    engine.dispose()


def test_migration_0005_adds_and_drops_soundcloud_url(tmp_path: Any) -> None:
    engine = make_engine(tmp_path / "soundcloud.db")
    config = alembic_config(engine)
    command.upgrade(config, "0005")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0005"
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(tracks)"))}
        indexes = {row[1] for row in connection.execute(text("PRAGMA index_list(tracks)"))}
    assert "soundcloud_url" in columns
    assert "ix_tracks_soundcloud_url" in indexes

    command.downgrade(config, "0004")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "0004"
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(tracks)"))}
        indexes = {row[1] for row in connection.execute(text("PRAGMA index_list(tracks)"))}
    assert "soundcloud_url" not in columns
    assert "ix_tracks_soundcloud_url" not in indexes
    engine.dispose()


def test_deleting_user_deletes_spotify_imports_and_tracks(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        spotify_import = make_spotify_import(session, user)
        session.commit()
        make_spotify_track(session, spotify_import)
        session.commit()

        session.delete(user)
        session.commit()

        assert session.execute(text("SELECT COUNT(*) FROM spotify_imports")).scalar() == 0
        assert session.execute(text("SELECT COUNT(*) FROM spotify_import_tracks")).scalar() == 0


def test_deleting_spotify_import_deletes_tracks(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        spotify_import = make_spotify_import(session, user)
        session.commit()
        make_spotify_track(session, spotify_import)
        session.commit()

        session.delete(spotify_import)
        session.commit()

        assert session.execute(text("SELECT COUNT(*) FROM spotify_import_tracks")).scalar() == 0


def test_deleting_job_or_playlist_nulls_spotify_import_links(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        playlist = Playlist(owner_id=user.id, name="Mix", created_at=utcnow(), updated_at=utcnow())
        job = ImportJob(
            user_id=user.id,
            url="https://youtu.be/list",
            type="playlist",
            title="Mix",
            status="queued",
            created_at=utcnow(),
        )
        session.add_all([playlist, job])
        session.commit()
        spotify_import = make_spotify_import(
            session, user, job_id=job.id, playlist_id=playlist.id, status="imported"
        )
        session.commit()

        session.delete(job)
        session.commit()
        session.refresh(spotify_import)
        assert spotify_import.job_id is None
        assert spotify_import.playlist_id == playlist.id

        session.delete(playlist)
        session.commit()
        session.refresh(spotify_import)
        assert spotify_import.playlist_id is None


def test_spotify_check_constraints(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        user_id = user.id
        spotify_import = make_spotify_import(session, user, status="other")
        with pytest.raises(IntegrityError):
            session.flush()
        session.rollback()

        user = session.get(User, user_id)
        assert user is not None
        spotify_import = make_spotify_import(session, user)
        session.commit()
        make_spotify_track(session, spotify_import, search_status="other")
        with pytest.raises(IntegrityError):
            session.flush()


def test_spotify_import_track_defaults(client: TestClient) -> None:
    with app_for(client).state.sessionmaker() as session:
        user = make_user(session, "owner")
        session.commit()
        spotify_import = make_spotify_import(session, user)
        session.commit()
        session.execute(
            text(
                "INSERT INTO spotify_import_tracks (import_id, position, title, artists) "
                "VALUES (:import_id, 0, 'Halo', '[\"Beyoncé\"]')"
            ),
            {"import_id": spotify_import.id},
        )
        session.commit()
        track = session.execute(text("SELECT * FROM spotify_import_tracks")).mappings().one()
        orm_track = session.get(SpotifyImportTrack, track["id"])
        assert orm_track is not None
        assert orm_track.candidates == []
        assert orm_track.search_status == "pending"

        match = SpotifyTrackMatch(spotify_track_id="abc", youtube_id="yt1", updated_at=utcnow())
        session.add(match)
        session.commit()
        assert session.get(SpotifyTrackMatch, "abc") is not None


def test_startup_empties_tmp_dir(settings: Settings) -> None:
    tmp = settings.data_dir / "tmp"
    tmp.mkdir(parents=True)
    (tmp / "leftover.bin").write_bytes(b"data")
    app = create_app(settings)
    with TestClient(app):
        pass
    assert tmp.is_dir()
    assert not (tmp / "leftover.bin").exists()
    assert settings.audio_dir.is_dir()
    assert settings.covers_dir.is_dir()
    assert settings.backups_dir.is_dir()


def test_migrations_0006_and_0007_add_and_drop_sessions_and_bridges(tmp_path: Any) -> None:
    engine = make_engine(tmp_path / "devices.db")
    config = alembic_config(engine)
    command.upgrade(config, "0005")
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO users (id, username, password_hash, role, created_at) "
                "VALUES (1, 'ada', 'hash', 'admin', '2026-01-01 00:00:00')"
            )
        )
        connection.execute(
            text("INSERT INTO player_state (user_id, state, updated_at) VALUES (1, '{}', '2026-01-01')")
        )
    command.upgrade(config, "0007")
    with engine.connect() as connection:
        assert connection.execute(text("SELECT revision FROM player_state")).scalar_one() == 0
        tables = {row[0] for row in connection.execute(text("SELECT name FROM sqlite_master"))}
    assert {"bridges", "outputs", "user_outputs"} <= tables

    command.downgrade(config, "0005")
    with engine.connect() as connection:
        tables = {row[0] for row in connection.execute(text("SELECT name FROM sqlite_master"))}
        columns = {row[1] for row in connection.execute(text("PRAGMA table_info(player_state)"))}
    assert not {"bridges", "outputs", "user_outputs"} & tables
    assert "revision" not in columns
    engine.dispose()
