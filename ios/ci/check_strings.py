"""Finds texts of the iOS app without a German translation, and translations nobody uses."""

import json
import re
import sys
from pathlib import Path

APP = Path(__file__).resolve().parents[1] / "App"
CALLS = (
    r"Text|Button|Label|Section|Toggle|Picker|TextField|SecureField|Tab|Menu|Link|LabeledContent|ContentUnavailableView|"
    r"String\(localized:|\.navigationTitle|\.confirmationDialog|\.accessibilityLabel|\.accessibilityHint|ResultHead|shelf|section|link|field|offer|head|\.alert"
)
STRING = r'"((?:[^"\\]|\\\((?:[^()]|\([^()]*\))*\)|\\.)*)"'
PATTERNS = [
    rf"(?:{CALLS})\(?\s*{STRING}",
    rf"(?:second|success|prompt|note|action|addedTitle|description: Text\(|title): ?{STRING}",
    # Both sides of a condition, the second line of an offer and of a device.
    rf"(?:\?|:) {STRING}(?=\s*(?:[:),}}]|case ))",
    rf'offer\("[^"]*", {STRING}',
    rf"return {STRING}",
    rf"LocalizedStringKey = {STRING}",
]


def normal(text: str) -> str:
    text = re.sub(r"\\\((?:[^()]|\([^()]*\))*\)", "%", text)
    return re.sub(r"%(?:\d+\$)?(?:lld|@)", "%", text)


def used() -> set[str]:
    found: set[str] = set()
    for file in APP.rglob("*.swift"):
        source = re.sub(r"^\s*///?.*$", "", file.read_text(), flags=re.M)
        source = re.sub(rf"verbatim: *{STRING}", "", source)
        for pattern in PATTERNS:
            found |= {normal(match) for match in re.findall(pattern, source)}
    # Symbols, ids and formats have no capital letter at the start, names of fonts have a hyphen. The name of the app stays.
    return {
        text
        for text in found - {"Instrument Sans", "Homejam, %"}
        if re.match(r"(?!\w+-\w+$|[A-Z]+$)([A-Z][A-Za-z ]|“|% \(?[a-z])", text)
    }


def main() -> None:
    strings = json.loads((APP / "Resources/Localizable.xcstrings").read_text())["strings"]
    known = {normal(key) for key in strings}
    missing = sorted(used() - known)
    unused = sorted(known - used())
    for text in missing:
        print(f"no translation: {text}")
    for text in unused:
        print(f"not used: {text}")
    sys.exit(1 if missing or unused else 0)


if __name__ == "__main__":
    main()
