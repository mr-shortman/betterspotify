"""Own music files. An uploaded file waits in `uploads` until its user imports it; the import is
a normal job whose items the worker makes from the files instead of downloads."""

import hashlib
import re
import time
from base64 import urlsafe_b64encode
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from homejam import catalog, media, paths
from homejam.config import Settings
from homejam.errors import AppError
from homejam.importer import detach_items, refresh_job
from homejam.matching import comparable_title, strip_featuring
from homejam.metadata import title_with_guests
from homejam.models import Album, Artist, ImportJob, ImportJobItem, Track, Upload, User, utcnow
from homejam.visibility import in_library, usable_tracks, visible_to

# `import_jobs.url` of an import of own files.
UPLOAD_JOB_URL = "upload:"
MAX_FILE_BYTES = 1024**3
MAX_NAME_LENGTH = 200
# Two recordings with the same title and artist may be the same song up to this difference. The user decides.
SAME_SONG_TOLERANCE_S = 5
# A file that belongs to nothing is deleted when it is older than this.
UNUSED_FILE_AGE_S = 3600
# Discs of one album follow each other: `track_number` only orders the album.
DISC_OFFSET = 1000
UNKNOWN_ARTIST = "Unknown artist"

_NUMBER_PREFIX = re.compile(r"^(?:\d{1,3}\s*[-._)]\s*|0\d\s+)(?=\S)")
_ARTIST_SEPARATOR = re.compile(r"\s*[,;&/]\s*|\s+(?:x|and|und|vs\.?)\s+", re.IGNORECASE)


# --- metadata -------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class FileMetadata:
    title: str
    artist: str
    album: str | None
    album_artist: str | None  # only when it is not `artist`
    track_number: int | None
    year: int | None


def _clean(value: str | None) -> str | None:
    """One line without control characters, at most 200 characters; None when nothing is left."""
    if value is None:
        return None
    text = "".join(char if char.isprintable() else " " for char in value)
    return " ".join(text.split())[:MAX_NAME_LENGTH].strip() or None


def _first_name(value: str | None) -> str | None:
    """Several artists in one tag are joined with `;` by ffmpeg."""
    return _clean(value.split(";")[0]) if value is not None else None


def _leading_int(value: str | None) -> int | None:
    match = re.match(r"\s*(\d{1,4})", value or "")
    return int(match[1]) or None if match is not None else None


def read_metadata(tags: Mapping[str, str], file_name: str) -> FileMetadata:
    """The tags of the file; without them `01 - Artist - Title.mp3` is read from the file name."""

    def tag(*names: str) -> str | None:
        return next((tags[name] for name in names if tags.get(name, "").strip()), None)

    stem = _clean(Path(file_name).stem.replace("_", " ")) or "Unknown title"
    name = _NUMBER_PREFIX.sub("", stem)
    left, separator, right = name.partition(" - ")
    artist_of_name = left.strip() if separator and right.strip() else None

    title = _clean(tag("title"))
    artist = _first_name(tag("artist"))
    if title is None:
        title = right.strip() if artist_of_name is not None else name
    if artist is None:
        artist = _first_name(tag("album_artist", "albumartist", "album artist")) or artist_of_name
    artist = artist or UNKNOWN_ARTIST

    album_artist = _first_name(tag("album_artist", "albumartist", "album artist"))
    if album_artist is None and tags.get("compilation", "").strip() == "1":
        album_artist = "Various Artists"
    number = _leading_int(tag("track", "tracknumber"))
    disc = _leading_int(tag("disc", "discnumber"))
    if number is not None and disc is not None:
        number += (disc - 1) * DISC_OFFSET
    year = _leading_int(tag("date", "year"))
    return FileMetadata(
        title=title,
        artist=artist,
        album=_clean(tag("album")),
        album_artist=album_artist if album_artist != artist else None,
        track_number=number,
        year=year if year is not None and 1900 <= year <= 2100 else None,
    )


# --- files ----------------------------------------------------------------------------------------------


def recording_tags(tags: Mapping[str, str]) -> tuple[str | None, str | None]:
    """Picard's MUSICBRAINZ_TRACKID identifies the recording, not the track of a release."""
    tags = {key.lower().replace(" ", "").replace("_", ""): value for key, value in tags.items()}
    mbid = tags.get("musicbrainzrecordingid") or tags.get("musicbrainztrackid", "")
    try:
        recording = str(UUID(mbid.strip()))
    except ValueError:
        recording = None
    isrc = (tags.get("isrc") or tags.get("tsrc", "")).upper().replace("-", "").strip()
    return recording, isrc if re.fullmatch(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}", isrc) else None


def source_id_of(digest: bytes) -> str:
    """The id of a file, in the form of a YouTube id because covers, bridges and apps expect one."""
    return urlsafe_b64encode(digest).decode()[:11]


def hash_file(path: Path) -> str:
    with path.open("rb") as file:
        return source_id_of(hashlib.file_digest(file, "sha256").digest())


def _is_needed(db: Session, source_id: str) -> bool:
    """Whether the file still waits for its import, or its job item could still use it."""
    if db.scalar(select(Upload.id).where(Upload.source_id == source_id).limit(1)) is not None:
        return True
    item = select(ImportJobItem.id).where(
        ImportJobItem.youtube_id == source_id,
        ImportJobItem.track_id.is_not(None),
        ImportJobItem.status.in_(("queued", "downloading", "processing", "failed")),
    )
    return db.scalar(item.limit(1)) is not None


def delete_unneeded(db: Session, settings: Settings, source_ids: Iterable[str]) -> None:
    for source_id in source_ids:
        if not _is_needed(db, source_id):
            paths.absolute(settings, paths.upload_rel_path(source_id)).unlink(missing_ok=True)


def clean_up(db: Session, settings: Settings, created_before: datetime) -> int:
    """Forget uploads that nobody imported and delete files that belong to nothing; returns the number of
    forgotten uploads. Commits."""
    old = db.scalars(
        select(Upload).where(Upload.created_at < created_before, Upload.auto_private.is_(None))
    ).all()
    for upload in old:
        db.delete(upload)
    db.commit()
    if settings.uploads_dir.is_dir():
        newest = time.time() - UNUSED_FILE_AGE_S
        unused = [file.name for file in settings.uploads_dir.iterdir() if file.stat().st_mtime < newest]
        delete_unneeded(db, settings, unused)
    return len(old)


# --- uploads --------------------------------------------------------------------------------------------


def restores_original(track: Track, source_id: str) -> bool:
    """An uncut upload from before originals were kept. The same file can restore it even after a rename."""
    return (
        track.uploaded
        and track.youtube_id == source_id
        and track.file_path is not None
        and track.source_audio is None
    )


def add_upload(
    db: Session,
    settings: Settings,
    user_id: int,
    file: Path,
    file_name: str,
    *,
    auto_private: bool | None = None,
) -> Upload:
    """Take over the received `file`. A file that already waits is not added twice. Commits."""
    try:
        info = media.probe_upload(file)
    except media.MediaError as exc:
        raise AppError(400, "invalid_audio", "Not a readable audio file") from exc
    source_id = hash_file(file)
    track = db.scalar(
        select(Track)
        .where(
            or_(Track.youtube_id == source_id, Track.source_id == source_id),
            Track.status != "failed",
            visible_to(user_id),
        )
        .limit(1)
    )
    if track is not None and not (track.status == "ready" and restores_original(track, source_id)):
        raise AppError(
            409, "already_in_library", "This file is already in the library", {"other_id": track.id}
        )

    target = paths.absolute(settings, paths.upload_rel_path(source_id))
    target.parent.mkdir(parents=True, exist_ok=True)
    size = file.stat().st_size
    file.replace(target)
    waiting = db.scalar(select(Upload).where(Upload.user_id == user_id, Upload.source_id == source_id))
    if waiting is not None:
        if auto_private is None and waiting.auto_private is not None:
            raise AppError(409, "awaiting_review", "The file is waiting under Audio quality")
        return waiting
    metadata = read_metadata(info.tags, file_name)
    recording_id, isrc = recording_tags(info.tags)
    upload = Upload(
        user_id=user_id,
        source_id=source_id,
        file_name=file_name,
        recording_id=recording_id,
        isrc=isrc,
        source_audio=info.audio.source(target).model_dump(),
        auto_private=auto_private,
        file_size=size,
        title=metadata.title,
        artist=metadata.artist,
        album=metadata.album,
        album_artist=metadata.album_artist,
        track_number=metadata.track_number,
        year=metadata.year,
        duration_s=info.duration_s,
        created_at=utcnow(),
    )
    db.add(upload)
    try:
        db.commit()
    except IntegrityError:
        # Two copies of the file arrived at the same time.
        db.rollback()
        return db.scalars(
            select(Upload).where(Upload.user_id == user_id, Upload.source_id == source_id)
        ).one()
    return upload


def waiting_uploads(db: Session, user_id: int, *, automatic: bool = False) -> list[Upload]:
    """In the order of albums, so that new tracks are added in it."""
    group = Upload.auto_private.is_not(None) if automatic else Upload.auto_private.is_(None)
    uploads = db.scalars(select(Upload).where(Upload.user_id == user_id, group)).all()
    return sorted(
        uploads,
        key=lambda upload: (
            (upload.album_artist or upload.artist).casefold(),
            (upload.album or "").casefold(),
            upload.track_number or 0,
            upload.file_name.casefold(),
            upload.id,
        ),
    )


# --- songs that are already in the library --------------------------------------------------------------


def _title_key(title: str) -> str:
    return comparable_title(title) or title.strip().casefold()


def _artist_keys(name: str) -> set[str]:
    """The whole name and the first of several artists: the library only keeps the first one."""
    names = {name, strip_featuring(name)}
    names |= {_ARTIST_SEPARATOR.split(value)[0] for value in names}
    return {key for key in map(catalog.normalize_name, names) if key}


@dataclass(frozen=True)
class Song:
    """What `LibrarySongs` compares, for songs that are not an upload."""

    title: str
    artist: str
    duration_s: int
    source_id: str


class LibrarySongs:
    """Finds tracks in the library of the user that may be the same song as an upload: same title and artist,
    nearly the same length."""

    def __init__(self, db: Session, user_id: int, uploads: Sequence[Upload | Song]) -> None:
        self._tracks: dict[tuple[str, str], list[Track]] = {}
        self._recordings: dict[str, list[Track]] = {}
        self._restore: dict[str, Track] = {}
        if not uploads:
            return
        wanted = {key for upload in uploads for key in _artist_keys(upload.artist)}
        artists = db.execute(select(Artist.id, Artist.name)).all()
        ids = [artist_id for artist_id, name in artists if _artist_keys(name) & wanted]
        recordings = {item.recording_id for item in uploads if isinstance(item, Upload) and item.recording_id}
        sources = {item.source_id for item in uploads if isinstance(item, Upload)}
        query = select(Track).where(
            or_(Track.artist_id.in_(ids), Track.recording_id.in_(recordings), Track.youtube_id.in_(sources)),
            in_library(user_id),
        )
        for track in db.scalars(query.options(selectinload(Track.artist))):
            self.add(track)

    def add(self, track: Track) -> None:
        if restores_original(track, track.youtube_id) and (
            track.private_to is not None or track.youtube_id not in self._restore
        ):
            self._restore[track.youtube_id] = track
        if track.recording_id:
            self._recordings.setdefault(track.recording_id, []).append(track)
        for artist in _artist_keys(track.artist.name):
            self._tracks.setdefault((_title_key(track.title), artist), []).append(track)

    def find(self, upload: Upload | Song) -> Track | None:
        if isinstance(upload, Upload) and upload.source_id in self._restore:
            return self._restore[upload.source_id]
        title = _title_key(upload.title)

        def difference(track: Track) -> int:
            return abs((track.duration_s or upload.duration_s) - upload.duration_s)

        found = {
            track.id: track
            for artist in _artist_keys(upload.artist)
            for track in self._tracks.get((title, artist), ())
            if track.youtube_id != upload.source_id and difference(track) <= SAME_SONG_TOLERANCE_S
        }
        if isinstance(upload, Upload) and upload.recording_id:
            found = {key: t for key, t in found.items() if not t.recording_id}
            for t in self._recordings.get(upload.recording_id, []):
                if t.youtube_id != upload.source_id and difference(t) <= SAME_SONG_TOLERANCE_S:
                    found[t.id] = t
        # One without audio only counts when there is nothing better, and the user's own copy comes first.
        return min(
            found.values(),
            key=lambda track: (
                track.status == "failed",
                isinstance(upload, Upload)
                and bool(upload.recording_id)
                and track.recording_id != upload.recording_id,
                track.private_to is None,
                difference(track),
                track.id,
            ),
            default=None,
        )


# --- import ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class UploadImport:
    job: ImportJob | None  # None when nothing could be imported
    tracks: list[Track]  # created or reset
    waiting: int


def _is_busy(db: Session, track: Track) -> bool:
    """The track is being loaded, or another own file is about to replace its audio."""
    if track.status in ("downloading", "processing"):
        return True
    queued = (
        select(ImportJobItem.id)
        .join(ImportJob, ImportJob.id == ImportJobItem.job_id)
        .where(
            ImportJobItem.track_id == track.id,
            ImportJobItem.status == "queued",
            ImportJob.url == UPLOAD_JOB_URL,
        )
    )
    return db.scalar(queued.limit(1)) is not None


def _album_of(db: Session, upload: Upload) -> Album | None:
    if upload.album is None:
        return None
    owner = catalog.get_or_create_artist(db, upload.album_artist or upload.artist)
    return catalog.get_or_create_album(db, owner, upload.album, upload.year)


def _complete(db: Session, track: Track, upload: Upload) -> None:
    """Fill what an existing track does not know about its album; everything else stays as it is."""
    if track.album is None:
        track.album = _album_of(db, upload)
        if track.album is not None:
            track.track_number = upload.track_number
    elif track.track_number is None and catalog.normalize_name(track.album.title) == catalog.normalize_name(
        upload.album or ""
    ):
        track.track_number = upload.track_number
    if track.year is None:
        track.year = upload.year


def _reset(track: Track) -> None:
    track.status = "pending"
    track.error_code = None
    track.error = None


def _new_track(db: Session, user: User, upload: Upload, private: bool) -> Track:
    artist = catalog.get_or_create_artist(db, upload.artist)
    album = _album_of(db, upload)
    track = Track(
        youtube_id=upload.source_id,
        uploaded=True,
        recording_id=upload.recording_id,
        isrc=upload.isrc,
        title=title_with_guests(upload.title, upload.artist),
        artist=artist,
        album=album,
        track_number=upload.track_number if album is not None else None,
        year=upload.year,
        duration_s=upload.duration_s,
        status="pending",
        source_title=upload.file_name,
        source_channel=upload.artist,
        added_by=user.id,
        added_at=utcnow(),
        private_to=user.id if private else None,
    )
    db.add(track)
    db.flush()
    return track


def _job_title(uploads: Sequence[Upload]) -> str:
    first = uploads[0]
    if len(uploads) == 1:
        return first.title
    albums = {(upload.album_artist or upload.artist, upload.album) for upload in uploads}
    if len(albums) == 1 and first.album is not None:
        return f"{first.album_artist or first.artist} - {first.album}"
    return f"{first.title} + {len(uploads) - 1}"


def import_uploads(
    db: Session,
    settings: Settings,
    user: User,
    *,
    private: bool = False,
    replace: Collection[int] = (),
    skip: Collection[int] = (),
    keep: Collection[int] = (),
    only: Upload | None = None,
) -> UploadImport:
    """Import what waits for `user`. A file whose song is already in the library is only imported when its id
    is in `replace` (the track gets the file as its audio) and dropped when it is in `skip`; without a
    decision it keeps waiting, and so does one whose track is busy. A track whose download failed has no audio
    to lose, so it gets the file without a decision.

    A private import never touches a shared track, because its file would be heard by everybody: instead of
    `replace` there is `keep`, a private track next to the shared one. Commits."""
    if only is not None and (only.user_id != user.id or (only.auto_private and not private)):
        raise AppError(403, "forbidden", "Cannot change the owner or share a private import")
    uploads = [only] if only is not None else waiting_uploads(db, user.id)
    dropped = [upload for upload in uploads if upload.id in skip]
    uploads = [upload for upload in uploads if upload.id not in skip]
    known = usable_tracks(db, user.id, [upload.source_id for upload in uploads], private)
    songs = LibrarySongs(db, user.id, uploads)
    created: list[Track] = []
    reset: list[Track] = []
    completed: list[Track] = []
    taken: list[tuple[Upload, Track, str]] = []
    for upload in uploads:
        status = "queued"
        track = known.get(upload.source_id)
        if track is not None and not restores_original(track, upload.source_id):
            # Another user imported the same file meanwhile, or its first import failed.
            if track.status == "failed":
                detach_items(db, track)
                _reset(track)
                reset.append(track)
            else:
                status = "reused"
        else:
            track = songs.find(upload)
            if private and track is not None and track.private_to is None:
                if track.status != "failed" and upload.id not in keep:
                    continue
                track = None
            if track is None:
                track = _new_track(db, user, upload, private)
                created.append(track)
                songs.add(track)
            elif (upload.id not in replace and track.status != "failed") or _is_busy(db, track):
                continue
            else:
                detach_items(db, track)
                _complete(db, track, upload)
                completed.append(track)
                if track.status == "failed":
                    _reset(track)
                    reset.append(track)
        taken.append((upload, track, status))
        db.flush()

    job = None
    if taken:
        job = ImportJob(
            user_id=user.id,
            url=UPLOAD_JOB_URL,
            type="video" if len(taken) == 1 else "playlist",
            title=_job_title([upload for upload, _, _ in taken]),
            status="queued",
            private=private,
            created_at=utcnow(),
        )
        db.add(job)
        db.flush()
        for position, (upload, track, status) in enumerate(taken):
            db.add(
                ImportJobItem(
                    job_id=job.id,
                    position=position,
                    youtube_id=upload.source_id,
                    title=upload.title,
                    track_id=track.id,
                    status=status,
                )
            )
        db.flush()
        refresh_job(job)
    gone = [*dropped, *(upload for upload, _, _ in taken)]
    for upload in gone:
        db.delete(upload)
    catalog.reindex_tracks(db, [track.id for track in [*created, *completed]])
    db.commit()
    delete_unneeded(db, settings, [upload.source_id for upload in gone])
    return UploadImport(job=job, tracks=[*created, *reset], waiting=len(uploads) - len(taken))
