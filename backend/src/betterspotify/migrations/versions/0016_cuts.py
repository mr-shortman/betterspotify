"""cut tracks: which part of the audio a track plays

0015 belongs to the private tracks of feature/private-music. Whichever of the two is merged last has to name
the other one as its `down_revision`.

Revision ID: 0016
Revises: 0014
Create Date: 2026-12-22 23:50:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0016"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tracks", sa.Column("source_id", sa.String(), nullable=True))
    op.add_column("tracks", sa.Column("cut_start_ms", sa.Integer(), nullable=True))
    op.add_column("tracks", sa.Column("cut_end_ms", sa.Integer(), nullable=True))
    op.create_index("ix_tracks_source_id", "tracks", ["source_id"])


def downgrade() -> None:
    op.drop_index("ix_tracks_source_id", table_name="tracks")
    op.drop_column("tracks", "cut_end_ms")
    op.drop_column("tracks", "cut_start_ms")
    op.drop_column("tracks", "source_id")
