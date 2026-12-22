"""Typo-tolerant matching (SPEC §6.6): the shared cases and the order of the hits."""

import json
from pathlib import Path
from typing import Any

import pytest

from betterspotify.fuzzy import FuzzyQuery, closest, typo_cost

CASES: list[dict[str, Any]] = json.loads(
    (Path(__file__).parents[2] / "shared" / "search-cases.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CASES, ids=[f"{case['query']}-{case['texts'][0]}" for case in CASES])
def test_shared_cases(case: dict[str, Any]) -> None:
    score = FuzzyQuery(case["query"], case.get("careful", False)).score(*case["texts"])
    assert (score is not None) is case["matches"]


def test_typo_cost() -> None:
    assert typo_cost("queen", "queen", 2, prefix=False) == 0
    assert typo_cost("quen", "queen", 2, prefix=False) == 1
    assert typo_cost("kueen", "queen", 2, prefix=False) == 1
    assert typo_cost("qeuen", "queen", 2, prefix=False) == 2
    assert typo_cost("quxxn", "queen", 2, prefix=False) is None
    assert typo_cost("radoi", "radiohead", 2, prefix=True) == 2
    assert typo_cost("radoi", "radiohead", 2, prefix=False) is None


def test_fewer_typos_score_better() -> None:
    query = FuzzyQuery("radoihead")
    exact, near = query.score("Radoihead"), query.score("Radiohead")
    assert exact is not None and near is not None
    assert exact < near


def test_touches_needs_a_searched_word() -> None:
    query = FuzzyQuery("daft punk discovry")
    assert query.touches("Discovery")
    assert not query.touches("Homework")


def test_closest_leaves_out_far_hits() -> None:
    assert closest([(6, "far"), (2, "near"), (0, "best")], 10) == ["best", "near"]
    assert closest([(6, "far"), (2, "near"), (0, "best")], 1) == ["best"]
    assert closest([(6, "only")], 10) == ["only"]
    assert closest([], 10) == []
