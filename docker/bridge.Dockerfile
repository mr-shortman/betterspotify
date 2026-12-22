# syntax=docker/dockerfile:1

FROM python:3.12.16-slim-trixie
ENV PATH=/app/bridge/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    UV_PYTHON=/usr/local/bin/python3.12 \
    UV_PYTHON_DOWNLOADS=never

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg mpv \
    && rm -rf /var/lib/apt/lists/*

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
