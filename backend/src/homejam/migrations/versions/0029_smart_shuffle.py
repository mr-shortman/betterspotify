"""how often the smart shuffle adds a song

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-25 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0029"
down_revision: str | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("smart_shuffle_every", sa.Integer(), server_default=sa.text("3"), nullable=False)
    )


def downgrade() -> None:
    op.drop_column("users", "smart_shuffle_every")
