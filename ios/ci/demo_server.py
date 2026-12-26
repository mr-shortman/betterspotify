"""The real backend with invented music, for the tests and screenshots of the iOS app. No network: songs are
test tones, covers are gradients, YouTube is replaced by the fakes of the backend tests.

    cd backend && uv run python ../ios/ci/demo_server.py /tmp/demo-data

Then http://localhost:8000 (or `PORT`), user demo, password demodemo.
"""

import asyncio
import contextlib
import os
import shutil
import subprocess
import sys
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

import uvicorn
from fastapi import FastAPI
from sqlalchemy import select
from tests.fakes import FakeDownloader, fake_video
from tests.helpers import create_user

from homejam import catalog, media, mood, paths
from homejam.config import Settings
from homejam.cover_color import set_cover_color
from homejam.main import create_app
from homejam.models import Like, PlayHistory, Playlist, PlaylistTrack, Track, utcnow
from homejam.ratelimit import RateLimiter
from homejam.visibility import in_library
from homejam.ytmusic import (
    YtmAlbum,
    YtmArtist,
    YtmArtistRef,
    YtmRadioPage,
    YtmRadioSong,
    YtmRelease,
    YtmSearchResult,
    YtmTrack,
    YtMusicError,
)

# artist, album, year, two colors of the cover, tracks
ALBUMS = [
    (
        "Mira Falk",
        "Glass Harbor",
        2024,
        "0x0b3d91",
        "0x35c4e8",
        ["Low Tide", "Glass Harbor", "Signal Fires", "Northern Line", "Paper Boats"],
    ),
    (
        "The Lanternfish",
        "Slow Neon",
        2023,
        "0x5b1a8b",
        "0xff5fa2",
        ["Slow Neon", "Afterimage", "Violet Hour", "Parallel Streets"],
    ),
    (
        "Oskar Wren",
        "Orchard Songs",
        2021,
        "0x1d5c2e",
        "0xc9e265",
        ["Orchard", "First Frost", "Wooden Stairs", "Letters Home"],
    ),
    (
        "Halvorsen",
        "Ember",
        2025,
        "0x7a1f0a",
        "0xffb038",
        ["Ember", "Kindling", "Smoke Signals", "A Very Long Title That Has To Be Cut Off Somewhere"],
    ),
    ("Nadia Sol", "Monochrome", 2020, "0x222222", "0xbbbbbb", ["Grayscale", "Contact Sheet", "Negative"]),
]
SECONDS = 40


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-v", "error", "-y", *args], check=True)


def make_media(settings: Settings, number: int, first: str, second: str) -> None:
    youtube_id = f"demo{number:07d}"
    audio = paths.absolute(settings, paths.audio_rel_path(youtube_id))
    audio.parent.mkdir(parents=True, exist_ok=True)
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency={220 + 20 * number}:duration={SECONDS}",
        "-af",
        "volume=0.1",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
        str(audio),
    )
    source = paths.tmp_dir(settings) / f"{youtube_id}.png"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        f"gradients=s=640x640:c0={first}:c1={second}:x0=80:y0=40:x1=560:y1=600:n=2:d=1",
        "-frames:v",
        "1",
        str(source),
    )
    media.make_covers(
        source,
        paths.absolute(settings, paths.cover_rel_path(youtube_id, 600)),
        paths.absolute(settings, paths.cover_rel_path(youtube_id, 120)),
    )


def add_track(app: FastAPI, db, number: int, album: tuple, title: str, position: int, user_id: int) -> Track:
    artist_name, album_name, year, *_ = album
    youtube_id = f"demo{number:07d}"
    artist = catalog.get_or_create_artist(db, artist_name)
    track = Track(
        youtube_id=youtube_id,
        title=title,
        artist=artist,
        year=year,
        track_number=position,
        album=catalog.get_or_create_album(db, artist, album_name),
        status="ready",
        source_title=title,
        source_channel=artist_name,
        added_by=user_id,
        added_at=utcnow() - timedelta(hours=number),
        duration_s=SECONDS,
        gain_db=-3.0,
        cover_id=youtube_id,
        file_path=paths.audio_rel_path(youtube_id),
    )
    db.add(track)
    set_cover_color(app.state.settings, track)
    db.flush()
    return track


def seed(app: FastAPI) -> None:
    colors = [(album[3], album[4]) for album in ALBUMS for _ in album[5]]
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [
            pool.submit(make_media, app.state.settings, number, *pair)
            for number, pair in enumerate(colors, 1)
        ]
        for job in jobs:
            job.result()
    with app.state.sessionmaker() as db:
        user = create_user(db, "demo", "demodemo", role="admin")
        other = create_user(db, "robin", "demodemo")
        # One each for the tests of ios/Core, which run at the same time.
        for name in (
            "control",
            "offline",
            "mode",
            "likes",
            "changes",
            "tap",
            "sleep",
            "lost",
            "restart",
            "host",
            "friend",
            "swipe",
            "private",
            "radio",
            "smart",
        ):
            create_user(db, name, "demodemo")
        tracks: list[Track] = []
        for album in ALBUMS:
            for position, title in enumerate(album[5], start=1):
                tracks.append(add_track(app, db, len(tracks) + 1, album, title, position, user.id))
        now = utcnow()
        lists = [
            (user, "Morning Coffee", "Quiet songs for early hours", "private", tracks[8:13] + tracks[0:3]),
            (user, "Night Drive", "", "collaborative", tracks[5:9] + tracks[13:17]),
            (other, "Robin's Finds", "What I heard this week", "shared", tracks[::3]),
        ]
        for owner, name, description, visibility, entries in lists:
            playlist = Playlist(
                owner_id=owner.id,
                name=name,
                description=description,
                visibility=visibility,
                created_at=now - timedelta(days=30),
                updated_at=now,
            )
            db.add(playlist)
            db.flush()
            for position, track in enumerate(entries):
                db.add(
                    PlaylistTrack(
                        playlist_id=playlist.id,
                        track_id=track.id,
                        position=position,
                        added_by=owner.id,
                        added_at=now,
                    )
                )
        for age, track in enumerate([tracks[13], tracks[1], tracks[5], tracks[10]]):
            db.add(Like(user_id=user.id, track_id=track.id, created_at=now - timedelta(minutes=age)))
        # Of today, so the suggestions, which wait for the end of the day, begin with yesterday.
        plays = [
            (0, tracks[5], ("playlist", 2)),
            (1, tracks[14], ("album", tracks[14].album_id)),
            (2, tracks[2], ("liked", None)),
            (3, tracks[9], ("playlist", 1)),
            (4, tracks[18], ("search", None)),
            (28, tracks[0], ("playlist", 3)),
            (29, tracks[5], ("album", tracks[5].album_id)),
            (30, tracks[10], ("tracks", None)),
        ]
        for hours, track, (context_type, context_id) in plays:
            db.add(
                PlayHistory(
                    user_id=user.id,
                    track_id=track.id,
                    played_at=now - timedelta(hours=hours),
                    played_ms=30000,
                    context_type=context_type,
                    context_id=context_id,
                )
            )
        catalog.reindex_tracks(db, [track.id for track in tracks])
        db.commit()


def demo_release(number: int, title: str, kind: str, year: int, songs: list[str]) -> YtmAlbum:
    release = YtmRelease(
        browse_id=f"MPREb_demo{number}",
        title=title,
        artists=("Mira Falk",),
        kind=kind,
        year=year,
        thumbnail_url=None,
        playlist_id=f"demo{number}",
    )
    tracks = tuple(
        YtmTrack(
            youtube_id=f"song{number}{position:06d}",
            title=song,
            artists=("Mira Falk",),
            album=title,
            duration_s=200 + 10 * number + position,
            thumbnail_url=None,
        )
        for position, song in enumerate(songs)
    )
    return YtmAlbum(release=release, tracks=tracks)


class DemoMusic:
    """Answers every search of YouTube Music with the same invented artist."""

    albums = (
        demo_release(0, "Tidewater", "album", 2026, ["Tidewater", "Salt", "Moorings"]),
        demo_release(1, "Undertow", "ep", 2025, ["Undertow", "Driftwood"]),
        demo_release(2, "Lighthouse", "single", 2024, ["Lighthouse"]),
    )
    songs = albums[0].tracks
    channel_id = "UCdemo000000000000000000"

    # What a radio finds, whatever it begins with.
    fitting = tuple(
        YtmTrack(
            youtube_id=f"radio{number:06d}",
            title=title,
            artists=(artist,),
            album=None,
            duration_s=180 + number,
            thumbnail_url=None,
        )
        for number, (artist, title) in enumerate(
            [
                ("Juno Marsh", "Lighthouse"),
                ("Paper Atlas", "Meridian"),
                ("Velvet Comet", "Long Exposure"),
                ("Ines Varga", "Salt Flats"),
                ("Juno Marsh", "Undertow"),
                ("North Arcade", "Afterglow"),
                ("Paper Atlas", "Cartography"),
                ("Ines Varga", "Dust and Honey"),
                ("Velvet Comet", "Perihelion"),
                ("North Arcade", "Quarter Past Two"),
            ]
        )
    )

    # For whoever wants more of it.
    more = tuple(
        YtmTrack(
            youtube_id=f"radio{number:06d}",
            title=f"{('Night', 'Morning', 'Harbor', 'Winter')[number % 4]} signal {number}",
            artists=(f"Station {number}",),
            album=None,
            duration_s=150 + number,
            thumbnail_url=None,
        )
        for number in range(100, 160)
    )

    def radio(self, video_id: str) -> YtmRadioPage:
        return self._page(self.fitting, 0)

    def radio_page(self, position: tuple[str, str | None]) -> YtmRadioPage:
        start = int(position[0])
        return self._page(self.more[start : start + 20], start + 20)

    def _page(self, songs: tuple[YtmTrack, ...], following: int) -> YtmRadioPage:
        more = (str(following), None) if following < len(self.more) else None
        return YtmRadioPage(tuple(YtmRadioSong(song, is_video=False) for song in songs), next=more)

    def search(self, query: str) -> YtmSearchResult:
        artist = YtmArtistRef(channel_id=self.channel_id, name="Mira Falk", thumbnail_url=None)
        return YtmSearchResult(songs=self.songs, albums=(self.albums[0].release,), artists=(artist,))

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]:
        return self.songs

    def album(self, browse_id: str) -> YtmAlbum:
        for album in self.albums:
            if album.release.browse_id == browse_id:
                return album
        raise YtMusicError("ytmusic_not_found", "No such release")

    def release_tracks(self, release: YtmRelease) -> tuple[YtmTrack, ...]:
        return self.album(release.browse_id).tracks

    def artist(self, channel_id: str) -> YtmArtist:
        releases = tuple(album.release for album in self.albums)
        return YtmArtist(channel_id=channel_id, name="Mira Falk", releases=releases, truncated=False)


def similar(db, user_id: int, track: Track, limit: int) -> list[int]:
    """In place of the fingerprints: every other song."""
    others = select(Track.id).where(Track.id != track.id, Track.id % 2 == track.id % 2, in_library(user_id))
    return list(db.scalars(others.order_by(Track.id).limit(limit)))


def fitting(sound, db, user_id: int, tracks: list[Track], most: int) -> list[int]:
    """In place of the fingerprints: the whole library goes with every list."""
    return list(db.scalars(select(Track.id).where(in_library(user_id)).order_by(Track.id)))


class FailsOnce:
    """Refuses the first request for the playlists of others from every client: the app has to try again."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app
        self.seen: set[bytes] = set()

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http" and b"scope=discover" in scope["query_string"]:
            client = dict(scope["headers"]).get(b"x-client-id", b"")
            if client not in self.seen:
                self.seen.add(client)
                await send({"type": "http.response.start", "status": 503, "headers": []})
                await send({"type": "http.response.body", "body": b""})
                return
        await self.app(scope, receive, send)


def main() -> None:
    data = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/homejam-demo")
    if data.exists() and any(data.iterdir()) and not (data / "homejam.db").exists():
        sys.exit(f"{data} is not the folder of an earlier demo, so it is not replaced")
    shutil.rmtree(data, ignore_errors=True)
    port = int(os.environ.get("PORT", "8000"))
    app = create_app(
        Settings(
            data_dir=data,
            public_url=f"http://localhost:{port}",
            session_secret="demo",
            run_background_tasks=False,
            download_pause_s=0,
            _env_file=None,
        )
    )
    app.state.login_limiter = RateLimiter(limit=10_000)
    app.state.ytmusic = DemoMusic()
    app.state.sound.similar = similar
    mood.fitting = fitting
    app.state.downloader = FakeDownloader(delay_s=1)
    albums = (track for album in DemoMusic.albums for track in album.tracks)
    for song in (*albums, *DemoMusic.fitting, *DemoMusic.more):
        app.state.downloader.videos[song.youtube_id] = fake_video(
            song.youtube_id, f"{song.artists[0]} - {song.title}", song.artists[0]
        )
    original = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(target: FastAPI) -> AsyncIterator[None]:
        async with original(target):
            await asyncio.to_thread(seed, target)
            runs = (app.state.worker.run(), app.state.player.run(), app.state.radio.run())
            tasks = [asyncio.create_task(run) for run in runs]
            print("ready", flush=True)
            yield
            for task in tasks:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    app.router.lifespan_context = lifespan
    uvicorn.run(FailsOnce(app), host="0.0.0.0", port=port, log_config=None, timeout_graceful_shutdown=2)


if __name__ == "__main__":
    main()
