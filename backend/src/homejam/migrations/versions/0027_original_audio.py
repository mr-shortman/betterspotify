"""Original audio measurements, recording matches and automatic imports."""

import sqlalchemy as sa
from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for table in ("tracks", "uploads"):
        op.add_column(table, sa.Column("source_audio", sa.JSON(), nullable=True))
        op.add_column(table, sa.Column("recording_id", sa.String(), nullable=True))
        op.add_column(table, sa.Column("isrc", sa.String(), nullable=True))
    op.create_index("ix_tracks_recording_id", "tracks", ["recording_id"])
    op.add_column("uploads", sa.Column("auto_private", sa.Boolean(), nullable=True))
    op.create_table(
        "scan_entries",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("key", sa.String(), primary_key=True),
        sa.Column("signature", sa.String(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("scan_entries")
    op.drop_column("uploads", "auto_private")
    op.drop_index("ix_tracks_recording_id", table_name="tracks")
    for table in ("tracks", "uploads"):
        for column in ("source_audio", "recording_id", "isrc"):
            op.drop_column(table, column)
