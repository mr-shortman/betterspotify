# 050 Matching: search query and candidate score

Status: done
Depends on: –
Milestone: M4

## Goal

A new module `matching.py` with pure functions: the YouTube search query for a Spotify track and a 0–100 score with
breakdown that says how well a YouTube search result matches it.

## Background

- SPEC §3.6 "Matching" (score table), decisions 25 and 26. The numbers below are final; do not tune them.
- Reuse from `betterspotify.metadata`: `clean_title`, `clean_channel`, `extract_metadata`. The candidate is a
  `VideoInfo` from a flat search result (`raw` has `id`, `title`, `channel`, `duration`, …); `extract_metadata(c.raw)`
  splits `Artist - Title` videos and falls back to the channel (without ` - Topic`/`VEVO`) as artist.
- Definitions:
  - `normalize_text(text)`: `unicodedata.normalize("NFKD")`, drop combining characters, `casefold()`, `&` → ` and `,
    every character that is not `isalnum()` → space, collapse whitespace, strip.
  - `VERSION_SUFFIX` (regex, case-insensitive, full match of the part):
    `(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?|mono(?:\s+version)?|stereo(?:\s+version)?`
  - `strip_version_suffix(title)`: repeatedly remove a trailing ` - <VERSION_SUFFIX>`; remove every `(…)` or `[…]` group
    whose inner text (stripped) is a `VERSION_SUFFIX`; collapse whitespace.
    `"Hungry Like the Wolf - 2009 Remaster"` → `"Hungry Like the Wolf"`, `"Song (Remastered 2011)"` → `"Song"`,
    `"Song - Mono Version"` → `"Song"`, `"Song - Live"` stays.
  - `strip_featuring(title)`: remove `(feat. …)`, `[ft. …]`, `(featuring …)`, `(with …)` groups (regex
    `[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s[^\)\]]*[\)\]]`, case-insensitive), then a trailing
    `\s+(?:feat\.?|ft\.?|featuring)\s.*$`; collapse whitespace.
  - `comparable_title(title)` = `normalize_text(strip_featuring(strip_version_suffix(clean_title(title))))`.
  - `similarity(a, b)` on already normalized strings: 0.0 if one is empty; else
    `difflib.SequenceMatcher(None, a, b).ratio()`, raised to at least 0.9 when `f" {a} "` is in `f" {b} "` or the other
    way round.
  - `default_query(title, artists)`: `f"{artists[0]} - {t}"` with `t = strip_featuring(strip_version_suffix(title))`;
    just `t` when `artists` is empty.
- `score_candidate(title, artists, album, duration_ms, candidate) -> ScoreBreakdown`:
  - `meta = extract_metadata(candidate.raw)`; `names` = non-empty `normalize_text(a)` of `artists`;
    `channel_n = normalize_text(clean_channel(candidate.channel))`; `raw_n = normalize_text(candidate.title)`.
  - **title** = `round(45 * similarity(comparable_title(title), comparable_title(meta.title)))`
  - **artist**: `a = max(similarity(n, normalize_text(meta.artist)) for n in names)` (0 without names); `a = 1.0` when a
    name equals `channel_n`; else `a = max(a, 0.9)` when `f" {n} "` is in `f" {raw_n} "` for a name;
    `round(25 * a)`
  - **duration**: `d = abs(duration_ms / 1000 - candidate.duration_s)`; either value None → 8; `d <= 3` → 20; `d >= 20`
    → 0; else `round(20 * (20 - d) / 17)`
  - **channel**: `candidate.channel.strip()` ends with ` - Topic` → 10; else `channel_n` in `names` → 8; else 0
  - **penalty**: `VERSION_WORDS = ("live", "cover", "karaoke", "instrumental", "remix", "sped up", "slowed", "reverb",
    "nightcore", "8d", "acoustic", "piano", "tutorial", "reaction", "lesson", "mashup", "extended", "1 hour",
    "10 hours", "loop")`; `reference = normalize_text(title + " " + (album or ""))`; a word counts when `f" {w} "` is in
    `f" {raw_n} "` and not in `f" {reference} "`; `penalty = 25 * hits`, `penalty_words` = the hits in list order
  - `total` = `max(0, min(100, title + artist + duration + channel - penalty))`
- Constants: `SEARCH_RESULTS = 8`, `AUTO_SELECT_SCORE = 60`, `GOOD_SCORE = 80`, `KNOWN_SCORE = 100`.

## Files

- `backend/src/betterspotify/matching.py` (new): the functions and constants above;
  `@dataclass(frozen=True) class ScoreBreakdown` with `title`, `artist`, `duration`, `channel`, `penalty: int`,
  `penalty_words: tuple[str, ...]` and a `total` property; `score_candidate(title: str, artists: Sequence[str],
  album: str | None, duration_ms: int | None, candidate: VideoInfo) -> ScoreBreakdown`
- `backend/tests/test_matching.py` (new): candidates built with `tests.fakes.fake_video(id, title=…, channel=…,
  duration_s=…)`

## Acceptance criteria

All with the Spotify track `title="Hungry Like the Wolf - 2009 Remaster"`, `artists=["Duran Duran"]`,
`album="Rio (Collector's Edition)"`, `duration_ms=220626` unless stated:

- [x] Candidate `"Hungry Like the Wolf (2009 Remaster)"`, channel `"Duran Duran - Topic"`, 221 s → title 45, artist 25,
      duration 20, channel 10, penalty 0, total 100
- [x] `"Duran Duran - Hungry like the Wolf (Official Music Video)"`, channel `"Duran Duran"`, 223 s → total ≥ 90
- [x] `"Duran Duran - Hungry Like The Wolf (Top Of The Pops Live Performance)"`, channel `"emisessions"`, 212 s →
      `penalty_words == ("live",)`, total < 60
- [x] `"Hungry Like the Wolf (Night Version) [2009 Remaster]"`, channel `"Duran Duran"`, 312 s → duration 0, total < 80
- [x] Spotify title `"Live Forever"`, artist `"Oasis"`: candidate `"Oasis - Live Forever (Official Video)"` has no
      penalty
- [x] Candidate `"Some Song (Piano Cover)"` for Spotify `"Some Song"` → penalty words `("cover", "piano")`, penalty 50
- [x] Candidate without duration → duration 8; candidate 30 s off → duration 0; 11.5 s off → 10
- [x] `default_query("Hungry Like the Wolf - 2009 Remaster", ["Duran Duran"])` → `"Duran Duran - Hungry Like the Wolf"`;
      `default_query("Song (feat. B) - Remastered 2011", ["A", "B"])` → `"A - Song"`
- [x] `normalize_text("Beyoncé & JAY-Z")` → `"beyonce and jay z"`
- [x] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No database, no yt-dlp calls, no I/O in this module.
- Do not change `metadata.py`; Spotify version suffixes are only stripped for matching, never for stored titles.

## Report

- `backend/src/betterspotify/matching.py`: new pure module with text normalization, version/featuring stripping,
  query building, similarity, the score breakdown dataclass and candidate scoring constants.
- `backend/tests/test_matching.py`: new tests covering all acceptance criteria plus helper edge cases.

Checks:
- `scripts/check.sh`: green, backend 474 passed (1 network deselected), frontend 278 passed, typecheck and build passed.

Acceptance criteria:
- [x] Exact remaster/Topic candidate scores 45/25/20/10/0 and total 100.
- [x] Official music video candidate scores 98 (at least 90).
- [x] Live performance candidate has `penalty_words == ("live",)` and total 37 (below 60).
- [x] Night Version remaster candidate gets 0 duration and total 67 (below 80).
- [x] "Live Forever" candidate has no penalty.
- [x] "Some Song (Piano Cover)" yields `("cover", "piano")` and penalty 50.
- [x] Missing duration gives 8, 30 s off gives 0, 11.5 s off gives 10.
- [x] Both `default_query` examples match.
- [x] `normalize_text("Beyoncé & JAY-Z")` returns `"beyonce and jay z"`.
- [x] `scripts/check.sh` green.

Deviations: none. Open questions: none.

## Review

### Round 1 (DeepSeek, 2026-12-21)
Checks: scripts/check.sh green, backend 474 passed (1 deselected), frontend 278 passed

No findings. The module matches the task definitions, SPEC §3.6 and decisions 25/26; all acceptance criteria are met and
covered by passing tests without network access.
