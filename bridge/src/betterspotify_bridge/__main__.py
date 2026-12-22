"""Entry point: `python -m betterspotify_bridge`."""

import asyncio
import logging
import signal
import sys

from betterspotify_bridge.audio import AudioServer
from betterspotify_bridge.bridge import Bridge
from betterspotify_bridge.config import Config, ConfigError, load_config
from betterspotify_bridge.discovery import discover
from betterspotify_bridge.outputs.local import LocalOutput
from betterspotify_bridge.outputs.snapcast import Snapserver

logger = logging.getLogger("betterspotify_bridge")


async def run(config: Config) -> None:
    audio = AudioServer(config.server_url, config.token, config.http_port, config.lan_ip)
    audio.start()
    bridge = Bridge(config, audio)
    if config.local_output is not None:
        bridge.add(LocalOutput(config.local_name, config.local_output))
    snapserver = None
    if config.snapserver is not None:
        snapserver = Snapserver(*config.snapserver, config.snapserver_buffer_ms)
    if snapserver is not None:
        snapserver.start()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for name in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(name, stop.set)
    tasks = [asyncio.create_task(bridge.run()), asyncio.create_task(discover(bridge, snapserver))]
    waiting = asyncio.create_task(stop.wait())
    done, _ = await asyncio.wait([*tasks, waiting], return_when=asyncio.FIRST_COMPLETED)
    for task in tasks:
        task.cancel()
    results = await asyncio.gather(*tasks, return_exceptions=True)
    if snapserver is not None:
        # After the outputs, which remove their streams.
        await snapserver.close()
    audio.close()
    if waiting not in done:
        waiting.cancel()
        raise next(result for result in results if isinstance(result, Exception))


def main() -> None:
    try:
        config = load_config()
    except ConfigError as error:
        sys.exit(str(error))
    logging.basicConfig(level=config.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # Logs every request, and the libraries every packet.
    for name in ("httpx", "pychromecast", "soco", "async_upnp_client"):
        logging.getLogger(name).setLevel(logging.WARNING)
    try:
        asyncio.run(run(config))
    except OSError as error:
        sys.exit(f"The bridge could not start: {error}")


if __name__ == "__main__":
    main()
