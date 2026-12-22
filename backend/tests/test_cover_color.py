"""Color of the covers (SPEC §6.5): the measurement, and that every way to a cover also leads to its color."""

from pathlib import Path

import pytest
from alembic import command
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from betterspotify import paths
from betterspotify.cover_color import dominant_color, fill_missing_colors, measure_cover
from betterspotify.db import make_engine
from betterspotify.media import MediaError
from betterspotify.migrate import alembic_config
from tests.helpers import create_track, db_session
from tests.media_helpers import make_image

NOW = "2026-12-22 10:00:00.000000"


@pytest.mark.parametrize(
    ("rgb", "hue"),
    [((230, 30, 30), 27), ((240, 220, 20), 104), ((30, 160, 60), 148), ((30, 80, 220), 264)],
)
def test_one_color(rgb: tuple[int, int, int], hue: int) -> None:
    color = dominant_color(bytes(rgb) * 100)
    assert abs(color.hue - hue) <= 3
    assert color.saturation == 1


def test_gray_covers_have_no_saturation() -> None:
    assert dominant_color(bytes((120, 120, 120)) * 100).saturation == 0
    assert dominant_color(bytes((0, 0, 0)) * 50 + bytes((255, 255, 255)) * 50).saturation == 0


def test_a_strong_color_beats_a_large_dark_area() -> None:
    red_on_black = bytes((0, 0, 0)) * 70 + bytes((220, 30, 30)) * 30
    color = dominant_color(red_on_black)
    assert abs(color.hue - 27) <= 3
    assert color.saturation == 1


def test_measure_cover_reads_a_picture(tmp_path: Path) -> None:
    color = measure_cover(make_image(tmp_path / "cover.jpg", 120, 120))
    assert 0 <= color.hue < 360
    assert color.saturation == 1
    broken = tmp_path / "broken.jpg"
    broken.write_bytes(b"no picture")
    with pytest.raises(MediaError):
        measure_cover(broken)


def test_old_covers_get_their_color_once(app: FastAPI, admin_client: TestClient) -> None:
    settings = app.state.settings
    with db_session(admin_client) as db:
        with_cover = create_track(db, settings, "withcover01").id
        without_cover = create_track(db, settings, "nocover0001", with_file=False).id
        file_gone = create_track(db, settings, "filegone001").id
    paths.absolute(settings, paths.cover_rel_path("filegone001", 120)).unlink()
    assert admin_client.get(f"/api/tracks/{with_cover}").json()["cover_color"] is None

    assert fill_missing_colors(app.state.sessionmaker, settings) == 1
    color = admin_client.get(f"/api/tracks/{with_cover}").json()["cover_color"]
    assert set(color) == {"hue", "saturation"}
    for track_id in (without_cover, file_gone):
        assert admin_client.get(f"/api/tracks/{track_id}").json()["cover_color"] is None
    assert fill_missing_colors(app.state.sessionmaker, settings) == 0


def test_migration_keeps_the_users_and_a_chosen_light_theme(tmp_path: Path) -> None:
    engine = make_engine(tmp_path / "test.db")
    config = alembic_config(engine)
    command.upgrade(config, "0010")
    with engine.begin() as db:
        for name, theme in (("ada", "dark"), ("bob", "light")):
            db.execute(
                text(
                    "INSERT INTO users (username, password_hash, role, theme, created_at) "
                    "VALUES (:name, 'x', 'user', :theme, :now)"
                ),
                {"name": name, "theme": theme, "now": NOW},
            )
    command.upgrade(config, "0011")
    query = text("SELECT username, brightness, color FROM users ORDER BY id")
    with engine.connect() as db:
        assert [tuple(row) for row in db.execute(query)] == [
            ("ada", "system", "cover"),
            ("bob", "light", "cover"),
        ]
    command.downgrade(config, "0010")
    with engine.connect() as db:
        themes = db.execute(text("SELECT theme FROM users ORDER BY id")).scalars().all()
    assert themes == ["dark", "light"]
    engine.dispose()
