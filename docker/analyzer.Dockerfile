# syntax=docker/dockerfile:1

FROM python:3.12.16-slim-trixie
ENV PATH=/app/analyzer/.venv/bin:$PATH \
    HF_HOME=/models \
    PYTHONUNBUFFERED=1 \
    UV_PYTHON=/usr/local/bin/python3.12 \
    UV_PYTHON_DOWNLOADS=never

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.13.13 /uv /usr/local/bin/uv

WORKDIR /app/analyzer
COPY analyzer/pyproject.toml analyzer/uv.lock analyzer/.python-version ./
RUN uv sync --frozen --no-dev --extra models --no-install-project --no-cache
COPY analyzer/src ./src
RUN uv sync --frozen --no-dev --extra models --no-cache

RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin app \
    && mkdir -p /models \
    && chown app:app /models
USER app
VOLUME /models

CMD ["python", "-m", "betterspotify_analyzer"]
