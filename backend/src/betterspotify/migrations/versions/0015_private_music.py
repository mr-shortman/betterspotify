"""private tracks: only one user sees them, and the same source can exist once per user

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-23 00:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_COLUMNS = (
    "id, youtube_id, title, artist_id, album_id, year, duration_s, status, error_code, error, file_path, "
    "file_size, codec, bitrate, loudness_lufs, gain_db, has_cover, needs_metadata, source_title, "
    "source_channel, added_by, added_at, soundcloud_url, track_number, cover_hue, cover_saturation, uploaded"
)
_CREATE = """
CREATE TABLE tracks_new (
    id INTEGER NOT NULL,
    youtube_id VARCHAR NOT NULL,
    title VARCHAR NOT NULL,
    artist_id INTEGER NOT NULL,
    album_id INTEGER,
    year INTEGER,
    duration_s INTEGER,
    status VARCHAR NOT NULL,
    error_code VARCHAR,
    error VARCHAR,
    file_path VARCHAR,
    file_size INTEGER,
    codec VARCHAR,
    bitrate INTEGER,
    loudness_lufs FLOAT,
    gain_db FLOAT,
    has_cover BOOLEAN DEFAULT 0 NOT NULL,
    needs_metadata BOOLEAN DEFAULT 0 NOT NULL,
    source_title VARCHAR NOT NULL,
    source_channel VARCHAR NOT NULL,
    added_by INTEGER,
    added_at DATETIME NOT NULL,
    soundcloud_url VARCHAR,
    track_number INTEGER,
    cover_hue INTEGER,
    cover_saturation FLOAT,
    uploaded BOOLEAN DEFAULT 0 NOT NULL,
    {extra}
    PRIMARY KEY (id),
    CONSTRAINT ck_tracks_status
        CHECK (status IN ('pending', 'downloading', 'processing', 'ready', 'failed')),
    FOREIGN KEY(added_by) REFERENCES users (id) ON DELETE SET NULL,
    FOREIGN KEY(album_id) REFERENCES albums (id) ON DELETE SET NULL,
    FOREIGN KEY(artist_id) REFERENCES artists (id){constraint}
)
"""
_INDEXES = (
    "CREATE INDEX ix_tracks_added_at ON tracks (added_at)",
    "CREATE INDEX ix_tracks_album_id ON tracks (album_id)",
    "CREATE INDEX ix_tracks_artist_id ON tracks (artist_id)",
    "CREATE INDEX ix_tracks_soundcloud_url ON tracks (soundcloud_url)",
)


def _rebuild_tracks(create: str, indexes: Sequence[str]) -> None:
    """SQLite can only drop a UNIQUE by building the table again. With foreign keys on, dropping the old table
    would delete likes, history and the songs of all playlists, so they are off meanwhile. That switch only
    works outside a transaction; the rebuild itself is one, so it happens completely or not at all."""
    connection = op.get_bind()
    connection.commit()
    connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
    try:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        connection.exec_driver_sql(create)
        connection.exec_driver_sql(f"INSERT INTO tracks_new ({_COLUMNS}) SELECT {_COLUMNS} FROM tracks")
        connection.exec_driver_sql("DROP TABLE tracks")
        connection.exec_driver_sql("ALTER TABLE tracks_new RENAME TO tracks")
        for index in indexes:
            connection.exec_driver_sql(index)
        broken = connection.exec_driver_sql("PRAGMA foreign_key_check").all()
        if broken:
            raise RuntimeError(f"Foreign keys broken after rebuilding tracks: {broken[:5]}")
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.exec_driver_sql("PRAGMA foreign_keys=ON")


def upgrade() -> None:
    _rebuild_tracks(
        _CREATE.format(
            extra="private_to INTEGER,",
            constraint=",\n    FOREIGN KEY(private_to) REFERENCES users (id) ON DELETE CASCADE",
        ),
        (
            *_INDEXES,
            "CREATE UNIQUE INDEX uq_tracks_shared_source ON tracks (youtube_id) WHERE private_to IS NULL",
            "CREATE UNIQUE INDEX uq_tracks_private_source ON tracks (youtube_id, private_to)",
        ),
    )
    for table, column in (("import_jobs", "private"), ("users", "import_private")):
        op.add_column(table, sa.Column(column, sa.Boolean(), nullable=False, server_default=sa.text("0")))


def downgrade() -> None:
    op.drop_column("users", "import_private")
    op.drop_column("import_jobs", "private")
    op.execute("DELETE FROM tracks_fts WHERE rowid IN (SELECT id FROM tracks WHERE private_to IS NOT NULL)")
    op.execute("DELETE FROM tracks WHERE private_to IS NOT NULL")
    _rebuild_tracks(_CREATE.format(extra="", constraint=",\n    UNIQUE (youtube_id)"), _INDEXES)
