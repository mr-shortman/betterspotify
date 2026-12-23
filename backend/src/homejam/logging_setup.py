"""Structured JSON logs on stdout."""

import json
import logging
import re
import sys
from datetime import UTC, datetime
from typing import Any

_RESERVED = set(logging.LogRecord("", 0, "", 0, "", None, None).__dict__) | {"message", "asctime"}
_URL = re.compile(r"https?://\S+", re.IGNORECASE)


def _redact_urls(message: str) -> str:
    # Provider warnings and exceptions can contain signed download links.
    return _URL.sub("[url]", message)


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "msg": _redact_urls(record.getMessage()),
        }
        for key, value in record.__dict__.items():
            if key not in _RESERVED and not key.startswith("_"):
                entry[key] = value
        if record.exc_info:
            entry["exc"] = _redact_urls(self.formatException(record.exc_info))
        return json.dumps(entry, default=str, ensure_ascii=False)


_SENSITIVE_PATHS = ("/api/auth/invite/", "/api/invites/", "/api/me/sessions/", "/party/")


def _log_path(path: str) -> str:
    path = path.partition("?")[0]
    for prefix in _SENSITIVE_PATHS:
        if path.startswith(prefix):
            return prefix + "[redacted]"
    return path


class WithoutQuery(logging.Filter):
    """Keep searches, invite and party links and session ids out of access logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                _log_path(arg) if isinstance(arg, str) and arg.startswith("/") else arg for arg in record.args
            )
        return True


def setup_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level.upper())
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(old, WithoutQuery) for old in access.filters):
        access.addFilter(WithoutQuery())
