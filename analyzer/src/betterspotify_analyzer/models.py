"""What the analyzer can compute. The keys are the same as in `backend/src/betterspotify/sound.py`: another
model, or another way to use one, needs a new key there and here."""

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
import numpy.typing as npt

SOUND = "muq-mulan-large-1"
WORDS = "moss-music-8b-qwen3-embedding-0.6b-1"

Vector = npt.NDArray[np.float32]


@dataclass(frozen=True)
class Result:
    vector: Vector
    description: str | None = None


class NotEnoughMemory(Exception):
    """The graphics card is full, usually because of another program. The song is not to blame."""


class Listener(Protocol):
    """A loaded model."""

    def listen(self, path: Path) -> Result: ...

    def close(self) -> None: ...


class Models(Protocol):
    """Loads models; the real ones are in `torch_models.py`, tests bring their own."""

    @property
    def keys(self) -> tuple[str, ...]:
        """In this order: a model that is quick comes first, so that the search soon knows every song."""

    def load(self, key: str) -> Listener: ...

    def make_text_half(self, key: str, folder: Path) -> list[Path]:
        """The files with which the server turns a search text into a vector."""
