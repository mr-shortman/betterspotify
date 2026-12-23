"""snapcast outputs

Revision ID: 0008
Revises: 0007
Create Date: 2026-12-22 13:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

user_outputs = sa.table(
    "user_outputs",
    sa.column("user_id", sa.Integer()),
    sa.column("output_id", sa.Integer()),
    sa.column("created_at", sa.DateTime()),
)


def _allow_kinds(kinds: str) -> None:
    # SQLite can only change a CHECK by building the table again. Dropping the old one would delete the
    # speakers of all accounts through the foreign key, so they are put aside.
    connection = op.get_bind()
    added = [dict(row) for row in connection.execute(sa.select(user_outputs)).mappings()]
    connection.execute(sa.delete(user_outputs))
    with op.batch_alter_table("outputs", recreate="always") as batch_op:
        batch_op.create_check_constraint("ck_outputs_kind", f"kind IN ({kinds})")
    if added:
        op.bulk_insert(user_outputs, added)


def upgrade() -> None:
    _allow_kinds("'local', 'cast', 'sonos', 'dlna', 'snapcast'")


def downgrade() -> None:
    op.execute("DELETE FROM user_outputs WHERE output_id IN (SELECT id FROM outputs WHERE kind = 'snapcast')")
    op.execute("DELETE FROM outputs WHERE kind = 'snapcast'")
    _allow_kinds("'local', 'cast', 'sonos', 'dlna'")
