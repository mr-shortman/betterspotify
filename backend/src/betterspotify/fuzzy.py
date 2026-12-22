"""Typo-tolerant matching for the search (SPEC §6.6): pure functions, no database.

`frontend/src/lib/fuzzy.ts` has the same rules for the filters of the library. Both sides run the cases of
`shared/search-cases.json`; change them together.

Costs count half typos: a wrong, missing, additional or swapped letter costs 2; a doubled letter and letters
that sound alike cost 1.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Iterable
from functools import lru_cache
from itertools import pairwise
from typing import NamedTuple

TYPO = 2
SLIP = 1
JOINED = 1
INSIDE = 1
FILLER = 2
MISSED = 6
# Hits this much further away than the best one are left out.
SPREAD = 2
CAREFUL_COST = TYPO
CAREFUL_LENGTH = 6
PREFIX_LENGTH = 5
INSIDE_LENGTH = 4

SOUND_PAIRS = frozenset(
    pair
    for letters in ("ck", "cq", "kq", "cs", "sz", "iy", "vw", "fv", "dt", "bp", "mn", "ae", "ei", "ou")
    for pair in (letters, letters[::-1])
)
FILLERS = frozenset(("and", "und", "the", "feat", "ft", "featuring", "official", "video", "audio", "lyrics"))
_LETTERS = str.maketrans({"ø": "o", "ł": "l", "đ": "d", "æ": "ae", "œ": "oe"})


def normalize_name(name: str) -> str:
    """NFKD, drop combining characters, casefold, every run of non-alphanumeric characters becomes a space."""
    decomposed = unicodedata.normalize("NFKD", name)
    without_marks = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    spaced = "".join(ch if ch.isalnum() else " " for ch in without_marks.casefold())
    return " ".join(spaced.split())


def levenshtein(a: str, b: str) -> int:
    """Edit distance between two strings: insertions, deletions, substitutions and adjacent swaps
    each cost one."""
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    two_rows_back: list[int] | None = None
    previous = list(range(len(b) + 1))
    for i, char_a in enumerate(a, 1):
        current = [i]
        for j, char_b in enumerate(b, 1):
            cost = 0 if char_a == char_b else 1
            value = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
            if two_rows_back is not None and i > 1 and j > 1 and char_a == b[j - 2] and a[i - 2] == char_b:
                value = min(value, two_rows_back[j - 2] + 1)
            current.append(value)
        two_rows_back = previous
        previous = current
    return previous[-1]


def fuzzy_threshold(normalized_query: str) -> int:
    """One typo up to 9 characters, two from 10."""
    return max(1, len(normalized_query) // 5)


def typo_cost(word: str, target: str, limit: int, prefix: bool) -> int | None:
    """Cost of the typos between a searched word and a word of the library, None above `limit`. With `prefix`
    the target may go on after the searched word."""
    if len(word) - len(target) > limit or (not prefix and len(target) - len(word) > limit):
        return None
    if len(set(word) - set(target)) > limit:
        return None
    if prefix:
        target = target[: len(word) + limit]
    two_rows_back: list[int] = []
    previous = [0]
    for j, char in enumerate(target):
        previous.append(previous[-1] + (SLIP if j > 0 and target[j - 1] == char else TYPO))
    for i, char_a in enumerate(word):
        removed = SLIP if i > 0 and word[i - 1] == char_a else TYPO
        current = [previous[0] + removed]
        for j, char_b in enumerate(target):
            if char_a == char_b:
                value = previous[j]
            else:
                value = previous[j] + (SLIP if char_a + char_b in SOUND_PAIRS else TYPO)
                if i > 0 and j > 0 and char_a == target[j - 1] and word[i - 1] == char_b:
                    value = min(value, two_rows_back[j - 1] + TYPO)
            added = SLIP if j > 0 and target[j - 1] == char_b else TYPO
            current.append(min(value, previous[j + 1] + removed, current[j] + added))
        if min(current) > limit and min(previous) > limit:
            return None
        two_rows_back = previous
        previous = current
    cost = min(previous) if prefix else previous[-1]
    return cost if cost <= limit else None


class _Field(NamedTuple):
    name: str
    compact: str
    words: tuple[str, ...]
    joined: tuple[str, ...]


def _words(normalized: str) -> list[str]:
    return normalized.translate(_LETTERS).replace("ph", "f").split()


@lru_cache(maxsize=50_000)
def _field(text: str) -> _Field:
    name = normalize_name(text)
    words = _words(name)
    joined = [first + second for first, second in pairwise(words)]
    if len(words) > 2 and all(len(word) == 1 for word in words):
        joined.append("".join(words))
    return _Field(name, "".join(words), tuple(words), tuple(joined))


def _digits(text: str) -> str:
    return "" if text.isalpha() else "".join(ch for ch in text if ch.isdigit())


def _best(costs: Iterable[int | None]) -> int | None:
    return min((cost for cost in costs if cost is not None), default=None)


def closest[T](scored: list[tuple[int, T]], limit: int) -> list[T]:
    """The best hits in their order, without those that are much further away than the first."""
    scored = sorted(scored, key=lambda pair: pair[0])
    return [item for score, item in scored[:limit] if score <= scored[0][0] + SPREAD]


class FuzzyQuery:
    """One search text, compared with many entries. `careful` is for searches that already have exact hits:
    only longer words may have a typo, and only one."""

    def __init__(self, text: str, careful: bool = False) -> None:
        self._name = normalize_name(text)
        self._words = _words(self._name)
        self._compact = "".join(self._words)
        self._careful = careful
        self._fillers = FILLERS if any(word not in FILLERS for word in self._words) else frozenset[str]()
        self._costs: dict[tuple[str, str], int | None] = {}
        self._field_costs: dict[str, tuple[int | None, list[int | None]]] = {}
        self.enabled = len(self._compact) >= 3

    def score(self, *texts: str | None) -> int | None:
        """How far an entry with these texts is from the search, 0 is best; None when it does not match."""
        if not self.enabled:
            return None
        given = [text for text in texts if text]
        compared = [self._compare(text) for text in given]
        found = [whole for whole, _ in compared if whole is not None]
        by_words = self._by_words(
            [_field(text) for text in given],
            [_best(costs) for costs in zip(*(c for _, c in compared), strict=True)],
        )
        if by_words is not None:
            found.append(by_words)
        if not found or (self._careful and min(found) > CAREFUL_COST):
            return None
        return min(found)

    def touches(self, text: str) -> bool:
        """True when at least one searched word is in this text."""
        whole, costs = self._compare(text)
        return whole is not None or any(
            cost is not None and word not in self._fillers
            for word, cost in zip(self._words, costs, strict=True)
        )

    def _compare(self, text: str) -> tuple[int | None, list[int | None]]:
        """Costs of the whole search and of each word in one text, kept for the next track of the album."""
        known = self._field_costs.get(text)
        if known is None:
            field = _field(text)
            known = self._whole(field), [self._word(word, field) for word in self._words]
            self._field_costs[text] = known
        return known

    def _whole(self, field: _Field) -> int | None:
        """The whole search against the whole text; also finds `Kid B` and `r.e.m`."""
        if self._compact == field.compact:
            return 0 if self._name == field.name else JOINED
        if self._careful and len(self._name) < CAREFUL_LENGTH:
            return None
        threshold = fuzzy_threshold(self._name)
        if abs(len(self._name) - len(field.name)) > threshold or _digits(self._name) != _digits(field.name):
            return None
        if len(set(self._name) - set(field.name)) > threshold:
            return None
        distance = levenshtein(self._name, field.name)
        return distance * TYPO if distance <= threshold else None

    def _by_words(self, fields: list[_Field], costs: list[int | None]) -> int | None:
        """Every searched word has to be somewhere in the texts; from three words on one may be missing."""
        total = matched = missed = position = 0
        while position < len(costs):
            word, cost = self._words[position], costs[position]
            if position + 1 < len(costs) and (cost is None or costs[position + 1] is None):
                pair = word + self._words[position + 1]
                if any(target.startswith(pair) for field in fields for target in field.words):
                    total += JOINED
                    matched += 2
                    position += 2
                    continue
            if cost is not None:
                total += cost
                matched += word not in self._fillers
            elif word in self._fillers:
                total += FILLER
            else:
                total += MISSED
                missed += 1
            position += 1
        if matched == 0 or missed > 1 or (missed == 1 and matched < 2):
            return None
        return total

    def _word(self, word: str, field: _Field) -> int | None:
        best = _best(self._cost(word, target) for target in field.words)
        if best is not None and best <= JOINED:
            return best
        if len(word) >= (CAREFUL_LENGTH if self._careful else INSIDE_LENGTH) and any(
            word in target for target in field.words
        ):
            return INSIDE
        joined = _best(self._cost(word, target) for target in field.joined)
        return best if joined is None else _best((best, joined + JOINED))

    def _cost(self, word: str, target: str) -> int | None:
        if target.startswith(word):
            return 0
        key = (word, target)
        if key not in self._costs:
            limit = self._limit(word)
            typos = limit > 0 and _digits(target).startswith(_digits(word))
            self._costs[key] = typo_cost(word, target, limit, len(word) >= PREFIX_LENGTH) if typos else None
        return self._costs[key]

    def _limit(self, word: str) -> int:
        """The cost a word may have. Numbers and very short words have to be right."""
        length = len(word)
        if length <= 2 or word.isdigit() or (self._careful and length < CAREFUL_LENGTH):
            return 0
        if length == 3:
            return TYPO if len(self._words) > 1 else SLIP
        if length <= 6:
            return TYPO
        return TYPO + SLIP if length <= 9 else 2 * TYPO
