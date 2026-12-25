#!/usr/bin/env python3
"""Makes `backend/src/homejam/mood_axes.json`: the directions from happy to sad and from calm to hard among the
fingerprints that listen. Only needed again when that model in `sound.MODELS` changes.

Usage: cd backend && uv run ../scripts/mood-axes.py <data/models>"""

import base64
import json
import os
import sys
from pathlib import Path

# onnxruntime reports to Microsoft unless this is there before it is loaded.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

import numpy as np
import onnxruntime
from tokenizers import Tokenizer

from homejam import mood
from homejam.sound import MODEL_FILES, MODELS

# What the end of an axis sounds like, and what the beginning does.
TEXTS = {
    "sadness": (
        [
            "sad melancholic song",
            "a melancholic, emotional, longing electronic track",
            "traurige melancholische Musik",
            "dark sorrowful minor key music",
        ],
        [
            "happy cheerful party song",
            "euphoric fun party track",
            "fröhliche Partymusik zum Feiern",
            "funny upbeat festival anthem",
        ],
    ),
    "energy": (
        [
            "high energy, fast, hard driving beat",
            "aggressive hard techno with distorted kick",
            "laute harte schnelle Musik",
            "intense, heavy, powerful track",
        ],
        [
            "calm, slow, quiet",
            "soft gentle acoustic ballad",
            "ruhige leise langsame Musik",
            "relaxed, tender, minimal track",
        ],
    ),
}


def main() -> None:
    model = next(model for model in MODELS if model.kind == "sound")
    onnx, tokenizer_file = (Path(sys.argv[1]) / model.key / name for name in MODEL_FILES)
    session = onnxruntime.InferenceSession(str(onnx), providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(str(tokenizer_file))

    def mean(texts):
        vectors = []
        for text in texts:
            ids = np.array([tokenizer.encode(model.prompt + text).ids], dtype=np.int64)
            vector = session.run(["vector"], {"ids": ids})[0][0]
            vectors.append(vector / np.linalg.norm(vector))
        return np.mean(vectors, axis=0)

    axes = {"model": model.key}
    for name, (end, beginning) in TEXTS.items():
        axis = mean(end) - mean(beginning)
        axes[name] = base64.b64encode((axis / np.linalg.norm(axis)).astype("<f4").tobytes()).decode()
    mood.AXES_FILE.write_text(json.dumps(axes, indent=2) + "\n")


if __name__ == "__main__":
    main()
