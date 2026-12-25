"""`python -m homejam` starts the server (used by the Docker image and for local runs)."""

import os
import sys

import uvicorn

from homejam.config import ConfigError, check_data_dir, check_settings, get_settings

SHUTDOWN_TIMEOUT_S = 5


def main() -> None:
    os.umask(0o077)
    try:
        settings = get_settings()
        check_settings(settings)
        check_data_dir(settings)
    except ConfigError as exc:
        sys.exit(f"Homejam cannot start. {exc}")
    # Child processes (ffmpeg, Deno, the text encoder) have no use for this key.
    os.environ.pop("SESSION_SECRET", None)
    uvicorn.run(
        "homejam.main:create_app",
        factory=True,
        host="0.0.0.0",
        port=8000,
        proxy_headers=bool(settings.trusted_proxies),
        forwarded_allow_ips=settings.trusted_proxies,
        ws="none",
        limit_concurrency=256,
        server_header=False,
        log_config=None,
        # Event streams never end by themselves; without a limit a restart would wait for every open page.
        timeout_graceful_shutdown=SHUTDOWN_TIMEOUT_S,
    )


if __name__ == "__main__":
    main()
