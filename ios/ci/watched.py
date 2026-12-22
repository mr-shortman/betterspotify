"""Shows what `watch_app.sh` saw at the commit on GitHub."""

import sys
from pathlib import Path


def main() -> None:
    log = Path(sys.argv[1])
    if not log.exists():
        return
    lines = log.read_text().splitlines()
    text = "\n".join(lines[:: max(1, len(lines) // 60)])
    for sample in sorted(log.parent.glob(log.name + ".*")):
        # The main thread comes first; deep and rare branches do not matter.
        graph = sample.read_text(errors="replace").partition("Call graph:")[2].splitlines()
        text += f"\n\n{sample.name}\n" + "\n".join(line[:200] for line in graph[:110])
    print(text)
    print("::notice title=app::" + text.replace("%", "%25").replace("\n", "%0A")[:60_000])


if __name__ == "__main__":
    main()
