"""Entry point: `python -m betterspotify_analyzer`."""

import logging
import os
import signal
import sys
import threading
import time
import warnings

from betterspotify_analyzer.analyzer import Analyzer, delete_leftovers
from betterspotify_analyzer.config import ConfigError, load_config
from betterspotify_analyzer.server import Server

NICE = 15


def main() -> None:
    try:
        config = load_config()
    except ConfigError as error:
        sys.exit(str(error))
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # They log every request, and every single step of the export.
    for name in ("httpx", "onnxruntime"):
        logging.getLogger(name).setLevel(logging.WARNING)
    os.nice(NICE)
    # Read by the libraries when they are loaded, so this comes before the import below.
    os.environ["OMP_NUM_THREADS"] = str(config.threads)
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    # Both report to their makers otherwise.
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
    # bitsandbytes would compile a few functions, which needs gcc and is not faster here.
    os.environ.setdefault("TORCHDYNAMO_DISABLE", "1")
    # Advice for the authors of the libraries.
    warnings.filterwarnings("ignore", module="triton")
    warnings.filterwarnings("ignore", category=FutureWarning)
    try:
        from betterspotify_analyzer.torch_models import TorchModels
    except ImportError as error:
        sys.exit(f"The models are not installed ({error}). Run: uv sync --extra models")

    delete_leftovers()
    stop = threading.Event()
    asked_at = 0.0

    def end(_signal: int, _frame: object) -> None:
        nonlocal asked_at
        if stop.is_set():
            # The second Ctrl+C does not wait for the song. `uv run` passes a single one on twice.
            if time.monotonic() - asked_at > 1:
                os._exit(130)
            return
        asked_at = time.monotonic()
        logging.getLogger("betterspotify_analyzer").info("Ending after this song")
        stop.set()

    for wanted in (signal.SIGINT, signal.SIGTERM):
        signal.signal(wanted, end)
    server = Server(config.server_url, config.token)
    try:
        Analyzer(server, TorchModels(config), stop).run()
    finally:
        server.close()


if __name__ == "__main__":
    main()
