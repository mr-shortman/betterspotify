# 054 Spotify matcher: search YouTube for every pending track

Status: open
Depends on: 050, 051, 053
Milestone: M4

## Goal

A background loop searches YouTube for the pending tracks of Spotify imports, one after the other, stores the scored
candidates, preselects the best one, and moves an import to `review` when all its tracks are searched. Progress is sent
as server events.

## Background

- SPEC §3.6 "Matching" (known matches, preselection at ≥ 60), §8 "Background loops", appendix A status rules,
  appendix B "Events" (`spotify_import`, `spotify_import_track`), decisions 25, 26, 30.
- `search_candidates(db, downloader, row, query)` in `spotify_import.py` is shared with the "search again" endpoint of
  task 055. It changes `row` and does not commit:
  1. **Known match** (only when `query is None` and `row.spotify_track_id`): a `SpotifyTrackMatch` for the id whose
     `youtube_id` is a track in the library → `row.candidates = [known]` where `known` is built from the library track
     (`title=track.source_title`, `channel=track.source_channel`, `duration_s=track.duration_s`, `thumbnail_url=None`,
     `source="known"`, breakdown from `score_candidate` on a `VideoInfo` made of those fields, `score=KNOWN_SCORE`);
     `selected_youtube_id` = that id; `search_status="done"`, `error_code=None`, `query=None`. No search.
  2. Otherwise `q = query.strip()` if it is not blank, else `default_query(row.title, row.artists)`;
     `results = downloader.search(q, SEARCH_RESULTS)`. Each result → candidate dict via
     `candidate_dict(video, row, source)` (`score_candidate(row.title, row.artists, row.album, row.duration_ms, video)`;
     keys: `youtube_id, title, channel, duration_s, thumbnail_url, source, score, breakdown{title, artist, duration,
     channel, penalty}, penalty_words`). Existing candidates with `source == "link"` are kept (a search result with the
     same `youtube_id` is dropped in their favour). Sort by `score` desc (stable). Set `row.candidates`, `row.query = q`,
     `search_status="done"`, `error_code=None`.
     Selection: keep the current `selected_youtube_id` if it is a `link` candidate that is still in the list; else the
     first candidate if its score ≥ `AUTO_SELECT_SCORE`; else None.
  3. `DownloadError` from the search → `search_status="failed"`, `error_code=exc.code`, `query=q`; candidates and
     selection unchanged.
- `SpotifyMatcher` (`spotify_matcher.py`), modelled on `Worker` (sessions from the sessionmaker, blocking work in
  `asyncio.to_thread`, `wake()` thread-safe, downloader fetched through a callable so tests can swap it):
  - `next_pending() -> int | None`: id of the first `SpotifyImportTrack` with `search_status == "pending"` whose import
    has `status == "searching"`, ordered by import id, then position.
  - `search_one(track_id)`: load row and import; return if the row is no longer `pending`; `search_candidates(...,
    query=None)`; `refresh_spotify_import(imp)`; commit; publish `spotify_import_track`
    `{import_id, track: SpotifyImportTrackOut}` and `spotify_import` (`SpotifyImportOut`), both with
    `user_id=imp.user_id`. Any unexpected exception: log it, set the row `failed` with `unknown_error`, refresh, commit,
    publish (the loop must never retry the same row forever).
  - `run()`: forever: `next_pending` → `search_one`; when nothing is pending wait for `wake()` or `poll_interval`.
    Strictly one search at a time (pacing is in the downloader, task 051).
  - `run_until_idle()` for tests: search until `next_pending()` is None.
- `main.py`: `app.state.matcher = SpotifyMatcher(app.state.sessionmaker, lambda: app.state.downloader,
  app.state.events)`; started and cancelled in the lifespan exactly like the worker (only with `run_background_tasks`).
  The two create endpoints of task 053 call `request.app.state.matcher.wake()` after creating the import.
- An import deleted while searching is simply gone (its rows cascade away); `search_one` returns when the row is
  missing.

## Files

- `backend/src/betterspotify/spotify_import.py`: `candidate_dict`, `search_candidates`
- `backend/src/betterspotify/spotify_matcher.py` (new): `SpotifyMatcher`
- `backend/src/betterspotify/main.py`: create, start and stop the matcher
- `backend/src/betterspotify/api/spotify_imports.py`: `matcher.wake()` in both create endpoints
- `backend/tests/test_spotify_matcher.py` (new): `FakeDownloader.searches` keyed by the expected query, an
  `EventBus` subscriber or a list publisher to check events

## Acceptance criteria

- [ ] An import with 2 tracks (`"Hungry Like the Wolf - 2009 Remaster"` / `Duran Duran` / 220626 ms and
      `"Unknown Song"` / `Nobody`) where the fake search for `"Duran Duran - Hungry Like the Wolf"` returns the Topic
      video (100 points, see task 050) and a live video, and the search for `"Nobody - Unknown Song"` returns one video
      scoring < 60 → after `run_until_idle`: track 1 has both candidates sorted by score with the Topic one selected and
      `query` set; track 2 has its candidate but `selected_youtube_id` null; import `status: "review"`, `searched: 2`
- [ ] Events: one `spotify_import_track` and one `spotify_import` per searched track, addressed to the owner
- [ ] Search order: tracks of the older import first, then by position
- [ ] A `SpotifyTrackMatch("39lSeqnyjZJejRuaREfyLL" → "abcdefghijk")` with a library track `abcdefghijk` → no search
      call, one candidate with `source: "known"`, `score: 100`, selected; if the library track was deleted, a normal
      search runs
- [ ] A search raising `DownloadError("bot_detected", …)` → that track `failed` with `error_code: "bot_detected"`, the
      next track is still searched, the import still reaches `review`
- [ ] `search_candidates` with an existing `link` candidate that is selected keeps both the candidate and the selection
- [ ] Creating an import via the API wakes the matcher (check with a fake matcher or by calling `run_until_idle`)
- [ ] `scripts/check.sh` green

## Check commands

```sh
scripts/check.sh
```

## Do not

- No parallel searches, no own sleep/pacing in the matcher (the downloader paces).
- Do not touch `worker.py`.
- No review endpoints (task 055).

## Report

(written by the implementer)

## Review

(written by the reviewer)
