"""In-memory sliding-window rate limiter for login and setup attempts."""

import ipaddress
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from contextlib import suppress

from fastapi import Request

from betterspotify.errors import AppError

# Failed logins of one account from all addresses together. Someone who knows a name can use them up, but that
# only stops new logins: whoever is logged in stays so.
ACCOUNT_LIMIT = 20
ACCOUNT_WINDOW_S = 15 * 60
# Do not evict active limits to make room for a new address or username.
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
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()

    def hit(self, key: str) -> bool:
        """Count an attempt; False when there were too many."""
        return self._reserve(key) is not None

    def _reserve(self, key: str) -> float | None:
        with self._lock:
            now = self.clock()
            cutoff = now - self.window_s
            # Oldest last use first. Never scan the whole table for each new key.
            while self._hits and next(iter(self._hits.values()))[-1] <= cutoff:
                self._hits.popitem(last=False)
            if key not in self._hits and len(self._hits) >= MAX_KEYS:
                return None
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= cutoff:
                hits.popleft()
            if len(hits) >= self.limit:
                return None
            hits.append(now)
            self._hits.move_to_end(key)
            return now

    def check(self, key: str, verify: Callable[[], bool]) -> bool:
        """Reserve a slot before checking a password. Only a failed check keeps the slot."""
        stamp = self._reserve(key)
        if stamp is None:
            raise too_many_attempts()
        failed = False
        try:
            failed = not verify()
            return not failed
        finally:
            if not failed:
                with self._lock:
                    hits = self._hits.get(key)
                    if hits is not None:
                        with suppress(ValueError):  # Already expired.
                            hits.remove(stamp)
                        if not hits:
                            del self._hits[key]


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
