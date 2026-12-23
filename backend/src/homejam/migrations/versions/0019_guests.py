"""`A feat. B` is no artist of its own: its tracks and albums go to A, the titles name B

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-23 09:00:00.000000
"""

import re
import unicodedata
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Copies of `metadata.split_guests` and `fuzzy.normalize_name`, as they were at this revision.
GUESTS = re.compile(
    r"^(?P<main>.*?\S)\s*(?P<open>[(\[])?\s*\b(?:feat|ft|featuring)\b(?:\.\s*|\s+)(?P<guests>[^\s&,;+/].*)$",
    re.IGNORECASE,
)


def _normalize(name: str) -> str:
    decomposed = unicodedata.normalize("NFKD", name)
    without_marks = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    spaced = "".join(ch if ch.isalnum() else " " for ch in without_marks.casefold())
    return " ".join(spaced.split())


def _split(name: str) -> tuple[str, str] | None:
    match = GUESTS.match(" ".join(name.split()))
    if match is None:
        return None
    main, guests = match["main"].rstrip(" ,;-"), match["guests"]
    if match["open"]:
        if guests[-1] not in ")]":
            return None
        guests = guests[:-1].rstrip()
    return (main, guests) if _normalize(main) and _normalize(guests) else None


def upgrade() -> None:
    db = op.get_bind()

    def run(statement: str, **values: object) -> Any:
        return db.execute(sa.text(statement), values)

    for artist_id, name in run("SELECT id, name FROM artists ORDER BY id").all():
        split = _split(name)
        if split is None:
            continue
        main, guests = split
        normalized = _normalize(main)
        find = "SELECT id FROM artists WHERE name_normalized = :normalized"
        target = run(find, normalized=normalized).scalar()
        if target is None:
            run(
                "INSERT INTO artists (name, name_normalized) VALUES (:n, :normalized)",
                n=main,
                normalized=normalized,
            )
            target = run(find, normalized=normalized).scalar_one()

        # An album that both have becomes one, with the favorites of both.
        for album_id, title, year in run(
            "SELECT id, title_normalized, year FROM albums WHERE artist_id = :id", id=artist_id
        ).all():
            same = run(
                "SELECT id FROM albums WHERE artist_id = :target AND title_normalized = :title",
                target=target,
                title=title,
            ).scalar()
            if same is None:
                run("UPDATE albums SET artist_id = :target WHERE id = :id", target=target, id=album_id)
                continue
            run("UPDATE albums SET year = COALESCE(year, :year) WHERE id = :id", year=year, id=same)
            run("UPDATE tracks SET album_id = :same WHERE album_id = :id", same=same, id=album_id)
            run(
                "INSERT OR IGNORE INTO album_favorites (user_id, album_id, created_at) "
                "SELECT user_id, :same, created_at FROM album_favorites WHERE album_id = :id",
                same=same,
                id=album_id,
            )
            run("DELETE FROM album_favorites WHERE album_id = :id", id=album_id)
            run("DELETE FROM albums WHERE id = :id", id=album_id)

        guest_words = set(_normalize(guests).split())
        for track_id, title in run("SELECT id, title FROM tracks WHERE artist_id = :id", id=artist_id).all():
            if not guest_words <= set(_normalize(title).split()):
                title = f"{title} (feat. {guests})"
            run(
                "UPDATE tracks SET artist_id = :target, title = :title WHERE id = :id",
                target=target,
                title=title,
                id=track_id,
            )
        run("DELETE FROM artists WHERE id = :id", id=artist_id)

    # The index also has the names of the albums, so it is filled again as a whole.
    run("DELETE FROM tracks_fts")
    run(
        "INSERT INTO tracks_fts (rowid, title, artist, album) "
        "SELECT t.id, t.title, a.name, COALESCE(al.title, '') FROM tracks t "
        "JOIN artists a ON a.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id"
    )


def downgrade() -> None:
    """The former artists are not known any more; the titles still name the guests."""
