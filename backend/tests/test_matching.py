from dataclasses import replace

import pytest

from betterspotify.matching import (
    AUTO_SELECT_SCORE,
    GOOD_SCORE,
    KNOWN_SCORE,
    SEARCH_RESULTS,
    ScoreBreakdown,
    comparable_title,
    default_query,
    normalize_text,
    score_candidate,
    similarity,
    strip_featuring,
    strip_version_suffix,
)
from tests.fakes import fake_video

TITLE = "Hungry Like the Wolf - 2009 Remaster"
ARTISTS = ["Duran Duran"]
ALBUM = "Rio (Collector's Edition)"
DURATION_MS = 220626


def _score(
    candidate_title: str,
    channel: str,
    duration_s: int | None,
    *,
    title: str = TITLE,
    artists: list[str] = ARTISTS,
    album: str | None = ALBUM,
):
    candidate = fake_video("v1", title=candidate_title, channel=channel, duration_s=duration_s or 0)
    if duration_s is None:
        candidate = replace(candidate, duration_s=None)
    return score_candidate(title, artists, album, DURATION_MS, candidate)


def test_constants() -> None:
    assert SEARCH_RESULTS == 8
    assert AUTO_SELECT_SCORE == 60
    assert GOOD_SCORE == 80
    assert KNOWN_SCORE == 100


def test_exact_match_scores_full_marks() -> None:
    score = _score(
        "Hungry Like the Wolf (2009 Remaster)",
        "Duran Duran - Topic",
        221,
    )
    assert score == ScoreBreakdown(
        title=45,
        artist=25,
        duration=20,
        channel=10,
        penalty=0,
        penalty_words=(),
    )
    assert score.total == 100


def test_official_music_video_scores_good() -> None:
    score = _score(
        "Duran Duran - Hungry like the Wolf (Official Music Video)",
        "Duran Duran",
        223,
    )
    assert score.total >= 90
    assert score.title == 45
    assert score.artist == 25
    assert score.duration == 20
    assert score.channel == 8


def test_live_version_penalty() -> None:
    score = _score(
        "Duran Duran - Hungry Like The Wolf (Top Of The Pops Live Performance)",
        "emisessions",
        212,
    )
    assert score.penalty_words == ("live",)
    assert score.penalty == 25
    assert score.total < 60


def test_night_version_duration_zero_and_below_good() -> None:
    score = _score(
        "Hungry Like the Wolf (Night Version) [2009 Remaster]",
        "Duran Duran",
        312,
    )
    assert score.duration == 0
    assert score.total < GOOD_SCORE


def test_version_word_in_spotify_title_is_not_penalized() -> None:
    score = _score(
        "Oasis - Live Forever (Official Video)",
        "Oasis",
        180,
        title="Live Forever",
        artists=["Oasis"],
        album=None,
    )
    assert score.penalty_words == ()
    assert score.penalty == 0


def test_multiple_penalty_words_in_list_order() -> None:
    score = _score(
        "Some Song (Piano Cover)",
        "Someone - Topic",
        180,
        title="Some Song",
        artists=["Someone"],
        album=None,
    )
    assert score.penalty_words == ("cover", "piano")
    assert score.penalty == 50


def test_channel_only_counts_when_it_is_the_one_of_the_artist() -> None:
    def channel(name: str, *artists: str) -> int:
        return _score(
            "Bitte bleib", name, 281, title="Bitte bleib", artists=list(artists), album=None
        ).channel

    assert channel("AnnenMayKantereit - Topic", "AnnenMayKantereit") == 10
    assert channel("Annen May Kantereit - Topic", "AnnenMayKantereit") == 10
    assert channel("Guest - Topic", "AnnenMayKantereit", "Guest") == 10
    assert channel("AnnenMayKantereit", "AnnenMayKantereit") == 8
    assert channel("Seiler und Speer - Topic", "AnnenMayKantereit") == 0
    assert channel("AnnenMayKantereit Fans", "AnnenMayKantereit") == 0


def test_duration_scoring_rules() -> None:
    assert _score("Hungry Like the Wolf", "Duran Duran - Topic", None).duration == 8
    assert _score("Hungry Like the Wolf", "Duran Duran - Topic", int(220.626 + 30)).duration == 0
    assert _score("Hungry Like the Wolf", "Duran Duran - Topic", int(220.626 + 11.5)).duration == 10


def test_score_total_clamped() -> None:
    score = ScoreBreakdown(
        title=45,
        artist=25,
        duration=20,
        channel=10,
        penalty=125,
        penalty_words=("live", "cover", "karaoke", "instrumental", "remix"),
    )
    assert score.total == 0


@pytest.mark.parametrize(
    ("title", "artists", "expected"),
    [
        (TITLE, ["Duran Duran"], "Duran Duran - Hungry Like the Wolf"),
        ("Song (feat. B) - Remastered 2011", ["A", "B"], "A - Song"),
        ("Song - Live", ["Artist"], "Artist - Song - Live"),
        ("Song", [], "Song"),
    ],
)
def test_default_query(title: str, artists: list[str], expected: str) -> None:
    assert default_query(title, artists) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Beyoncé & JAY-Z", "beyonce and jay z"),
        ("  Hello,   World!  ", "hello world"),
        ("Straße", "strasse"),
    ],
)
def test_normalize_text(text: str, expected: str) -> None:
    assert normalize_text(text) == expected


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("Hungry Like the Wolf - 2009 Remaster", "Hungry Like the Wolf"),
        ("Song (Remastered 2011)", "Song"),
        ("Song - Mono Version", "Song"),
        ("Song - Live", "Song - Live"),
        ("Song [Digital Remastered 2015 Version]", "Song"),
        ("Song - 2011 Remaster - Mono", "Song"),
        ("Song (Remastered 2011) (Live)", "Song (Live)"),
    ],
)
def test_strip_version_suffix(title: str, expected: str) -> None:
    assert strip_version_suffix(title) == expected


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        ("Song (feat. B)", "Song"),
        ("Song [ft. B]", "Song"),
        ("Song (Featuring B)", "Song"),
        ("Song (with B)", "Song"),
        ("Song feat. B", "Song"),
        ("Song featuring B and C", "Song"),
    ],
)
def test_strip_featuring(title: str, expected: str) -> None:
    assert strip_featuring(title) == expected


def test_comparable_title() -> None:
    assert comparable_title("Hungry Like the Wolf - 2009 Remaster") == "hungry like the wolf"
    assert comparable_title("Song (feat. B) [Official Video]") == "song"


def test_similarity() -> None:
    assert similarity("", "abc") == 0.0
    assert similarity("abc", "") == 0.0
    assert similarity("abc", "abc") == 1.0
    assert similarity("wolf", "hungry like the wolf") >= 0.9
    assert similarity("cat", "dog") == 0.0
