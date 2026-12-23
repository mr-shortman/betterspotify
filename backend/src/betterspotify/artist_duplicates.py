"""Artists that are probably the same: one typo apart, or written in other words (`Run-DMC`, `Run-D.M.C.`).

Nothing is merged by itself, because different artists can have similar names. The user decides, and a pair
that is not the same is remembered for everybody."""

from collections.abc import Iterable, Sequence
from itertools import combinations

from sqlalchemy import select
from sqlalchemy.orm import Session

from betterspotify.fuzzy import levenshtein, normalize_name
from betterspotify.models import Artist, DistinctArtists

# Shorter names are too often one letter away from another one.
TYPO_LENGTH = 5
_FILLERS = frozenset(("the", "and", "und"))


def _words(name: str) -> list[str]:
    words = normalize_name(name).split()
    return [word for word in words if word not in _FILLERS] or words


def _shortened(text: str) -> set[str]:
    """The text and every text with one character less. Two texts with one typo between them share one."""
    return {text} | {text[:index] + text[index + 1 :] for index in range(len(text))}


def _is_typo(a: str, b: str) -> bool:
    """`Luvre47` and `Luvre48` are no typo: numbers are written on purpose."""
    digits = ["".join(char for char in text if char.isdigit()) for text in (a, b)]
    return min(len(a), len(b)) >= TYPO_LENGTH and digits[0] == digits[1] and levenshtein(a, b) <= 1


def similar_pairs(names: Iterable[tuple[int, str]]) -> set[tuple[int, int]]:
    """Pairs of ids, the smaller one first."""
    compact: dict[int, str] = {}
    by_words: dict[str, list[int]] = {}
    by_shortened: dict[str, list[int]] = {}
    for artist_id, name in names:
        words = _words(name)
        if not words:
            continue
        compact[artist_id] = "".join(words)
        by_words.setdefault(" ".join(sorted(words)), []).append(artist_id)
        for key in _shortened(compact[artist_id]):
            by_shortened.setdefault(key, []).append(artist_id)

    pairs = {pair for ids in by_words.values() for pair in combinations(sorted(ids), 2)}
    for ids in by_shortened.values():
        for first, second in combinations(sorted(ids), 2):
            a, b = compact[first], compact[second]
            if (first, second) not in pairs and (a == b or _is_typo(a, b)):
                pairs.add((first, second))
    return pairs


def find_duplicates(db: Session, artists: Sequence[Artist]) -> list[tuple[Artist, Artist]]:
    """In the order of the names, without the pairs that somebody called distinct."""
    by_id = {artist.id: artist for artist in artists}
    pairs = similar_pairs((artist.id, artist.name) for artist in artists)
    if pairs:
        pairs -= {
            (first, second)
            for first, second in db.execute(select(DistinctArtists.first_id, DistinctArtists.second_id))
        }
    found = [(by_id[first], by_id[second]) for first, second in pairs]
    return sorted(found, key=lambda pair: (pair[0].name.casefold(), pair[0].id, pair[1].id))


def mark_distinct(db: Session, artist_id: int, other_id: int) -> None:
    """Does not commit."""
    first, second = sorted((artist_id, other_id))
    if db.get(DistinctArtists, (first, second)) is None:
        db.add(DistinctArtists(first_id=first, second_id=second))
