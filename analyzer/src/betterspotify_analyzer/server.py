"""The server, as the analyzer sees it. The analyzer always calls; nobody can reach it from outside."""

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

from betterspotify_analyzer.models import Result


class Refused(Exception):
    """The server does not know the token, or it is another version. Trying again does not help soon."""


class SongGone(Exception):
    """Deleted, cut or no longer allowed since the server handed it out."""


class ResultRefused(Exception):
    """The server did not accept what the model computed."""


@dataclass(frozen=True)
class Work:
    audio_ids: list[str]
    remaining: int


class Server:
    def __init__(self, url: str, token: str, transport: httpx.BaseTransport | None = None) -> None:
        self._http = httpx.Client(
            base_url=f"{url}/api/analyzer",
            headers={"Authorization": f"Bearer {token}"},
            timeout=httpx.Timeout(60, connect=15),
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def _check(self, response: httpx.Response) -> httpx.Response:
        if response.status_code == 401:
            raise Refused("The server does not know this ANALYZER_TOKEN. Was the analyzer removed?")
        if response.status_code == 409:
            raise Refused("The server uses other models. Update the analyzer or the server.")
        if response.status_code == 404:
            raise SongGone
        if response.status_code == 422:
            raise ResultRefused("The server did not accept the result")
        return response.raise_for_status()

    def models(self) -> list[dict[str, Any]]:
        try:
            models: list[dict[str, Any]] = self._check(self._http.get("/models")).json()
        except SongGone:
            raise Refused("This server does not know analyzers yet. Update it.") from None
        return models

    def work(self, model: str, limit: int) -> Work:
        answer = self._check(self._http.post("/work", json={"model": model, "limit": limit})).json()
        return Work(answer["audio_ids"], answer["remaining"])

    def load(self, audio_id: str, target: Path) -> None:
        with self._http.stream("GET", f"/audio/{audio_id}") as response, target.open("wb") as file:
            self._check(response)
            for chunk in response.iter_bytes():
                file.write(chunk)

    def store(self, audio_id: str, model: str, result: Result) -> None:
        body = {
            "audio_id": audio_id,
            "model": model,
            "vector": result.vector.tolist(),
            "description": result.description,
        }
        self._check(self._http.post("/results", json=body))

    def failed(self, audio_id: str, model: str) -> None:
        self._check(self._http.post("/failures", json={"audio_id": audio_id, "model": model}))

    def upload(self, model: str, file: Path) -> None:
        with file.open("rb") as data:
            digest = hashlib.file_digest(data, "sha256").hexdigest()
            data.seek(0)
            self._check(
                self._http.put(
                    f"/models/{model}/{file.name}",
                    params={"sha256": digest},
                    content=data,
                    headers={"Content-Length": str(file.stat().st_size)},
                    timeout=httpx.Timeout(60, read=600, write=600),
                )
            )
