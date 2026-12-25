"""SQLite snapshots: one a day, and one at any time with `python -m homejam.backup`.

`VACUUM INTO` writes a compact snapshot of the live database into a new file. The target path cannot be a
bound parameter, so it is quoted safely: the path is built by the app and contains no quote, but `'` is still
doubled. Only the newest daily snapshots are kept. They lie next to the live database and leave out the audio
files: `scripts/backup.sh` copies everything to another computer."""

import logging
import os
import sqlite3
import sys
from contextlib import closing
from datetime import date
from pathlib import Path

from sqlalchemy import Engine, text

from homejam.config import Settings, get_settings
from homejam.db import make_engine

logger = logging.getLogger(__name__)

# `backups/homejam-YYYY-MM-DD.db`, the 7 newest are kept.
BACKUP_PATTERN = "homejam-*.db"
DEFAULT_KEEP = 7
# Always the same name, so a backup of the files has one place to look. The pattern above does not match it.
LATEST = "latest.db"


def run_backup(engine: Engine, settings: Settings, today: date) -> Path | None:
    """Snapshot the database to `backups/homejam-<today>.db` and prune old snapshots. Returns the
    backup path, or None when the file of today already exists (then nothing is written)."""
    backups_dir = settings.backups_dir
    backups_dir.mkdir(parents=True, exist_ok=True)
    target = backups_dir / f"homejam-{today.isoformat()}.db"
    if target.exists():
        logger.info("Backup for %s already exists, skipping", today.isoformat())
        return None
    _snapshot(engine, target)
    deleted = prune_backups(backups_dir)
    logger.info("Backup written to %s", target)
    if deleted:
        logger.info("Removed %s old backups", len(deleted))
    return target


def write_latest(engine: Engine, settings: Settings) -> Path:
    """Replace `backups/latest.db` with a checked snapshot of this moment. The old one stays until the new one
    is complete."""
    settings.backups_dir.mkdir(parents=True, exist_ok=True)
    target = settings.backups_dir / LATEST
    unfinished = target.with_suffix(".new")
    unfinished.unlink(missing_ok=True)
    try:
        _snapshot(engine, unfinished)
        with closing(sqlite3.connect(unfinished)) as copy:
            result = copy.execute("PRAGMA integrity_check").fetchone()[0]
        if result != "ok":
            raise RuntimeError(f"The snapshot is damaged: {result}")
        unfinished.replace(target)
    finally:
        unfinished.unlink(missing_ok=True)
    return target


def _snapshot(engine: Engine, target: Path) -> None:
    quoted_path = str(target).replace("'", "''")
    with engine.begin() as conn:
        conn.execute(text(f"VACUUM INTO '{quoted_path}'"))


def prune_backups(backups_dir: Path, keep: int = DEFAULT_KEEP) -> list[Path]:
    """Delete all but the `keep` newest `homejam-*.db` files (ordered by name, which is the date);
    returns the deleted files."""
    backups = sorted(backups_dir.glob(BACKUP_PATTERN), key=lambda path: path.name, reverse=True)
    deleted: list[Path] = []
    for path in backups[keep:]:
        path.unlink(missing_ok=True)
        deleted.append(path)
    return deleted


def main() -> None:
    os.umask(0o077)
    settings = get_settings()
    if not settings.db_path.is_file():
        sys.exit(f"There is no database at {settings.db_path}")
    engine = make_engine(settings.db_path)
    try:
        print(write_latest(engine, settings))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
