# syntax=docker/dockerfile:1

# ffmpeg starts for every track and every jump. The package of Debian needs a quarter of a second for that on a
# Raspberry Pi because of its many libraries; this one contains only what the bridge uses.
FROM python:3.12.16-slim-trixie AS ffmpeg
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends dpkg-dev gcc libc6-dev libmp3lame-dev make nasm
WORKDIR /build
RUN apt-get source ffmpeg \
    && cd ffmpeg-*/ \
    && ./configure --disable-everything --disable-autodetect --disable-doc --disable-debug \
        --disable-ffplay --disable-ffprobe --enable-libmp3lame \
        --enable-protocol=file,http,pipe,tcp --enable-demuxer=mov \
        --enable-decoder=aac --enable-parser=aac --enable-encoder=libmp3lame,pcm_s16le \
        --enable-muxer=mp3,pcm_s16le --enable-filter=aformat,anull,aresample,volume \
    && make -j"$(nproc)" ffmpeg \
    && install -s ffmpeg /usr/local/bin/ffmpeg

FROM python:3.12.16-slim-trixie
ENV PATH=/app/bridge/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    UV_PYTHON=/usr/local/bin/python3.12 \
    UV_PYTHON_DOWNLOADS=never

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libmp3lame0 mpv \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ffmpeg /usr/local/bin/ffmpeg /usr/local/bin/ffmpeg
COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /usr/local/bin/uv

WORKDIR /app/bridge
COPY bridge/pyproject.toml bridge/uv.lock bridge/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project
COPY bridge/src ./src
RUN uv sync --frozen --no-dev

# The group "audio" may use /dev/snd of the host.
RUN useradd --uid 1000 --groups audio --create-home --shell /usr/sbin/nologin app
USER app

CMD ["python", "-m", "betterspotify_bridge"]
