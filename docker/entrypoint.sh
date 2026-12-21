#!/bin/sh
set -e

if ! timeout 60 uv pip install --python /app/backend/.venv/bin/python --upgrade "yt-dlp[default]"; then
    echo "WARNING: yt-dlp upgrade failed; continuing with the installed version" >&2
fi

exec python -m betterspotify
