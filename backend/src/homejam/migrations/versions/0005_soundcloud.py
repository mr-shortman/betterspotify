"""soundcloud

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-21 10:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tracks", sa.Column("soundcloud_url", sa.String(), nullable=True))
    op.create_index("ix_tracks_soundcloud_url", "tracks", ["soundcloud_url"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_tracks_soundcloud_url", table_name="tracks")
    op.drop_column("tracks", "soundcloud_url")
