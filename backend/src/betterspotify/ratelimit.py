"""In-memory sliding-window rate limiter for login and setup attempts."""

import ipaddress
import time
from collections import deque
from collections.abc import Callable

from fastapi import Request

from betterspotify.errors import AppError

# Failed logins of one account from all addresses together. Someone who knows a name can use them up, but that
# only stops new logins: whoever is logged in stays so.
ACCOUNT_LIMIT = 20
ACCOUNT_WINDOW_S = 15 * 60
# Keys that did nothing for a whole window are dropped when there are more than this.
MAX_KEYS = 10_000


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
        self._hits: dict[str, deque[float]] = {}

    def hit(self, key: str) -> bool:
        """Count an attempt; False when there were too many."""
        if self.is_exhausted(key):
            return False
        if key not in self._hits and len(self._hits) >= MAX_KEYS:
            self._forget_old()
        self._hits.setdefault(key, deque()).append(self.clock())
        return True

    def is_exhausted(self, key: str) -> bool:
        timestamps = self._hits.get(key)
        if timestamps is None:
            return False
        now = self.clock()
        while timestamps and now - timestamps[0] >= self.window_s:
            timestamps.popleft()
        return len(timestamps) >= self.limit

    def _forget_old(self) -> None:
        now = self.clock()
        for key, timestamps in list(self._hits.items()):
            if not timestamps or now - timestamps[-1] >= self.window_s:
                self._hits.pop(key, None)


def address_key(host: str) -> str:
    """Whom an address stands for: an IPv6 connection has at least a /64, so single addresses mean nothing."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network((address, 64), strict=False))
    return str(address)


def too_many_attempts() -> AppError:
    return AppError(429, "rate_limited", "Too many attempts, try again later")


def login_rate_limit(request: Request) -> None:
    limiter: RateLimiter = request.app.state.login_limiter
    client = request.client
    if not limiter.hit(address_key(client.host) if client is not None else "unknown"):
        raise too_many_attempts()
