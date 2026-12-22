"""Takes the pictures out of a test result: `screenshots.py RESULT.xcresult FOLDER`. Runs on macOS."""

import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> None:
    result, folder = sys.argv[1], Path(sys.argv[2])
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temp:
        subprocess.run(
            ["xcrun", "xcresulttool", "export", "attachments", "--path", result, "--output-path", temp],
            check=True,
        )
        # Pictures of an earlier run must not look like results of this one.
        for old in folder.glob("*.jpg"):
            old.unlink()
        for test in json.loads((Path(temp) / "manifest.json").read_text()):
            for attachment in test["attachments"]:
                # "02-player_0_<uuid>.png"
                name = re.match(r"(\d\d-[a-z-]+)_", attachment.get("suggestedHumanReadableName", ""))
                if name:
                    subprocess.run(
                        [
                            "sips",
                            "-s",
                            "format",
                            "jpeg",
                            "-s",
                            "formatOptions",
                            "70",
                            "--resampleWidth",
                            "480",
                            str(Path(temp) / attachment["exportedFileName"]),
                            "--out",
                            str(folder / f"{name[1]}.jpg"),
                        ],
                        check=True,
                        stdout=subprocess.DEVNULL,
                    )


if __name__ == "__main__":
    main()
