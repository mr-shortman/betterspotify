"""Tests for `betterspotify.downloader` and its fake (task 008, SPEC §3.3)."""

import importlib.util
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
import yt_dlp

from betterspotify.config import Settings
from betterspotify.downloader import (
    DOWNLOAD_ERROR_CODES,
    TRANSIENT_CODES,
    Downloader,
    DownloadError,
    DownloadPacer,
    PlaylistEntry,
    PlaylistInfo,
    YtDlpDownloader,
    classify_error,
    ytdlp_version,
)
from betterspotify.media import probe_audio
from tests.fakes import FakeDownloader, fake_video
from tests.media_helpers import image_size


def _downloader(data_dir: Path) -> YtDlpDownloader:
    return YtDlpDownloader(Settings(data_dir=data_dir))


def test_download_error_codes_match_appendix_c() -> None:
    assert DOWNLOAD_ERROR_CODES == (
        "video_private",
        "age_restricted",
        "geo_blocked",
        "video_unavailable",
        "members_only",
        "live_stream",
        "bot_detected",
        "network_error",
        "processing_failed",
        "unknown_error",
    )
    assert set(TRANSIENT_CODES) == {"network_error", "unknown_error"}


def test_download_error_carries_code_and_detail() -> None:
    error = DownloadError("video_private", "Private video")
    assert error.code == "video_private"
    assert error.detail == "Private video"
    assert str(error) == "Private video"


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        (
            "ERROR: [youtube] abc: Private video. Sign in if you've been granted access to this video",
            "video_private",
        ),
        (
            "ERROR: [youtube] abc: Sign in to confirm your age. "
            "This video may be inappropriate for some users.",
            "age_restricted",
        ),
        (
            "ERROR: [youtube] abc: Sign in to confirm you\u2019re not a bot. Use --cookies-from-browser",
            "bot_detected",
        ),
        (
            "ERROR: [youtube] abc: Join this channel to get access to members-only content",
            "members_only",
        ),
        (
            "ERROR: [youtube] abc: The uploader has not made this video available in your country",
            "geo_blocked",
        ),
        ("ERROR: [youtube] abc: This live event will begin in 3 hours.", "live_stream"),
        (
            "ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader",
            "video_unavailable",
        ),
        (
            "ERROR: [youtube] abc: Unable to download webpage: "
            "<urlopen error [Errno -3] Temporary failure in name resolution>",
            "network_error",
        ),
        ("ERROR: something new", "unknown_error"),
        ("ERROR: [youtube] abc: This video is age-restricted", "age_restricted"),
        ("ERROR: [youtube] abc: This video is not available in your country", "geo_blocked"),
        ("ERROR: [youtube] abc: The video has been removed", "video_unavailable"),
        ("ERROR: [youtube] abc: This video is members only", "members_only"),
        ("ERROR: Connection reset by peer", "network_error"),
        ("SOME UPPERCASE PRIVATE VIDEO MESSAGE", "video_private"),
    ],
)
def test_classify_error(message: str, expected: str) -> None:
    assert classify_error(message) == expected


def test_classify_error_first_matching_rule_wins() -> None:
    message = "ERROR: This live event will begin in 3 hours. The video has been removed"
    assert classify_error(message) == "live_stream"
    assert classify_error("ERROR: Private video. The video has been removed") == "video_private"


def test_fake_video_defaults() -> None:
    info = fake_video("abc12345678")
    assert info.youtube_id == "abc12345678"
    assert info.title == "Fake Artist - Fake Song (Official Video)"
    assert info.channel == "FakeArtistVEVO"
    assert info.duration_s == 3
    assert info.thumbnail_url is None
    assert info.raw == {"id": "abc12345678", "title": info.title, "channel": "FakeArtistVEVO", "duration": 3}


def test_fake_video_merges_extra_raw_fields() -> None:
    info = fake_video("abc12345678", track="Fake Song", artists=["Fake Artist"], release_year=2021)
    assert info.raw["track"] == "Fake Song"
    assert info.raw["artists"] == ["Fake Artist"]
    assert info.raw["release_year"] == 2021
    assert info.raw["id"] == "abc12345678"


def test_fake_downloader_satisfies_the_downloader_protocol() -> None:
    downloader: Downloader = FakeDownloader()
    assert callable(downloader.download)


def test_fake_download_writes_aac_audio_and_thumbnail(tmp_path: Path) -> None:
    fake = FakeDownloader()
    fake.videos["abc12345678"] = fake_video("abc12345678")
    progress_values: list[float] = []
    result = fake.download("abc12345678", tmp_path, progress_values.append)
    assert result.audio_path == tmp_path / "abc12345678.m4a"
    audio = probe_audio(result.audio_path)
    assert audio.codec == "aac"
    assert audio.duration_s == 3
    thumbnail = result.thumbnail_path
    assert thumbnail is not None
    assert thumbnail == tmp_path / "abc12345678.jpg"
    assert image_size(thumbnail) == (640, 360)
    assert progress_values == [0.5, 1.0]
    assert result.info.youtube_id == "abc12345678"
    assert fake.calls == [("download", "abc12345678")]


def test_fake_download_raises_queued_errors_before_succeeding(tmp_path: Path) -> None:
    fake = FakeDownloader()
    fake.videos["abc12345678"] = fake_video("abc12345678")
    fake.download_errors["abc12345678"] = [
        DownloadError("network_error", "ERROR: timed out"),
        DownloadError("unknown_error", "ERROR: something new"),
    ]
    for expected_code in ("network_error", "unknown_error"):
        with pytest.raises(DownloadError) as exc_info:
            fake.download("abc12345678", tmp_path, lambda value: None)
        assert exc_info.value.code == expected_code
    result = fake.download("abc12345678", tmp_path, lambda value: None)
    assert result.audio_path.exists()
    assert fake.download_errors["abc12345678"] == []
    assert fake.calls == [("download", "abc12345678")] * 3


def test_fake_download_respects_codec_and_thumbnail_settings(tmp_path: Path) -> None:
    fake = FakeDownloader()
    fake.videos["abc12345678"] = fake_video("abc12345678")
    fake.audio_codec["abc12345678"] = "flac"
    fake.no_thumbnail.add("abc12345678")
    result = fake.download("abc12345678", tmp_path, lambda value: None)
    assert result.audio_path == tmp_path / "abc12345678.flac"
    assert probe_audio(result.audio_path).codec == "flac"
    assert result.thumbnail_path is None
    assert not (tmp_path / "abc12345678.jpg").exists()


def test_fake_download_unknown_video(tmp_path: Path) -> None:
    fake = FakeDownloader()
    with pytest.raises(DownloadError) as exc_info:
        fake.download("abc12345678", tmp_path, lambda value: None)
    assert exc_info.value.code == "video_unavailable"
    assert fake.calls == [("download", "abc12345678")]


def test_fake_video_info_and_playlist_info() -> None:
    fake = FakeDownloader()
    video = fake_video("abc12345678")
    fake.videos["abc12345678"] = video
    fake.playlists["PLfake12345"] = PlaylistInfo(
        playlist_id="PLfake12345",
        title="Fake Playlist",
        channel="FakeArtistVEVO",
        entries=[
            PlaylistEntry(
                "abc12345678",
                "Fake Artist - Fake Song (Official Video)",
                3,
                True,
                {"id": "abc12345678"},
            ),
            PlaylistEntry("def12345678", "[Private video]", None, False, {"id": "def12345678"}),
        ],
    )
    assert fake.video_info("abc12345678") == video
    playlist = fake.playlist_info("PLfake12345")
    assert playlist.playlist_id == "PLfake12345"
    assert [entry.available for entry in playlist.entries] == [True, False]
    assert fake.calls == [("video_info", "abc12345678"), ("playlist_info", "PLfake12345")]


def test_fake_unknown_ids_and_queued_errors() -> None:
    fake = FakeDownloader()
    fake.videos["abc12345678"] = DownloadError("age_restricted", "Sign in to confirm your age")
    fake.playlists["PLfake12345"] = DownloadError("video_private", "Private playlist")
    with pytest.raises(DownloadError) as exc_info:
        fake.video_info("abc12345678")
    assert exc_info.value.code == "age_restricted"
    with pytest.raises(DownloadError) as exc_info:
        fake.playlist_info("PLfake12345")
    assert exc_info.value.code == "video_private"
    with pytest.raises(DownloadError) as exc_info:
        fake.video_info("unknown")
    assert exc_info.value.code == "video_unavailable"
    with pytest.raises(DownloadError) as exc_info:
        fake.playlist_info("unknown")
    assert exc_info.value.code == "video_unavailable"


def test_fake_download_tracks_max_concurrent(tmp_path: Path) -> None:
    fake = FakeDownloader(delay_s=0.2)
    video_ids = [f"abc1234567{index}" for index in range(3)]
    for video_id in video_ids:
        fake.videos[video_id] = fake_video(video_id)
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [
            pool.submit(fake.download, video_id, tmp_path, lambda value: None) for video_id in video_ids
        ]
        for future in futures:
            future.result()
    assert fake.max_concurrent == 3
    assert len(fake.calls) == 3


def test_build_options_base_and_without_cookies(tmp_path: Path) -> None:
    options = _downloader(tmp_path / "data").build_options()
    assert options["quiet"] is True
    assert options["no_warnings"] is True
    assert options["noplaylist"] is True
    assert "cookiefile" not in options
    assert "outtmpl" not in options
    assert "format" not in options


def test_build_options_with_cookiefile(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True)
    cookies = data_dir / "cookies.txt"
    cookies.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    options = _downloader(data_dir).build_options()
    assert options["cookiefile"] == str(cookies)


def test_build_options_playlist_limit() -> None:
    options = _downloader(Path("data")).build_options(flat_playlist_limit=500)
    assert options["extract_flat"] == "in_playlist"
    assert options["playlistend"] == 500
    assert "noplaylist" not in options


def test_build_options_search() -> None:
    options = _downloader(Path("data")).build_options(search=True)
    assert options["extract_flat"] == "in_playlist"
    assert "playlistend" not in options
    assert "format" not in options
    assert "noplaylist" not in options


def test_build_options_download(tmp_path: Path) -> None:
    work_dir = tmp_path / "work"
    options = _downloader(tmp_path / "data").build_options(work_dir=work_dir, progress=lambda value: None)
    assert options["format"] == "bestaudio[ext=m4a]/bestaudio/best"
    assert Path(str(options["outtmpl"])).parent == work_dir
    assert str(options["outtmpl"]).endswith("%(id)s.%(ext)s")
    assert options["writethumbnail"] is True
    assert len(options["progress_hooks"]) == 1


def test_ytdlp_warnings_and_errors_are_logged(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger="betterspotify.downloader")
    with yt_dlp.YoutubeDL(_downloader(tmp_path / "data").build_options()) as ydl:
        ydl.report_warning("challenge solving failed")
        with pytest.raises(yt_dlp.utils.DownloadError):
            ydl.report_error("no formats")
    logged = [(record.levelno, record.getMessage()) for record in caplog.records]
    assert (logging.WARNING, "challenge solving failed") in logged
    assert any(level == logging.ERROR and "no formats" in message for level, message in logged)


def test_challenge_solver_scripts_are_installed() -> None:
    assert importlib.util.find_spec("yt_dlp_ejs") is not None


def test_search_builds_ytsearch_url_and_options(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    class FakeYoutubeDL:
        def __init__(self, options: dict[str, object]) -> None:
            captured["options"] = options

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict[str, object]:
            captured["url"] = url
            captured["download"] = download
            return {"entries": []}

    monkeypatch.setattr(yt_dlp, "YoutubeDL", FakeYoutubeDL)
    results = _downloader(tmp_path / "data").search("Duran Duran - Hungry Like the Wolf", 8)
    assert results == []
    assert captured["url"] == "ytsearch8:Duran Duran - Hungry Like the Wolf"
    assert captured["download"] is False
    options = captured["options"]
    assert isinstance(options, dict)
    assert options["extract_flat"] == "in_playlist"
    assert "format" not in options


def test_search_filters_entries_and_maps_fields(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    entries = [
        {
            "id": "oJL-lCzEXgI",
            "title": "Duran Duran - Hungry like the Wolf",
            "channel": "Duran Duran",
            "duration": 223,
            "live_status": None,
            "thumbnails": [
                {"url": "https://i.ytimg.com/a.jpg"},
                {"url": "https://i.ytimg.com/b.jpg"},
                {"height": 1},
            ],
        },
        "not a dict",
        {"id": "live1234567", "title": "Live", "channel": "C", "live_status": "is_live"},
        {"id": "upcoming123", "title": "Upcoming", "channel": "C", "live_status": "is_upcoming"},
        {"id": "UC3Pb3fztIUVLCisYZgygcjg", "title": "Channel", "channel": "C"},
        {"title": "No id", "channel": "C"},
        {"id": "bad id", "title": "Bad id", "channel": "C"},
    ]

    class FakeYoutubeDL:
        def __init__(self, options: dict[str, object]) -> None:
            pass

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict[str, object]:
            return {"entries": entries}

    monkeypatch.setattr(yt_dlp, "YoutubeDL", FakeYoutubeDL)
    results = _downloader(tmp_path / "data").search("Duran Duran - Hungry Like the Wolf", 8)
    assert len(results) == 1
    result = results[0]
    assert result.youtube_id == "oJL-lCzEXgI"
    assert result.title == "Duran Duran - Hungry like the Wolf"
    assert result.channel == "Duran Duran"
    assert result.duration_s == 223
    assert result.thumbnail_url == "https://i.ytimg.com/b.jpg"
    assert result.raw == entries[0]


def test_search_uses_uploader_when_channel_missing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeYoutubeDL:
        def __init__(self, options: dict[str, object]) -> None:
            pass

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict[str, object]:
            return {"entries": [{"id": "oJL-lCzEXgI", "title": "Song", "uploader": "Uploader Name"}]}

    monkeypatch.setattr(yt_dlp, "YoutubeDL", FakeYoutubeDL)
    results = _downloader(tmp_path / "data").search("Song")
    assert len(results) == 1
    assert results[0].channel == "Uploader Name"
    assert results[0].thumbnail_url is None
    assert results[0].duration_s is None


def test_search_bot_detected_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeYoutubeDL:
        def __init__(self, options: dict[str, object]) -> None:
            pass

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict[str, object]:
            raise yt_dlp.utils.DownloadError("ERROR: Sign in to confirm you\u2019re not a bot")

    monkeypatch.setattr(yt_dlp, "YoutubeDL", FakeYoutubeDL)
    with pytest.raises(DownloadError) as exc_info:
        _downloader(tmp_path / "data").search("Song")
    assert exc_info.value.code == "bot_detected"


def test_search_uses_the_search_pacer(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    downloader = YtDlpDownloader(Settings(data_dir=tmp_path / "data", search_pause_s=5))
    sleeps: list[float] = []
    downloader._search_pacer._clock = lambda: 100.0
    downloader._search_pacer._sleep = sleeps.append
    assert downloader._search_pacer is not downloader._pacer
    monkeypatch.setattr(downloader, "_extract", lambda url, options, *, download=False: {"entries": []})
    downloader.search("first")
    assert sleeps == []
    downloader.search("second")
    assert len(sleeps) == 1
    assert 5 <= sleeps[0] <= 7.5


def test_fake_downloader_search() -> None:
    fake = FakeDownloader()
    videos = [fake_video("abc12345678"), fake_video("def12345678"), fake_video("ghi12345678")]
    fake.searches["query"] = videos
    assert fake.search("query", limit=2) == videos[:2]
    assert fake.search("unknown") == []
    fake.searches["failing"] = DownloadError("network_error", "ERROR: timed out")
    with pytest.raises(DownloadError) as exc_info:
        fake.search("failing")
    assert exc_info.value.code == "network_error"
    assert fake.calls == [("search", "query"), ("search", "unknown"), ("search", "failing")]


def test_pacer_spaces_out_starts() -> None:
    now = 100.0
    sleeps: list[float] = []
    pacer = DownloadPacer(10, clock=lambda: now, sleep=sleeps.append)
    pacer.wait()
    assert sleeps == []
    pacer.wait()
    pacer.wait()
    assert len(sleeps) == 2
    assert 10 <= sleeps[0] <= 15
    assert 10 <= sleeps[1] - sleeps[0] <= 15
    now = 200.0
    pacer.wait()
    assert len(sleeps) == 2


def test_pacer_without_pause_never_sleeps() -> None:
    sleeps: list[float] = []
    pacer = DownloadPacer(0, clock=lambda: 100.0, sleep=sleeps.append)
    pacer.wait()
    pacer.wait()
    assert sleeps == []


def test_download_waits_for_the_pacer_before_calling_ytdlp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []
    downloader = _downloader(tmp_path / "data")

    def fake_extract(url: str, options: object, *, download: bool = False) -> dict[str, object]:
        calls.append("extract")
        (tmp_path / "abc12345678.m4a").touch()
        return {"id": "abc12345678", "title": "Fake Song"}

    monkeypatch.setattr(downloader._pacer, "wait", lambda: calls.append("wait"))
    monkeypatch.setattr(downloader, "_extract", fake_extract)
    downloader.download("abc12345678", tmp_path, lambda value: None)
    assert calls == ["wait", "extract"]


def test_ytdlp_version() -> None:
    assert ytdlp_version() == yt_dlp.version.__version__
    assert ytdlp_version()


@pytest.mark.network
def test_network_video_info(tmp_path: Path) -> None:
    info = _downloader(tmp_path / "data").video_info("jNQXAC9IVRw")
    assert info.youtube_id == "jNQXAC9IVRw"
    assert info.title
    assert info.duration_s is not None
    assert info.raw
