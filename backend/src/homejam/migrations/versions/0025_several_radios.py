"""several radios per user, and whether they stand among the playlists

Revision ID: 0025
Revises: 0022
Create Date: 2026-12-24 13:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0025"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _create(*key: str) -> None:
    columns = [sa.Column(name, sa.Integer(), nullable=False) for name in key]
    op.create_table(
        "radios_new",
        *columns,
        sa.Column("state", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint(*key),
    )


def _replace() -> None:
    op.drop_table("radios")
    op.rename_table("radios_new", "radios")


def upgrade() -> None:
    _create("user_id", "seed_track_id")
    op.execute(
        "INSERT INTO radios_new (user_id, seed_track_id, state, updated_at) "
        "SELECT user_id, json_extract(state, '$.seed.track_id'), state, updated_at FROM radios"
    )
    _replace()
    op.add_column(
        "users", sa.Column("show_radios", sa.Boolean(), server_default=sa.text("1"), nullable=False)
    )


def downgrade() -> None:
    op.drop_column("users", "show_radios")
    _create("user_id")
    # Only the last one of every user stays. SQLite takes the other columns from the row with the maximum.
    op.execute(
        "INSERT INTO radios_new (user_id, state, updated_at) "
        "SELECT user_id, state, max(updated_at) FROM radios GROUP BY user_id"
    )
    _replace()
