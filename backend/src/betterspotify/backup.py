"""Daily SQLite snapshot backups (SPEC §8 "Backup").

`VACUUM INTO` writes a compact snapshot of the live database into a new file. The target path cannot be a
bound parameter, so it is quoted safely: the path is built by the app and contains no quote, but `'` is still
doubled. Only the newest snapshots are kept; audio files are never backed up (they can be
re-downloaded)."""

import logging
from datetime import date
from pathlib import Path

from sqlalchemy import Engine, text

from betterspotify.config import Settings

logger = logging.getLogger(__name__)

# SPEC §8: `backups/betterspotify-YYYY-MM-DD.db`, the 7 newest are kept.
BACKUP_PATTERN = "betterspotify-*.db"
DEFAULT_KEEP = 7


def run_backup(engine: Engine, settings: Settings, today: date) -> Path | None:
    """Snapshot the database to `backups/betterspotify-<today>.db` and prune old snapshots. Returns the
    backup path, or None when the file of today already exists (then nothing is written)."""
    backups_dir = settings.backups_dir
    backups_dir.mkdir(parents=True, exist_ok=True)
    target = backups_dir / f"betterspotify-{today.isoformat()}.db"
    if target.exists():
        logger.info("Backup for %s already exists, skipping", today.isoformat())
        return None
    quoted_path = str(target).replace("'", "''")
    with engine.begin() as conn:
        conn.execute(text(f"VACUUM INTO '{quoted_path}'"))
    deleted = prune_backups(backups_dir)
    logger.info("Backup written to %s", target)
    if deleted:
        logger.info("Removed %s old backups", len(deleted))
    return target


def prune_backups(backups_dir: Path, keep: int = DEFAULT_KEEP) -> list[Path]:
    """Delete all but the `keep` newest `betterspotify-*.db` files (ordered by name, which is the date);
    returns the deleted files."""
    backups = sorted(backups_dir.glob(BACKUP_PATTERN), key=lambda path: path.name, reverse=True)
    deleted: list[Path] = []
    for path in backups[keep:]:
        path.unlink(missing_ok=True)
        deleted.append(path)
    return deleted
