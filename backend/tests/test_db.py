"""The connections of the database."""

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import QueuePool

WAITING = 30


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + 5
    while not condition():
        assert time.monotonic() < deadline, "The requests did not get that far"
        time.sleep(0.01)


def test_requests_that_wait_for_the_player_leave_it_a_connection(admin_client: TestClient) -> None:
    """Every request keeps the connection of its login while it waits for the lock of the player. Whoever has
    the lock needs one as well: with a limit of the pool everything stood still until its timeout."""
    app = cast(FastAPI, admin_client.app)
    pool = cast(QueuePool, app.state.engine.pool)
    lock: threading.RLock = app.state.player.lock

    with ThreadPoolExecutor(WAITING) as others:
        with lock:
            answers = [others.submit(admin_client.get, "/api/player") for _ in range(WAITING)]
            _wait_until(lambda: pool.checkedout() == WAITING)
            started = time.monotonic()
            app.state.player.get(1)
            assert time.monotonic() - started < 5
        assert {answer.result().status_code for answer in answers} == {200}
    # The answers are there a moment before the requests end.
    _wait_until(lambda: pool.checkedout() == 0)
