"""where a play came from: the playlist, album, radio, … that was playing

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-25 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("play_history", sa.Column("context_type", sa.String(), nullable=True))
    op.add_column("play_history", sa.Column("context_id", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("play_history", "context_id")
    op.drop_column("play_history", "context_type")
