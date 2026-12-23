"""song radio: temporary tracks, the running radio of a user and what became of its songs

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-23 16:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tracks", sa.Column("temporary_until", sa.DateTime(), nullable=True))
    op.create_index("ix_tracks_temporary_until", "tracks", ["temporary_until"])
    op.create_table(
        "radios",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
    )
    op.create_table(
        "radio_feedback",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("youtube_id", sa.String(), nullable=False),
        sa.Column("seed_id", sa.String(), nullable=True),
        sa.Column("result", sa.String(), nullable=False),
        sa.Column("played_ms", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("result IN ('heard', 'skipped', 'kept')", name="ck_radio_feedback_result"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id", "youtube_id"),
    )


def downgrade() -> None:
    op.drop_table("radio_feedback")
    op.drop_table("radios")
    op.drop_index("ix_tracks_temporary_until", table_name="tracks")
    op.drop_column("tracks", "temporary_until")
