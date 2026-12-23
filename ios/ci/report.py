"""Shows the errors of a log at the commit on GitHub, where they can be read without a login."""

import re
import sys
from pathlib import Path


def main() -> None:
    log = Path(sys.argv[1]).read_text(errors="replace")
    root = str(Path(__file__).resolve().parents[2]) + "/"
    interesting = re.compile(
        r"error: |: error|✘|↳ |\*\* .* FAILED|Test Case .*(failed|passed)|Fatal error|crash|^MENU ", re.I
    )
    lines: list[str] = []
    for line in log.splitlines():
        line = line.replace(root, "").strip()
        if interesting.search(line) and not line.startswith("objc[") and line not in lines:
            lines.append(line[:400])
    text = "\n".join(lines[:120]) or "Nothing found in the log"
    print(text)
    kind = "error" if re.search(r"error|✘|failed", text) else "notice"
    # One annotation with everything: GitHub shows only ten per step.
    print(
        f"::{kind} title={Path(sys.argv[1]).stem}::" + text.replace("%", "%25").replace("\n", "%0A")[:60_000]
    )


if __name__ == "__main__":
    main()
