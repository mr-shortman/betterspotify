"""Takes over the data of a server from before the app was called Homejam.

Runs before it opens the database."""

import logging
import sqlite3
from contextlib import closing

from homejam.config import Settings

logger = logging.getLogger(__name__)

OLD_NAME = "betterspotify"


def adopt_old_data(settings: Settings) -> None:
    """Rename the database and its backups. Does nothing when the database already has the new name."""
    old = settings.data_dir / f"{OLD_NAME}.db"
    if not old.exists() or settings.db_path.exists():
        return
    # Closing the last connection also writes the WAL file into the database and deletes it.
    with closing(sqlite3.connect(old, timeout=30)) as db, db:
        tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        for table, column in (("sessions", "user_agent"), ("devices", "name")):
            if table in tables:
                db.execute(f"UPDATE {table} SET {column} = replace({column}, ?, 'Homejam')", (OLD_NAME,))
    # The database last: when this is interrupted, the next start goes on.
    for backup in settings.backups_dir.glob(f"{OLD_NAME}-*.db"):
        target = backup.with_name(backup.name.replace(OLD_NAME, "homejam", 1))
        if not target.exists():
            backup.rename(target)
    for suffix in ("-wal", "-shm", ""):
        part = old.with_name(old.name + suffix)
        if part.exists():
            part.rename(settings.db_path.with_name(settings.db_path.name + suffix))
    logger.info("Database renamed from %s to %s", old.name, settings.db_path.name)
