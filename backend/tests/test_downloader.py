"""Tests for `homejam.downloader` and its fake."""

import importlib
import importlib.util
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, cast

import pytest
import yt_dlp

from homejam.config import Settings
from homejam.downloader import (
    DOWNLOAD_ERROR_CODES,
    FAST_CLIENT_FAILURES,
    FAST_CLIENT_REST_S,
    MAX_DOWNLOAD_BYTES,
    TRANSIENT_CODES,
    Downloader,
    DownloadError,
    DownloadPacer,
    FastClientHealth,
    PlaylistEntry,
    PlaylistInfo,
    YtDlpDownloader,
    classify_error,
    ytdlp_version,
)
from homejam.media import probe_audio
from homejam.metadata import extract_metadata
from homejam.ytmusic import YtmTrack, YtMusicClient, YtMusicError
from tests.fakes import FakeDownloader, fake_video
from tests.media_helpers import image_size


def _downloader(data_dir: Path) -> YtDlpDownloader:
    return YtDlpDownloader(Settings(data_dir=data_dir))


def test_download_error_codes() -> None:
    assert DOWNLOAD_ERROR_CODES == (
        "video_private",
        "age_restricted",
        "geo_blocked",
        "video_unavailable",
        "members_only",
        "drm_protected",
        "live_stream",
        "bot_detected",
        "youtube_rate_limited",
        "network_error",
        "processing_failed",
        "too_large",
        "storage_full",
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
            "ERROR: [youtube] abc: Video unavailable. This content isn't available, try again later. "
            "The current session has been rate-limited by YouTube for up to an hour.",
            "youtube_rate_limited",
        ),
        (
            "ERROR: [youtube] abc: Unable to download webpage: HTTP Error 429: Too Many Requests",
            "youtube_rate_limited",
        ),
        (
            "ERROR: [youtube] abc: Join this channel to get access to members-only content",
            "members_only",
        ),
        (
            "ERROR: [youtube] abc: The uploader has not made this video available in your country",
            "geo_blocked",
        ),
        ("ERROR: [soundcloud] 718846078: This video is DRM protected", "drm_protected"),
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
    assert options["enable_file_urls"] is False
    assert options["remote_components"] == []
    assert set(options["allowed_extractors"]) == {
        "youtube",
        "youtube:tab",
        "youtube:playlist",
        "youtube:search",
        "soundcloud",
    }
    assert options["socket_timeout"] == 30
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


def test_build_options_download(tmp_path: Path) -> None:
    work_dir = tmp_path / "work"
    options = _downloader(tmp_path / "data").build_options(work_dir=work_dir, progress=lambda value: None)
    assert options["format"] == "bestaudio[ext=m4a]/bestaudio/best"
    assert Path(str(options["outtmpl"])).parent == work_dir
    assert str(options["outtmpl"]).endswith("%(id)s.%(ext)s")
    assert options["writethumbnail"] is True
    assert len(options["progress_hooks"]) == 1
    assert options["max_filesize"] == MAX_DOWNLOAD_BYTES
    with pytest.raises(DownloadError) as error:
        options["progress_hooks"][0]({"status": "downloading", "downloaded_bytes": MAX_DOWNLOAD_BYTES + 1})
    assert error.value.code == "too_large"


def test_download_result_stays_in_its_directory(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    downloader = _downloader(tmp_path)
    outside = tmp_path / "outside.m4a"
    outside.touch()
    work = tmp_path / "work"
    work.mkdir()
    (work / "abc12345678.m4a").symlink_to(outside)
    info = {"id": "abc12345678", "requested_downloads": [{"filepath": str(outside)}]}
    monkeypatch.setattr(downloader, "_extract", lambda *args, **kwargs: info)
    with pytest.raises(DownloadError, match="No audio file"):
        downloader.download("abc12345678", work, lambda progress: None)


def test_ytdlp_warnings_and_errors_are_logged(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger="homejam.downloader")
    with yt_dlp.YoutubeDL(_downloader(tmp_path / "data").build_options()) as ydl:
        ydl.report_warning("challenge solving failed")
        with pytest.raises(yt_dlp.utils.DownloadError):
            ydl.report_error("no formats")
    logged = [(record.levelno, record.getMessage()) for record in caplog.records]
    assert (logging.WARNING, "challenge solving failed") in logged
    assert any(level == logging.ERROR and "no formats" in message for level, message in logged)


def test_challenge_solver_scripts_are_installed() -> None:
    assert importlib.util.find_spec("yt_dlp_ejs") is not None


class FakeMusic:
    """The part of `YtMusicClient` that the downloader uses."""

    def __init__(self, songs: tuple[YtmTrack, ...] = (), error: YtMusicError | None = None) -> None:
        self.songs = songs
        self.error = error
        self.queries: list[str] = []

    def search_songs(self, query: str) -> tuple[YtmTrack, ...]:
        self.queries.append(query)
        if self.error is not None:
            raise self.error
        return self.songs


def _music_downloader(tmp_path: Path, music: FakeMusic, pause_s: float = 0) -> YtDlpDownloader:
    settings = Settings(data_dir=tmp_path / "data", search_pause_s=pause_s)
    return YtDlpDownloader(settings, cast(YtMusicClient, music))


def _song(youtube_id: str | None, title: str = "Hungry Like the Wolf", *artists: str) -> YtmTrack:
    return YtmTrack(
        youtube_id=youtube_id,
        title=title,
        artists=artists,
        album="Rio",
        duration_s=221,
        thumbnail_url="https://example.test/a.jpg",
    )


def test_search_asks_only_youtube_music(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def no_ytdlp(*args: object, **kwargs: object) -> None:
        raise AssertionError("the search must not use yt-dlp")

    monkeypatch.setattr(yt_dlp, "YoutubeDL", no_ytdlp)
    music = FakeMusic((_song("oJL-lCzEXgI", "Hungry Like the Wolf", "Duran Duran", "Guest"),))
    results = _music_downloader(tmp_path, music).search("Duran Duran - Hungry Like the Wolf", 8)
    assert music.queries == ["Duran Duran - Hungry Like the Wolf"]
    assert len(results) == 1
    result = results[0]
    assert result.youtube_id == "oJL-lCzEXgI"
    assert result.title == "Hungry Like the Wolf"
    assert result.channel == "Duran Duran - Topic"
    assert result.duration_s == 221
    assert result.thumbnail_url == "https://example.test/a.jpg"
    metadata = extract_metadata(result.raw)
    assert (metadata.title, metadata.artist, metadata.album) == ("Hungry Like the Wolf", "Duran Duran", "Rio")


def test_search_drops_unavailable_songs_and_keeps_the_limit(tmp_path: Path) -> None:
    music = FakeMusic((_song(None), _song("a" * 11), _song("b" * 11), _song("c" * 11)))
    results = _music_downloader(tmp_path, music).search("Song", 2)
    assert [result.youtube_id for result in results] == ["a" * 11, "b" * 11]
    assert results[0].channel == ""


def test_search_maps_errors_to_a_download_code(tmp_path: Path) -> None:
    music = FakeMusic(error=YtMusicError("ytmusic_unavailable", "HTTP 503"))
    with pytest.raises(DownloadError) as exc_info:
        _music_downloader(tmp_path, music).search("Song")
    assert exc_info.value.code == "network_error"
    assert exc_info.value.detail == "HTTP 503"
    music.error = YtMusicError("ytmusic_rate_limited", "HTTP 429")
    with pytest.raises(DownloadError) as blocked:
        _music_downloader(tmp_path, music).search("Song")
    assert blocked.value.code == "ytmusic_rate_limited"


def test_search_uses_the_search_pacer(tmp_path: Path) -> None:
    downloader = _music_downloader(tmp_path, FakeMusic(), pause_s=5)
    sleeps: list[float] = []
    downloader._search_pacer._clock = lambda: 100.0
    downloader._search_pacer._sleep = sleeps.append
    assert downloader._search_pacer is not downloader._pacer
    downloader.search("first")
    assert sleeps == []
    downloader.search("second")
    assert len(sleeps) == 1
    assert 5 <= sleeps[0] <= 7.5


def test_search_videos_keeps_only_playable_videos(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    entries = [
        {
            "id": "v" * 11,
            "title": "Falco - Jeanny (Video)",
            "channel": "FALCO",
            "duration": 360.0,
            "thumbnails": [
                {"url": "https://i.ytimg.com/small.jpg"},
                {"url": "https://i.ytimg.com/large.jpg"},
            ],
        },
        {"id": "UCMU63WkFaKXxg3I7uG-TDUg", "title": "A channel"},
        {"id": "l" * 11, "title": "Radio", "live_status": "is_live"},
        {"id": "p" * 11, "title": "[Private video]"},
    ]
    downloader = _music_downloader(tmp_path, FakeMusic())
    asked: list[tuple[str, dict[str, Any]]] = []

    def extract(url: str, options: dict[str, Any], *, download: bool = False) -> dict[str, Any]:
        asked.append((url, options))
        return {"entries": entries}

    monkeypatch.setattr(downloader, "_extract", extract)
    (video,) = downloader.search_videos("falco: jeanny", 20)
    assert asked[0][0] == "ytsearch20:falco: jeanny"
    assert asked[0][1]["extract_flat"] == "in_playlist"
    assert (video.youtube_id, video.title, video.channel) == ("v" * 11, "Falco - Jeanny (Video)", "FALCO")
    assert (video.duration_s, video.thumbnail_url) == (360, "https://i.ytimg.com/small.jpg")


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


def test_a_burst_of_the_pacer_is_made_up_for() -> None:
    now = 100.0
    sleeps: list[float] = []
    pacer = DownloadPacer(10, burst=3, clock=lambda: now, sleep=sleeps.append)
    for _ in range(3):
        pacer.wait()
    assert sleeps == []
    for _ in range(20):
        pacer.wait()
    # The start number 23 has its turn after 22 pauses, and may come two of the longest ones earlier.
    assert sleeps == sorted(sleeps)
    assert 22 * 10 - 30 <= sleeps[-1] <= 22 * 15 - 30
    now = 1000.0
    sleeps.clear()
    for _ in range(3):
        pacer.wait()
    assert sleeps == []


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

    monkeypatch.setattr(downloader._pacer, "wait", lambda cost: calls.append("wait"))
    monkeypatch.setattr(downloader, "_extract", fake_extract)
    downloader.download("abc12345678", tmp_path, lambda value: None)
    assert calls == ["wait", "extract"]


def test_a_higher_cost_makes_the_next_pauses_longer() -> None:
    sleeps: list[float] = []
    pacer = DownloadPacer(10, clock=lambda: 100.0, sleep=sleeps.append)
    pacer.wait(1.5)
    pacer.charge(1.5)
    pacer.wait()
    assert 30 <= sleeps[0] <= 45


class FakeYouTube:
    """What yt-dlp gets for a video: the fast client and the default clients each succeed or fail."""

    def __init__(self, downloader: YtDlpDownloader, monkeypatch: pytest.MonkeyPatch) -> None:
        self.downloader = downloader
        self.fast: str | None = None
        self.default: str | None = None
        self.info: dict[str, Any] = {"id": "abc12345678"}
        self.calls: list[str] = []
        self.costs: list[float] = []
        monkeypatch.setattr(downloader, "_extract", self.extract)
        monkeypatch.setattr(downloader._pacer, "wait", self.costs.append)
        monkeypatch.setattr(downloader._pacer, "charge", self.costs.append)

    def extract(self, url: str, options: dict[str, Any], *, download: bool = False) -> dict[str, Any]:
        client = "fast" if "extractor_args" in options else "default"
        self.calls.append(client)
        code = self.fast if client == "fast" else self.default
        if code is not None:
            raise DownloadError(code, "")
        if download:
            Path(str(options["outtmpl"])).with_name("abc12345678.m4a").touch()
        return self.info

    def load(self, work_dir: Path) -> tuple[list[str], list[float]]:
        self.calls.clear()
        self.costs.clear()
        self.downloader.download("abc12345678", work_dir, lambda value: None)
        return list(self.calls), list(self.costs)


@pytest.fixture
def youtube(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> FakeYouTube:
    return FakeYouTube(_downloader(tmp_path / "data"), monkeypatch)


def test_the_fast_client_comes_first(youtube: FakeYouTube, tmp_path: Path) -> None:
    assert youtube.load(tmp_path) == (["fast"], [1.0])


@pytest.mark.parametrize("code", ["video_unavailable", "unknown_error"])
def test_the_default_clients_load_what_the_fast_one_cannot(
    youtube: FakeYouTube, tmp_path: Path, code: str
) -> None:
    youtube.fast = code
    assert youtube.load(tmp_path) == (["fast", "default"], [1.0, 1.5])


@pytest.mark.parametrize("code", ["bot_detected", "youtube_rate_limited", "video_private", "network_error"])
def test_no_second_try_after_a_block_or_an_error_of_the_video(
    youtube: FakeYouTube, tmp_path: Path, code: str
) -> None:
    youtube.fast = code
    with pytest.raises(DownloadError) as error:
        youtube.load(tmp_path)
    assert (error.value.code, youtube.calls) == (code, ["fast"])


def test_the_fast_client_rests_after_failures_in_a_row(
    youtube: FakeYouTube, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = 100.0
    monkeypatch.setattr(youtube.downloader, "_fast_client", FastClientHealth(clock=lambda: now))
    youtube.fast = "unknown_error"
    youtube.load(tmp_path)
    youtube.load(tmp_path)
    youtube.fast = None
    youtube.load(tmp_path)  # in between it works: the count begins again
    youtube.fast = "unknown_error"
    for _ in range(FAST_CLIENT_FAILURES):
        assert youtube.load(tmp_path)[0] == ["fast", "default"]
    assert youtube.load(tmp_path) == (["default"], [1.5])
    # After the rest one more failure is enough, and one success brings it back.
    now += FAST_CLIENT_REST_S
    assert youtube.load(tmp_path)[0] == ["fast", "default"]
    assert youtube.load(tmp_path)[0] == ["default"]
    now += FAST_CLIENT_REST_S
    youtube.fast = None
    assert youtube.load(tmp_path)[0] == ["fast"]
    youtube.fast = "unknown_error"
    assert youtube.load(tmp_path)[0] == ["fast", "default"]
    assert youtube.load(tmp_path)[0] == ["fast", "default"]


def test_videos_that_nobody_can_load_do_not_count_against_the_fast_client(
    youtube: FakeYouTube, tmp_path: Path
) -> None:
    youtube.fast = youtube.default = "video_unavailable"
    for _ in range(FAST_CLIENT_FAILURES + 1):
        with pytest.raises(DownloadError):
            youtube.load(tmp_path)
        assert youtube.calls == ["fast", "default"]
    youtube.default = None
    youtube.info = {"id": "abc12345678", "is_live": True}
    for _ in range(FAST_CLIENT_FAILURES + 1):
        youtube.calls.clear()
        with pytest.raises(DownloadError) as error:
            youtube.downloader.video_info("abc12345678")
        assert (error.value.code, youtube.calls) == ("live_stream", ["fast", "default"])


def test_the_cookies_of_an_account_need_the_default_clients(youtube: FakeYouTube, tmp_path: Path) -> None:
    cookies = tmp_path / "data" / "cookies.txt"
    cookies.parent.mkdir(exist_ok=True)
    cookies.write_text("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tPREF\tx\n")
    assert youtube.load(tmp_path)[0] == ["fast"]
    cookies.write_text("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tx\n")
    assert youtube.load(tmp_path) == (["default"], [1.5])


def test_soundcloud_has_no_clients(youtube: FakeYouTube, tmp_path: Path) -> None:
    youtube.info = {"id": "123"}
    (tmp_path / "123.m4a").touch()
    youtube.downloader.download_url("https://soundcloud.com/a/b", tmp_path, lambda value: None)
    assert (youtube.calls, youtube.costs) == (["default"], [1.0])


def test_yt_dlp_knows_the_fast_client() -> None:
    clients = importlib.import_module("yt_dlp.extractor.youtube._base").INNERTUBE_CLIENTS
    assert clients["visionos"]["REQUIRE_JS_PLAYER"] is False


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
