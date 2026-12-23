"""appearance: brightness and color of the app, colors of the covers

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-22 20:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # `users.theme` only allows dark and light. SQLite could change its CHECK only by building the table
    # again, and dropping the old one would delete everything that belongs to the users through the foreign
    # keys. So `brightness` replaces it and `theme` stays unused.
    op.execute(
        "ALTER TABLE users ADD COLUMN brightness VARCHAR DEFAULT 'system' NOT NULL "
        "CONSTRAINT ck_users_brightness CHECK (brightness IN ('system', 'dark', 'light'))"
    )
    op.execute(
        "ALTER TABLE users ADD COLUMN color VARCHAR DEFAULT 'cover' NOT NULL "
        "CONSTRAINT ck_users_color CHECK "
        "(color IN ('cover', 'ocean', 'honey', 'coral', 'fir', 'lilac', 'graphite'))"
    )
    # Dark was the default, so it says nothing about what the user wants; light was chosen.
    op.execute("UPDATE users SET brightness = 'light' WHERE theme = 'light'")
    op.add_column("tracks", sa.Column("cover_hue", sa.Integer(), nullable=True))
    op.add_column("tracks", sa.Column("cover_saturation", sa.Float(), nullable=True))


def downgrade() -> None:
    op.execute("UPDATE users SET theme = CASE brightness WHEN 'light' THEN 'light' ELSE 'dark' END")
    op.drop_column("tracks", "cover_saturation")
    op.drop_column("tracks", "cover_hue")
    op.execute("ALTER TABLE users DROP COLUMN color")
    op.execute("ALTER TABLE users DROP COLUMN brightness")
