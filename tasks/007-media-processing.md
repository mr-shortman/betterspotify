# 007 Media processing with ffmpeg

Status: open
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

- [ ] `to_m4a` of an AAC m4a → `probe_audio(dest).codec == "aac"`, duration 3, and the stream was copied (bitrate within
      ±5 kbit/s of the source)
- [ ] `to_m4a` of a FLAC file → codec `aac`, duration 3, bitrate between 120 and 200
- [ ] The output of `to_m4a` has the `moov` atom before `mdat` (fast start): check the first 64 KB of the file:
      `data.find(b"moov") < data.find(b"mdat")`
- [ ] No `.part` file remains after success; after a failing `to_m4a` (source is a text file) → `MediaError`, and neither
      dest nor `.part` exists
- [ ] `measure_loudness` of a tone with `volume=4.0` is 12 ± 1.5 LU higher than the same tone with `volume=1.0`; both
      between -40 and 0
- [ ] `gain_for(-8.0)` → `-6.0`; `gain_for(-20.5)` → `6.5`
- [ ] `make_covers` of a 1280×720 image → files of 600×600 and 120×120
- [ ] `probe_audio` of a missing file → `MediaError`
- [ ] `scripts/check.sh` green (tests take well under 30 s)

## Check commands

```sh
scripts/check.sh
```

## Do not

- No Pillow, no pydub, no Python audio libraries: ffmpeg only.
- No `shell=True`.

## Report

(written by the implementer)

## Review

(written by the reviewer)
