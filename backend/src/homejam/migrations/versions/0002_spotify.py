"""spotify

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-21 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("playlists", sa.Column("source_spotify_playlist_id", sa.String(), nullable=True))

    op.create_table(
        "spotify_imports",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("url", sa.String(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("spotify_playlist_id", sa.String(), nullable=True),
        sa.Column("cover_url", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("total", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("searched", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("truncated", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.Column("job_id", sa.Integer(), nullable=True),
        sa.Column("playlist_id", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("source IN ('link', 'csv')", name="ck_spotify_imports_source"),
        sa.CheckConstraint("status IN ('searching', 'review', 'imported')", name="ck_spotify_imports_status"),
        sa.ForeignKeyConstraint(["job_id"], ["import_jobs.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["playlist_id"], ["playlists.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_spotify_imports_user_id", "spotify_imports", ["user_id"], unique=False)

    op.create_table(
        "spotify_import_tracks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("import_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("spotify_track_id", sa.String(), nullable=True),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("artists", sa.JSON(), nullable=False),
        sa.Column("album", sa.String(), nullable=True),
        sa.Column("year", sa.Integer(), nullable=True),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("search_status", sa.String(), server_default=sa.text("'pending'"), nullable=False),
        sa.Column("error_code", sa.String(), nullable=True),
        sa.Column("query", sa.String(), nullable=True),
        sa.Column("candidates", sa.JSON(), server_default=sa.text("'[]'"), nullable=False),
        sa.Column("selected_youtube_id", sa.String(), nullable=True),
        sa.CheckConstraint(
            "search_status IN ('pending', 'done', 'failed')",
            name="ck_spotify_import_tracks_search_status",
        ),
        sa.ForeignKeyConstraint(["import_id"], ["spotify_imports.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_spotify_import_tracks_import_position",
        "spotify_import_tracks",
        ["import_id", "position"],
        unique=False,
    )
    op.create_index(
        "ix_spotify_import_tracks_search_status",
        "spotify_import_tracks",
        ["search_status"],
        unique=False,
    )

    op.create_table(
        "spotify_track_matches",
        sa.Column("spotify_track_id", sa.String(), nullable=False),
        sa.Column("youtube_id", sa.String(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("spotify_track_id"),
    )


def downgrade() -> None:
    op.drop_table("spotify_track_matches")
    op.drop_index("ix_spotify_import_tracks_search_status", table_name="spotify_import_tracks")
    op.drop_index("ix_spotify_import_tracks_import_position", table_name="spotify_import_tracks")
    op.drop_table("spotify_import_tracks")
    op.drop_index("ix_spotify_imports_user_id", table_name="spotify_imports")
    op.drop_table("spotify_imports")
    op.drop_column("playlists", "source_spotify_playlist_id")
