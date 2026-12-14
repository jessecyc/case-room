"""The statistics. Small enough to read, so the numbers in the results can be trusted."""

from __future__ import annotations

import math
from collections.abc import Sequence
from itertools import combinations


def wilson(passed: int, total: int, z: float = 1.96) -> tuple[float, float]:
    """95% confidence interval for a pass rate; honest even for a handful of cases."""
    if total == 0:
        return 0.0, 1.0
    p = passed / total
    d = 1 + z * z / total
    mid = (p + z * z / (2 * total)) / d
    half = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / d
    return max(0.0, mid - half), min(1.0, mid + half)


def mean(xs: Sequence[float]) -> float:
    return sum(xs) / len(xs)


def stdev(xs: Sequence[float]) -> float:
    if len(xs) < 2:
        return 0.0
    m = mean(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def percentile(xs: Sequence[float], q: float) -> float:
    s = sorted(xs)
    pos = (len(s) - 1) * q
    lo, hi = math.floor(pos), math.ceil(pos)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


def ranks(xs: Sequence[float]) -> list[float]:
    """Ranks from 1, with ties sharing the average rank."""
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    out = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for k in range(i, j + 1):
            out[order[k]] = (i + j) / 2 + 1
        i = j + 1
    return out


def spearman(a: Sequence[float], b: Sequence[float]) -> float | None:
    """Do two sets of scores put people in the same order? 1 = exactly, 0 = unrelated, -1 = reversed."""
    x, y = ranks(a), ranks(b)
    mx, my = mean(x), mean(y)
    top = sum((i - mx) * (j - my) for i, j in zip(x, y))
    bottom = math.sqrt(sum((i - mx) ** 2 for i in x) * sum((j - my) ** 2 for j in y))
    return top / bottom if bottom else None


def weighted_kappa(a: Sequence[float], b: Sequence[float], low: int = 1, high: int = 5) -> float | None:
    """Quadratic weighted kappa on whole scores: agreement beyond chance, where being 2 points apart
    counts four times as much as 1 point. Over 0.6 is usually called substantial."""
    half_up = lambda x: min(high, max(low, math.floor(x + 0.5)))  # noqa: E731
    x, y = [half_up(v) for v in a], [half_up(v) for v in b]
    n, size = len(x), high - low + 1
    weight = lambda i, j: ((i - j) / (size - 1)) ** 2  # noqa: E731
    observed = sum(weight(i, j) for i, j in zip(x, y)) / n
    expected = sum(weight(i, j) for i in x for j in y) / (n * n)
    return 1 - observed / expected if expected else None


def ordering(groups: dict[str, dict[str, float]], levels: Sequence[str]) -> tuple[int, int]:
    """Of all pairs of ability levels on the same case, how many are scored in the right order.

    `groups` maps case -> level -> score; `levels` lists the levels from best to worst. A tie counts
    as wrong: the report failed to tell the two apart.
    """
    right = total = 0
    for scores in groups.values():
        present = [lv for lv in levels if lv in scores]
        for better, worse in combinations(present, 2):
            total += 1
            right += scores[better] > scores[worse]
    return right, total
