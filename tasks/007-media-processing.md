# 007 Media processing with ffmpeg

Status: done
Depends on: –
Milestone: M1

## Goal

Wrappers around ffmpeg/ffprobe turn a downloaded audio file into a fast-start AAC m4a, measure its loudness and make the
square covers, as SPEC §3.3 describes. The worker (task 012) and playlist covers (task 028) use them.

## Background

- Remux (`-c:a copy`) when the source codec is `aac`, else transcode with `-c:a aac -b:a 160k`. Always `-vn -map 0:a:0
  -movflags +faststart -f mp4`. Write to a temporary file next to the destination (`dest.with_name(dest.name + ".part")`)
  and `os.replace` it, so a crash never leaves a half file at the final path.
- Loudness: `ffmpeg -i FILE -af loudnorm=I=-14:print_format=json -f null -`; the JSON block is at the end of stderr
  (from the last `{` to the last `}`), read `input_i`. `"-inf"` (silence) → `-70.0`.
- Cover: `-vf "crop='min(iw,ih)':'min(iw,ih)',scale=SIZE:SIZE" -frames:v 1 -q:v 3` to a `.jpg`. Input can be jpg, webp or
  png.
- ffmpeg is called with `["ffmpeg", "-hide_banner", "-nostdin", "-y", ...]`, text mode, captured output, timeout.

## Files

- `backend/src/betterspotify/media.py` (new):
  ```python
  class MediaError(Exception): ...          # message includes the last 20 stderr lines

  @dataclass(frozen=True)
  class AudioInfo:
      codec: str
      bitrate_kbps: int | None
      duration_s: int                        # rounded
      size_bytes: int

  def run_ffmpeg(args: list[str], timeout: float = 900) -> subprocess.CompletedProcess[str]: ...
  def probe_audio(path: Path) -> AudioInfo: ...     # ffprobe -v error -select_streams a:0 -show_entries stream=codec_name:format=duration,bit_rate -of json
  def to_m4a(src: Path, dest: Path) -> None: ...    # creates dest.parent
  def measure_loudness(path: Path) -> float: ...
  def gain_for(lufs: float, target: float = -14.0) -> float: ...   # round(target - lufs, 2)
  def square_jpeg(src: Path, dest: Path, size: int) -> None: ...
  def make_covers(src: Path, dest_600: Path, dest_120: Path) -> None: ...
  ```
  Non-zero exit, timeout or unparsable output → `MediaError`. `FileNotFoundError` for a missing ffmpeg binary → `MediaError`.
- `backend/tests/media_helpers.py` (new, used by later tasks):
  `make_tone(path: Path, seconds: float = 3, codec: str = "aac", volume: float = 1.0) -> Path` (ffmpeg
  `-f lavfi -i sine=frequency=440:duration=S`, filter `volume=V`; codec `aac` → `.m4a` container `mp4`, `flac` → `.flac`,
  `libopus` → `.webm`; the path's suffix is chosen by the caller), `make_image(path: Path, width: int, height: int) -> Path`
  (`-f lavfi -i testsrc=size=WxH -frames:v 1`), `image_size(path: Path) -> tuple[int, int]` via ffprobe
- `backend/tests/test_media.py` (new)

## Acceptance criteria

- [x] `to_m4a` of an AAC m4a → `probe_audio(dest).codec == "aac"`, duration 3, and the stream was copied (bitrate within
      ±5 kbit/s of the source) — `test_to_m4a_copies_an_aac_source`: copy keeps bit_rate identical (69.6 kbps for the
      test tone, diff 0)
- [x] `to_m4a` of a FLAC file → codec `aac`, duration 3, bitrate between 120 and 200 —
      `test_to_m4a_transcodes_flac_to_aac`: 130 kbps
- [x] The output of `to_m4a` has the `moov` atom before `mdat` (fast start): check the first 64 KB of the file:
      `data.find(b"moov") < data.find(b"mdat")` — `test_to_m4a_output_is_fast_start` (moov at offset 32, mdat after)
- [x] No `.part` file remains after success; after a failing `to_m4a` (source is a text file) → `MediaError`, and neither
      dest nor `.part` exists — `test_to_m4a_leaves_no_part_file`, `test_to_m4a_failure_cleans_up`; the probe fails
      before the `.part` is created, and a failed ffmpeg run unlinks it
- [x] `measure_loudness` of a tone with `volume=4.0` is 12 ± 1.5 LU higher than the same tone with `volume=1.0`; both
      between -40 and 0 — `test_measure_loudness_scales_with_volume`: -21.75 vs -9.75 LUFS (diff 12.0); the ffmpeg
      sine source is ~-18 dB, so volume=4.0 stays below 0 LUFS; `test_measure_loudness_of_silence` covers the
      `-inf` → -70.0 path
- [x] `gain_for(-8.0)` → `-6.0`; `gain_for(-20.5)` → `6.5` — `test_gain_for`
- [x] `make_covers` of a 1280×720 image → files of 600×600 and 120×120 — `test_make_covers` via `image_size`
- [x] `probe_audio` of a missing file → `MediaError` — `test_probe_audio_missing_file`; also
      `test_run_ffmpeg_missing_binary` for the `FileNotFoundError` → `MediaError` mapping
- [x] `scripts/check.sh` green (tests take well under 30 s) — backend 126 passed in 8 s, frontend 5 passed, build ok

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Pillow, no pydub, no Python audio libraries: ffmpeg only.
- No `shell=True`.

## Report

(written by the implementer)

**Changed files**

- `backend/src/betterspotify/media.py` (new): `MediaError`, `AudioInfo`, `run_ffmpeg`, `probe_audio`, `to_m4a`,
  `measure_loudness`, `gain_for`, `square_jpeg`, `make_covers`; ffmpeg/ffprobe via subprocess (no shell), `.part`
  temp file + `os.replace` for atomic writes, stderr tail (20 lines) in every `MediaError`.
- `backend/tests/media_helpers.py` (new): `make_tone` (aac/flac/libopus via lavfi sine), `make_image` (testsrc),
  `image_size` (ffprobe) for later tasks.
- `backend/tests/test_media.py` (new): 11 tests covering every acceptance criterion plus the `-inf` silence and
  missing-binary paths.

**Check commands**

- `scripts/check.sh`: green — ruff format/check clean, mypy 37 files ok, backend 126 passed in 8 s, frontend
  typecheck + 5 tests + build ok.

**Acceptance criteria**: all met, see checkboxes above.

**Deviations and notes**

- ffprobe `-show_entries` is `stream=codec_name,bit_rate:format=duration,size` instead of the task's
  `stream=codec_name:format=duration,bit_rate`: `AudioInfo` needs the per-stream `bit_rate` and the file `size`, and
  format-level `bit_rate` is missing on some containers (used only as a fallback). Minimal sensible deviation.
- `to_m4a` unlinks the `.part` file when ffmpeg fails after the probe succeeded (the criterion only names the text-file
  case, where the probe already fails and no `.part` is ever created).
- Environment: ffmpeg/ffprobe were not installed on this machine. I installed a static build (ffmpeg 7.0.2,
  johnvansickle.com) into `~/.local/bin` so the tests can run; no repo files or dependencies changed. The Docker image
  (task 022) must ship ffmpeg anyway.
- No open questions.

## Review

### Round 1 (DeepSeek, 2026-12-20)
Checks: scripts/check.sh green, backend 126 passed, frontend 5 passed

No findings. All acceptance criteria are met and proven by `backend/tests/test_media.py`; the ffmpeg/ffprobe wrappers
match SPEC §3.3 (AAC remux vs 160k AAC transcode, `+faststart`, `.part` + `os.replace`, loudnorm `input_i` with
`-inf` → -70.0, centered 600/120 covers) and the reported `probe_audio` `-show_entries` adjustment is a minimal,
sensible deviation to fill `AudioInfo`. Only the named files were added, no dependencies or existing tests touched.
