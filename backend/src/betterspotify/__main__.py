"""`python -m betterspotify` starts the server (used by the Docker image and for local runs)."""

import uvicorn


def main() -> None:
    uvicorn.run(
        "betterspotify.main:create_app",
        factory=True,
        host="0.0.0.0",
        port=8000,
        proxy_headers=True,
        forwarded_allow_ips="*",
        log_config=None,
    )


if __name__ == "__main__":
    main()
