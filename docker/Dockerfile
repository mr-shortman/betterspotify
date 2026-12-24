# syntax=docker/dockerfile:1

FROM node:24.23.0-trixie-slim AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN npm install -g pnpm@11.29.0 && pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

FROM ghcr.io/astral-sh/uv:0.13.13 AS uv

FROM python:3.12.16-slim-trixie AS runtime
ENV DATA_DIR=/data \
    FRONTEND_DIST=/app/frontend \
    REQUIRE_HTTPS=true \
    XDG_CACHE_HOME=/tmp/cache \
    DENO_DIR=/tmp/deno \
    PATH=/app/backend/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_PYTHON=/usr/local/bin/python3.12 \
    UV_PYTHON_DOWNLOADS=never

ARG WITH_CD=false
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && if [ "$WITH_CD" = true ]; then apt-get install -y --no-install-recommends cdparanoia; fi \
    && rm -rf /var/lib/apt/lists/*

COPY --from=denoland/deno:bin-2.9.8 /deno /usr/local/bin/deno

WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv uv sync --frozen --no-dev --no-install-project --no-cache
COPY backend/src ./src
COPY backend/alembic.ini ./
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv uv sync --frozen --no-dev --no-cache

COPY --from=web /src/frontend/dist /app/frontend

RUN groupadd --gid 1000 app \
    && useradd --uid 1000 --gid app --create-home --shell /usr/sbin/nologin app \
    && mkdir -p /data \
    && chown app:app /data

USER app
EXPOSE 8000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

ENTRYPOINT ["python", "-m", "homejam"]
