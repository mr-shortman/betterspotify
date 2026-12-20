"""In-memory sliding-window rate limiter for login and setup attempts (SPEC section 8)."""

import time
from collections import defaultdict, deque
from collections.abc import Callable

from fastapi import Request

from betterspotify.errors import AppError


class RateLimiter:
    def __init__(
        self,
        limit: int = 5,
        window_s: float = 60,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window_s = window_s
        self.clock = clock
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def hit(self, key: str) -> bool:
        now = self.clock()
        timestamps = self._hits[key]
        while timestamps and now - timestamps[0] >= self.window_s:
            timestamps.popleft()
        if len(timestamps) >= self.limit:
            return False
        timestamps.append(now)
        return True


def login_rate_limit(request: Request) -> None:
    limiter: RateLimiter = request.app.state.login_limiter
    client = request.client
    key = client.host if client is not None else "unknown"
    if not limiter.hit(key):
        raise AppError(429, "rate_limited", "Too many attempts, try again later")
