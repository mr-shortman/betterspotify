"""covers with an id of their own, so that a track can show another one than that of its source

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-24 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tracks", sa.Column("cover_id", sa.String(), nullable=True))
    op.execute("UPDATE tracks SET cover_id = youtube_id WHERE has_cover = 1")
    op.create_index("ix_tracks_cover_id", "tracks", ["cover_id"])
    op.drop_column("tracks", "has_cover")


def downgrade() -> None:
    op.add_column("tracks", sa.Column("has_cover", sa.Boolean(), server_default=sa.text("0"), nullable=False))
    # A chosen cover cannot be shown any more; the one of the source is still there.
    op.execute("UPDATE tracks SET has_cover = 1 WHERE cover_id IS NOT NULL")
    op.drop_index("ix_tracks_cover_id", table_name="tracks")
    op.drop_column("tracks", "cover_id")
