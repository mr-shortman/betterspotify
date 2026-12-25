"""ORM models for the full schema. Tables are created only by Alembic migrations."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship


def utcnow() -> datetime:
    """Current time as naive UTC; the API serializes it with a trailing Z (schemas.UtcDateTime)."""
    return datetime.now(UTC).replace(tzinfo=None)


ROLES = ("admin", "user")
THEMES = ("dark", "light")
BRIGHTNESSES = ("system", "dark", "light")
COLORS = ("cover", "ocean", "honey", "coral", "fir", "lilac", "graphite")
LOCALES = ("en", "de")
TRACK_STATUSES = ("pending", "downloading", "processing", "ready", "failed")
VISIBILITIES = ("private", "shared", "collaborative")
JOB_TYPES = ("video", "playlist")
JOB_STATUSES = ("queued", "running", "done", "failed")
ITEM_STATUSES = ("queued", "downloading", "processing", "done", "reused", "failed", "skipped")
SPOTIFY_SOURCES = ("link", "csv")
SPOTIFY_IMPORT_STATUSES = ("searching", "review", "imported")
SEARCH_STATUSES = ("pending", "done", "failed")
RADIO_RESULTS = ("heard", "skipped", "kept")
OUTPUT_KINDS = ("local", "cast", "sonos", "dlna", "snapcast")


def _in_check(column: str, values: tuple[str, ...], name: str) -> CheckConstraint:
    allowed = ", ".join(f"'{value}'" for value in values)
    return CheckConstraint(f"{column} IN ({allowed})", name=name)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        _in_check("role", ROLES, "ck_users_role"),
        _in_check("locale", LOCALES, "ck_users_locale"),
        _in_check("theme", THEMES, "ck_users_theme"),
        _in_check("brightness", BRIGHTNESSES, "ck_users_brightness"),
        _in_check("color", COLORS, "ck_users_color"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(32, collation="NOCASE"), unique=True)
    password_hash: Mapped[str] = mapped_column(String)
    role: Mapped[str] = mapped_column(String)
    locale: Mapped[str | None] = mapped_column(String)
    # Unused since migration 0011, which explains why the column is still there.
    theme: Mapped[str] = mapped_column(String, default="dark", server_default=text("'dark'"))
    brightness: Mapped[str] = mapped_column(String, default="system", server_default=text("'system'"))
    color: Mapped[str] = mapped_column(String, default="cover", server_default=text("'cover'"))
    normalize_volume: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    crossfade_s: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    # What imports do when nobody says whether they are private.
    import_private: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    # The radios of the user stand among the playlists.
    show_radios: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    # The smart shuffle adds one song after this many of the list.
    smart_shuffle_every: Mapped[int] = mapped_column(default=3, server_default=text("3"))
    # Whether analyzers of others get the private songs as well (sound.py).
    analyze_private: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Invite(Base):
    __tablename__ = "invites"

    token: Mapped[str] = mapped_column(String, primary_key=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    used_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    used_at: Mapped[datetime | None] = mapped_column(DateTime)


class UserSession(Base):
    __tablename__ = "sessions"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    user_agent: Mapped[str | None] = mapped_column(String(300))


class ApiToken(Base):
    __tablename__ = "api_tokens"
    __table_args__ = (Index("ix_api_tokens_user_id", "user_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(50))
    token_hash: Mapped[str] = mapped_column(String, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime)


class Device(Base):
    """A browser or app the user has used as a playback device."""

    __tablename__ = "devices"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    device_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    type: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime)


class Artist(Base):
    __tablename__ = "artists"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String)
    name_normalized: Mapped[str] = mapped_column(String, unique=True)


class DistinctArtists(Base):
    """Two artists with similar names that somebody called different (`artist_duplicates.py`)."""

    __tablename__ = "distinct_artists"

    # The smaller id comes first.
    first_id: Mapped[int] = mapped_column(ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True)
    second_id: Mapped[int] = mapped_column(ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True)


class Album(Base):
    __tablename__ = "albums"
    __table_args__ = (UniqueConstraint("artist_id", "title_normalized", name="uq_albums_artist_title"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String)
    title_normalized: Mapped[str] = mapped_column(String)
    artist_id: Mapped[int] = mapped_column(ForeignKey("artists.id", ondelete="CASCADE"))
    year: Mapped[int | None] = mapped_column(Integer)

    artist: Mapped[Artist] = relationship()


class Track(Base):
    __tablename__ = "tracks"
    __table_args__ = (
        Index("ix_tracks_added_at", "added_at"),
        Index("ix_tracks_artist_id", "artist_id"),
        Index("ix_tracks_album_id", "album_id"),
        Index("ix_tracks_soundcloud_url", "soundcloud_url"),
        Index("ix_tracks_source_id", "source_id"),
        Index("ix_tracks_recording_id", "recording_id"),
        Index("ix_tracks_cover_id", "cover_id"),
        Index("ix_tracks_temporary_until", "temporary_until"),
        # Once in the shared library and once per user: nobody notices what others have in private.
        Index("uq_tracks_shared_source", "youtube_id", unique=True, sqlite_where=text("private_to IS NULL")),
        Index("uq_tracks_private_source", "youtube_id", "private_to", unique=True),
        _in_check("status", TRACK_STATUSES, "ck_tracks_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    youtube_id: Mapped[str] = mapped_column(String)
    soundcloud_url: Mapped[str | None] = mapped_column(String)
    # Only for cut tracks (`cuts.py`): the id of the whole audio and the part of it that is played.
    source_id: Mapped[str | None] = mapped_column(String)
    cut_start_ms: Mapped[int | None] = mapped_column(Integer)
    cut_end_ms: Mapped[int | None] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String)
    artist_id: Mapped[int] = mapped_column(ForeignKey("artists.id"))
    album_id: Mapped[int | None] = mapped_column(ForeignKey("albums.id", ondelete="SET NULL"))
    track_number: Mapped[int | None] = mapped_column(Integer)
    year: Mapped[int | None] = mapped_column(Integer)
    duration_s: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String)
    error_code: Mapped[str | None] = mapped_column(String)
    error: Mapped[str | None] = mapped_column(String)
    file_path: Mapped[str | None] = mapped_column(String)
    file_size: Mapped[int | None] = mapped_column(Integer)
    source_audio: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    recording_id: Mapped[str | None] = mapped_column(String)
    isrc: Mapped[str | None] = mapped_column(String)
    codec: Mapped[str | None] = mapped_column(String)
    bitrate: Mapped[int | None] = mapped_column(Integer)
    loudness_lufs: Mapped[float | None] = mapped_column(Float)
    gain_db: Mapped[float | None] = mapped_column(Float)
    # The picture it shows (`track_covers.py`), null = none. Normally the one of its audio: `youtube_id`.
    cover_id: Mapped[str | None] = mapped_column(String)
    cover_hue: Mapped[int | None] = mapped_column(Integer)
    cover_saturation: Mapped[float | None] = mapped_column(Float)
    needs_metadata: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    # Made from a file of a user; `youtube_id` is then the id of the file.
    uploaded: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    source_title: Mapped[str] = mapped_column(String)
    source_channel: Mapped[str] = mapped_column(String)
    added_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    added_at: Mapped[datetime] = mapped_column(DateTime)
    # The only user who sees the track (visibility.py); null = everybody.
    private_to: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # Loaded by the radio of `private_to` and not part of the library: deleted some time after this, unless
    # the user keeps it (`temporary.py`).
    temporary_until: Mapped[datetime | None] = mapped_column(DateTime)

    artist: Mapped[Artist] = relationship()
    album: Mapped[Album | None] = relationship()
    added_by_user: Mapped[User | None] = relationship(foreign_keys=added_by)

    @property
    def lacks_original(self) -> bool:
        """An uncut upload from before originals were kept."""
        return self.uploaded and self.file_path is not None and self.source_audio is None


class Playlist(Base):
    __tablename__ = "playlists"
    __table_args__ = (_in_check("visibility", VISIBILITIES, "ck_playlists_visibility"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str] = mapped_column(String(1000), default="", server_default=text("''"))
    visibility: Mapped[str] = mapped_column(String, default="private", server_default=text("'private'"))
    cover_path: Mapped[str | None] = mapped_column(String)
    source_youtube_playlist_id: Mapped[str | None] = mapped_column(String)
    source_spotify_playlist_id: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime)

    owner: Mapped[User] = relationship()


class PlaylistTrack(Base):
    __tablename__ = "playlist_tracks"
    __table_args__ = (Index("ix_playlist_tracks_playlist_position", "playlist_id", "position"),)

    playlist_id: Mapped[int] = mapped_column(ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True)
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer)
    added_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    added_at: Mapped[datetime] = mapped_column(DateTime)

    track: Mapped[Track] = relationship()
    added_by_user: Mapped[User | None] = relationship()


class PlaylistFollow(Base):
    __tablename__ = "playlist_follows"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    playlist_id: Mapped[int] = mapped_column(ForeignKey("playlists.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Like(Base):
    __tablename__ = "likes"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class AlbumFavorite(Base):
    __tablename__ = "album_favorites"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    album_id: Mapped[int] = mapped_column(ForeignKey("albums.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class PlayHistory(Base):
    __tablename__ = "play_history"
    __table_args__ = (Index("ix_play_history_user_played_at", "user_id", "played_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"))
    played_at: Mapped[datetime] = mapped_column(DateTime)
    played_ms: Mapped[int] = mapped_column(Integer)
    # Where it came from, like the context of the player session (without a foreign key: the playlist may be
    # deleted). Empty for what the user queued, for parties and for plays from before 2026-12-25.
    context_type: Mapped[str | None] = mapped_column(String)
    context_id: Mapped[int | None] = mapped_column(Integer)


class PlayerState(Base):
    __tablename__ = "player_state"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    revision: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Party(Base):
    """Copy of a running party (`party.py` holds the real one), so that it survives a restart."""

    __tablename__ = "parties"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Radio(Base):
    """Copy of a radio of a user (`radio.py` holds the real one), so that it survives a restart."""

    __tablename__ = "radios"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    # Not a foreign key: a radio that plays goes on when its first song is deleted.
    seed_track_id: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    state: Mapped[dict[str, Any]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class RadioFeedback(Base):
    """What a user did with a song of the radio, only for this user. It names the video and not the track,
    because most of these tracks are deleted soon."""

    __tablename__ = "radio_feedback"
    __table_args__ = (_in_check("result", RADIO_RESULTS, "ck_radio_feedback_result"),)

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    youtube_id: Mapped[str] = mapped_column(String, primary_key=True)
    # The video the radio began with.
    seed_id: Mapped[str | None] = mapped_column(String)
    result: Mapped[str] = mapped_column(String)
    played_ms: Mapped[int] = mapped_column(Integer)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Bridge(Base):
    __tablename__ = "bridges"
    __table_args__ = (Index("ix_bridges_owner_id", "owner_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(50))
    token_hash: Mapped[str] = mapped_column(String, unique=True)
    shared: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("1"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime)


class Output(Base):
    __tablename__ = "outputs"
    __table_args__ = (
        UniqueConstraint("bridge_id", "external_id", name="uq_outputs_bridge_external"),
        _in_check("kind", OUTPUT_KINDS, "ck_outputs_kind"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    bridge_id: Mapped[int] = mapped_column(ForeignKey("bridges.id", ondelete="CASCADE"))
    external_id: Mapped[str] = mapped_column(String)
    kind: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    model: Mapped[str | None] = mapped_column(String)
    is_group: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    last_seen_at: Mapped[datetime] = mapped_column(DateTime)

    bridge: Mapped[Bridge] = relationship()


class UserOutput(Base):
    __tablename__ = "user_outputs"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    output_id: Mapped[int] = mapped_column(ForeignKey("outputs.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Analyzer(Base):
    """A program on a stronger computer that computes fingerprints of songs (sound.py)."""

    __tablename__ = "analyzers"

    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(50))
    token_hash: Mapped[str] = mapped_column(String, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime)


class Fingerprint(Base):
    """What a model says about some audio. It belongs to the audio (`Track.youtube_id`) and not to a track: a
    new source or a cut gives the track another id, so it is analyzed again."""

    __tablename__ = "fingerprints"

    audio_id: Mapped[str] = mapped_column(String, primary_key=True)
    model: Mapped[str] = mapped_column(String, primary_key=True)
    # float32, little endian, of length 1.
    vector: Mapped[bytes] = mapped_column(LargeBinary)
    # Only from models that write one. It takes hours to make, so it is kept for other text models.
    description: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class TrackDescription(Base):
    """What a user wrote about the sound of a track, instead of the description of a fingerprint
    (descriptions.py)."""

    __tablename__ = "track_descriptions"

    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True)
    text: Mapped[str] = mapped_column(String)
    # The text as a vector like the one of a fingerprint, and the model it is for; empty until it is computed.
    model: Mapped[str | None] = mapped_column(String)
    vector: Mapped[bytes | None] = mapped_column(LargeBinary)


class FingerprintFailure(Base):
    __tablename__ = "fingerprint_failures"

    audio_id: Mapped[str] = mapped_column(String, primary_key=True)
    model: Mapped[str] = mapped_column(String, primary_key=True)
    count: Mapped[int] = mapped_column(Integer)


class ScanEntry(Base):
    """Last version accepted from a local path or CD slot. Deleting a song does not re-import it."""

    __tablename__ = "scan_entries"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    key: Mapped[str] = mapped_column(String, primary_key=True)
    signature: Mapped[str] = mapped_column(String)


class Upload(Base):
    """An own music file that waits for its import."""

    __tablename__ = "uploads"
    __table_args__ = (UniqueConstraint("user_id", "source_id", name="uq_uploads_user_source"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source_id: Mapped[str] = mapped_column(String)
    source_audio: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True))
    recording_id: Mapped[str | None] = mapped_column(String)
    isrc: Mapped[str | None] = mapped_column(String)
    # None for uploads from a client. A private automatic import may never change shared audio.
    auto_private: Mapped[bool | None] = mapped_column(Boolean)
    file_name: Mapped[str] = mapped_column(String)
    file_size: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String)
    artist: Mapped[str] = mapped_column(String)
    album: Mapped[str | None] = mapped_column(String)
    album_artist: Mapped[str | None] = mapped_column(String)
    track_number: Mapped[int | None] = mapped_column(Integer)
    year: Mapped[int | None] = mapped_column(Integer)
    duration_s: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime)


# `error_code` of job items that the user cancelled; their status is `skipped`.
CANCELLED = "cancelled"
# `url` of the jobs that load songs for a radio. No list of imports shows them.
RADIO_JOB_URL = "radio:"
# How the links of imports begin that keep a whole radio. The player waits for these songs, so they come
# before those of other lists.
KEPT_RADIO_URL = "https://music.youtube.com/watch?list=RDAMVM"


class ImportJob(Base):
    __tablename__ = "import_jobs"
    __table_args__ = (
        _in_check("type", JOB_TYPES, "ck_import_jobs_type"),
        _in_check("status", JOB_STATUSES, "ck_import_jobs_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    url: Mapped[str] = mapped_column(String)
    type: Mapped[str] = mapped_column(String)
    title: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String)
    total: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    done: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    failed: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    skipped: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    playlist_id: Mapped[int | None] = mapped_column(ForeignKey("playlists.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime)
    archived_at: Mapped[datetime | None] = mapped_column(DateTime)
    # Only for its user: not in the overview of the admins.
    private: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))

    user: Mapped[User] = relationship()
    items: Mapped[list[ImportJobItem]] = relationship(
        order_by="ImportJobItem.position", cascade="all, delete-orphan"
    )

    @property
    def cancelled(self) -> int:
        """How many of the `skipped` items the user cancelled."""
        return sum(item.error_code == CANCELLED for item in self.items) if self.skipped > 0 else 0

    @property
    def unresolved(self) -> int:
        """How many of the `failed` items still wait for the user."""
        return sum(item.unresolved for item in self.items) if self.failed > 0 else 0


class ImportJobItem(Base):
    __tablename__ = "import_job_items"
    __table_args__ = (
        Index("ix_import_job_items_status_next_attempt_at", "status", "next_attempt_at"),
        _in_check("status", ITEM_STATUSES, "ck_import_job_items_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("import_jobs.id", ondelete="CASCADE"))
    position: Mapped[int] = mapped_column(Integer)
    youtube_id: Mapped[str] = mapped_column(String)
    title: Mapped[str] = mapped_column(String)
    track_id: Mapped[int | None] = mapped_column(ForeignKey("tracks.id", ondelete="SET NULL"))
    status: Mapped[str] = mapped_column(String)
    progress: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime)
    error_code: Mapped[str | None] = mapped_column(String)
    error: Mapped[str | None] = mapped_column(String)

    track: Mapped[Track | None] = relationship()

    @property
    def unresolved(self) -> bool:
        """Failed, and trying again could still help: the track is not deleted, did not get another source and
        was not loaded by another job. An own file has another id than the track it should replace, or the
        same one when it should bring back the original."""
        if self.status != "failed" or self.track is None:
            return False
        return (
            self.track.status == "failed"
            or self.track.youtube_id != self.youtube_id
            or self.track.lacks_original
        )


class YtMusicReleaseTracks(Base):
    """The songs of a release on YouTube Music as they were read last (`ytmusic_library.py`)."""

    __tablename__ = "ytmusic_releases"

    browse_id: Mapped[str] = mapped_column(String, primary_key=True)
    # [YouTube id or null when it is not available, title, seconds or null]
    tracks: Mapped[list[Any]] = mapped_column(JSON)
    fetched_at: Mapped[datetime] = mapped_column(DateTime)


class SpotifyImport(Base):
    __tablename__ = "spotify_imports"
    __table_args__ = (
        Index("ix_spotify_imports_user_id", "user_id"),
        _in_check("source", SPOTIFY_SOURCES, "ck_spotify_imports_source"),
        _in_check("status", SPOTIFY_IMPORT_STATUSES, "ck_spotify_imports_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    source: Mapped[str] = mapped_column(String)
    url: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String(100))
    spotify_playlist_id: Mapped[str | None] = mapped_column(String)
    cover_url: Mapped[str | None] = mapped_column(String)
    status: Mapped[str] = mapped_column(String)
    total: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    searched: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    truncated: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("0"))
    job_id: Mapped[int | None] = mapped_column(ForeignKey("import_jobs.id", ondelete="SET NULL"))
    playlist_id: Mapped[int | None] = mapped_column(ForeignKey("playlists.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime)

    user: Mapped[User] = relationship()
    tracks: Mapped[list[SpotifyImportTrack]] = relationship(
        order_by="SpotifyImportTrack.position", cascade="all, delete-orphan"
    )


class SpotifyImportTrack(Base):
    __tablename__ = "spotify_import_tracks"
    __table_args__ = (
        Index("ix_spotify_import_tracks_import_position", "import_id", "position"),
        Index("ix_spotify_import_tracks_search_status", "search_status"),
        _in_check("search_status", SEARCH_STATUSES, "ck_spotify_import_tracks_search_status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    import_id: Mapped[int] = mapped_column(ForeignKey("spotify_imports.id", ondelete="CASCADE"))
    position: Mapped[int] = mapped_column(Integer)
    spotify_track_id: Mapped[str | None] = mapped_column(String)
    title: Mapped[str] = mapped_column(String)
    artists: Mapped[list[str]] = mapped_column(JSON)
    album: Mapped[str | None] = mapped_column(String)
    year: Mapped[int | None] = mapped_column(Integer)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    source_added_at: Mapped[datetime | None] = mapped_column(DateTime)
    search_status: Mapped[str] = mapped_column(String, default="pending", server_default=text("'pending'"))
    error_code: Mapped[str | None] = mapped_column(String)
    query: Mapped[str | None] = mapped_column(String)
    candidates: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list, server_default=text("'[]'"))
    selected_youtube_id: Mapped[str | None] = mapped_column(String)


class SpotifyTrackMatch(Base):
    __tablename__ = "spotify_track_matches"

    spotify_track_id: Mapped[str] = mapped_column(String, primary_key=True)
    youtube_id: Mapped[str] = mapped_column(String)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class ServerState(Base):
    __tablename__ = "server_state"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[str] = mapped_column(String)


def get_server_state(db: Session, key: str) -> str | None:
    row = db.get(ServerState, key)
    return row.value if row is not None else None


def set_server_state(db: Session, key: str, value: str) -> None:
    row = db.get(ServerState, key)
    if row is None:
        db.add(ServerState(key=key, value=value))
    else:
        row.value = value
