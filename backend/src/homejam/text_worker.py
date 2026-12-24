"""`python -m homejam.text_worker <models as JSON>`: the process behind `text_encoder.py`. It reads one
JSON object with a text and the keys of the models per line and answers with one line of vectors. It never
writes a text anywhere."""

import base64
import json
import os
import sys
from typing import Any

import numpy as np

# The music comes first: at most two cores, and only when nobody else wants them.
THREADS = 2
NICE = 15
MAX_TOKENS = 256
# Of a description of a song. The analyzer writes up to 260.
MAX_DOCUMENT_TOKENS = 1024


def load(model: dict[str, Any]) -> tuple[Any, Any]:
    import onnxruntime
    from tokenizers import Tokenizer

    onnx_file, tokenizer_file = model["files"]
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = THREADS
    options.enable_cpu_mem_arena = False
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    session = onnxruntime.InferenceSession(onnx_file, options, providers=["CPUExecutionProvider"])
    tokenizer = Tokenizer.from_file(tokenizer_file)
    return session, tokenizer


def main() -> None:
    os.nice(NICE)
    models = [(model, *load(model)) for model in json.loads(sys.argv[1])]
    for line in sys.stdin:
        request = json.loads(line)
        document = request.get("document", False)
        vectors = {}
        for model, session, tokenizer in models:
            if model["key"] not in request["models"]:
                continue
            tokenizer.enable_truncation(MAX_DOCUMENT_TOKENS if document else MAX_TOKENS)
            text = request["text"] if document else model["prompt"] + request["text"]
            ids = np.array([tokenizer.encode(text).ids], dtype=np.int64)
            vector = session.run(["vector"], {"ids": ids})[0][0].astype("<f4")
            vectors[model["key"]] = base64.b64encode((vector / np.linalg.norm(vector)).tobytes()).decode()
        print(json.dumps({"vectors": vectors}), flush=True)


if __name__ == "__main__":
    main()
