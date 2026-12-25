"""Poll the folder of the operator in a thread. Import only our own new files, never those of a user."""

import asyncio
import hashlib
import logging
import os
import stat
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from homejam import paths
from homejam.config import Settings
from homejam.db import begin_write
from homejam.errors import AppError
from homejam.events import EventPublisher, changed, track_event
from homejam.importer import job_event
from homejam.models import ScanEntry, Upload, User, utcnow
from homejam.schemas import UtcDateTime
from homejam.uploads import MAX_FILE_BYTES, add_upload, import_uploads
from homejam.worker import Worker

logger = logging.getLogger(__name__)
# A large folder becomes a few jobs, and the first songs can be heard before everything is copied.
MAX_JOB_SONGS = 100
# In front of the signature of a file without readable audio: it is not copied again until it changes.
_UNREADABLE = "unreadable:"
_EXTENSIONS = frozenset(
    [
        ".aac",
        ".aif",
        ".aiff",
        ".alac",
        ".ape",
        ".caf",
        ".dsf",
        ".flac",
        ".m4a",
        ".m4b",
        ".mka",
        ".mp3",
        ".mp4",
        ".mpc",
        ".oga",
        ".ogg",
        ".opus",
        ".tta",
        ".wav",
        ".webm",
        ".wma",
        ".wv",
    ]
)


@dataclass(frozen=True)
class Incoming:
    """A copy in the tmp directory, and what `scan_entries` remembers of the original."""

    key: str
    signature: str
    file: Path
    name: str
    shown: str  # in the log


class ScanStatus(BaseModel):
    private: bool
    scanning: bool = False
    last_scan: UtcDateTime | None = None
    skipped: int = 0


class Scanner:
    def __init__(
        self,
        settings: Settings,
        sessions: sessionmaker[Session],
        events: EventPublisher,
        worker: Worker,
    ) -> None:
        self.settings = settings
        self.sessions = sessions
        self.events = events
        self.worker = worker
        self.stop = threading.Event()
        self.status = ScanStatus(private=settings.import_private)

    @property
    def enabled(self) -> bool:
        named = self.settings.import_user or self.settings.import_user_id
        return self.settings.import_folder is not None and bool(named)

    def is_owner(self, user: User) -> bool:
        if self.settings.import_user:
            return user.username == self.settings.import_user
        return user.id == self.settings.import_user_id

    def _owner_id(self, db: Session) -> int | None:
        if self.settings.import_user:
            return db.scalar(select(User.id).where(User.username == self.settings.import_user))
        return db.scalar(select(User.id).where(User.id == self.settings.import_user_id))

    async def run(self) -> None:
        if not self.enabled:
            if self.settings.import_folder:
                logger.warning("Set IMPORT_USER to enable automatic imports")
            return
        try:
            while True:
                try:
                    await asyncio.to_thread(self.scan)
                except Exception:
                    logger.exception("Automatic import failed")
                await asyncio.sleep(self.settings.import_scan_seconds)
        finally:
            self.stop.set()

    def scan(self) -> None:
        folder = self.settings.import_folder
        if not folder or not self.enabled:
            return
        with self.sessions() as db:
            owner = self._owner_id(db)
            if owner is None:
                logger.warning("Automatic import user not found")
                return
            # One query for the entire tree. A scan with no changes needs no sessions per song.
            known = {
                key: signature
                for key, signature in db.execute(
                    select(ScanEntry.key, ScanEntry.signature).where(ScanEntry.user_id == owner)
                )
            }
        self.status.scanning = True
        self.status.skipped = 0
        try:
            self._folder(owner, folder, known)
        finally:
            self.status.last_scan = utcnow()
            self.status.scanning = False

    def _accept(self, owner: int, files: Sequence[Incoming]) -> int:
        """Import the files as one job and remember them; returns how many could not be read."""
        if self.stop.is_set():
            return 0
        failed = 0
        with self.sessions() as db:
            user = db.get(User, owner)
            if user is None:
                return 0
            added: dict[int, str] = {}
            entries: list[ScanEntry] = []
            for item in files:
                signature = item.signature
                try:
                    upload = add_upload(
                        db,
                        self.settings,
                        owner,
                        item.file,
                        item.name,
                        auto_private=self.settings.import_private,
                    )
                    added[upload.id] = upload.source_id
                except OSError:
                    failed += 1
                    continue
                except AppError as exc:
                    if exc.code == "invalid_audio":
                        logger.warning("No readable audio in %s, skipped until it changes", item.shown)
                        signature = _UNREADABLE + signature
                        failed += 1
                    elif exc.code != "already_in_library":
                        raise
                entries.append(ScanEntry(user_id=owner, key=item.key, signature=signature))
            # Uploads that waited before may have another privacy than the current setting.
            if added:
                for private in (True, False):
                    self._import(db, user, added, private)
                self.events.publish(changed("uploads", owner))
            for entry in entries:
                db.merge(entry)
            db.commit()
        return failed

    def _import(self, db: Session, user: User, added: dict[int, str], private: bool) -> None:
        # add_upload committed. A concurrent review might have already consumed some files.
        begin_write(db)
        uploads = db.scalars(
            select(Upload)
            .where(Upload.id.in_(added), Upload.user_id == user.id, Upload.auto_private.is_(private))
            .execution_options(populate_existing=True)
        ).all()
        uploads = [upload for upload in uploads if added[upload.id] == upload.source_id]
        if not uploads:
            db.rollback()
            return
        result = import_uploads(db, self.settings, user, only=uploads, private=private)
        if result.job:
            self.events.publish(job_event(result.job))
            for track in result.tracks:
                self.events.publish(track_event(track))
            self.worker.wake()

    def _folder(self, owner: int, root: Path, known: dict[str, str]) -> None:
        data = self.settings.data_dir.resolve()
        if not root.is_absolute() or not root.is_dir() or root.resolve() != root or root.is_relative_to(data):
            self.status.skipped += 1
            return
        root = root.resolve()

        def failed(_: OSError) -> None:
            self.status.skipped += 1

        batch: list[Incoming] = []

        def flush() -> None:
            try:
                self.status.skipped += self._accept(owner, batch)
            finally:
                for item in batch:
                    item.file.unlink(missing_ok=True)
                batch.clear()

        try:
            # No symlink traversal, including in ancestors. Open relative to a pinned directory descriptor.
            for directory, dirs, names, fd in os.fwalk(root, onerror=failed, follow_symlinks=False):
                dirs[:] = [d for d in dirs if not d.startswith(".") and Path(directory, d) != data]
                for name in sorted(names):
                    if self.stop.is_set():
                        return
                    if name.startswith(".") or Path(name).suffix.lower() not in _EXTENSIONS:
                        continue
                    try:
                        item = self._fetch(root, Path(directory, name), fd, known)
                    except OSError:
                        self.status.skipped += 1
                        continue
                    if item is not None:
                        batch.append(item)
                    if len(batch) >= MAX_JOB_SONGS:
                        flush()
            if batch:
                flush()
        finally:
            for item in batch:
                item.file.unlink(missing_ok=True)

    def _fetch(self, root: Path, path: Path, folder_fd: int, known: dict[str, str]) -> Incoming | None:
        """Copy a new or changed file that is no longer being written."""
        info = os.stat(path.name, dir_fd=folder_fd, follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode) or info.st_mtime > time.time() - 5:
            return None
        key = hashlib.sha256(os.fsencode(path)).hexdigest()
        signature = f"{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"
        if known.get(key) == signature:
            return None
        if known.get(key) == _UNREADABLE + signature:
            self.status.skipped += 1
            return None
        if not 0 < info.st_size <= MAX_FILE_BYTES or not paths.has_space(self.settings, info.st_size):
            self.status.skipped += 1
            return None
        target = paths.tmp_dir(self.settings) / f"scan-{key}"
        complete = False
        try:
            handle = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder_fd)
            with os.fdopen(handle, "rb") as source, target.open("wb") as dest:
                if not os.path.samestat(info, os.fstat(handle)):
                    return None
                left = info.st_size
                while left and not self.stop.is_set():
                    chunk = source.read(min(left, 1024**2))
                    if not chunk:
                        break
                    if not paths.has_space(self.settings, len(chunk)):
                        raise OSError("Not enough space for import")
                    dest.write(chunk)
                    left -= len(chunk)
                complete = not left and os.fstat(handle).st_mtime_ns == info.st_mtime_ns
        finally:
            if not complete:
                target.unlink(missing_ok=True)
        if not complete:
            return None
        # Linux allows names that are no UTF-8, the database does not.
        shown = os.fsencode(path.relative_to(root)).decode("utf-8", "replace")
        return Incoming(key, signature, target, Path(shown).name, shown)
