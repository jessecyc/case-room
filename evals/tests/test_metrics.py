import pytest
from caseroom_evals import metrics as m


def test_wilson_is_wide_for_few_cases_and_never_leaves_0_to_1():
    lo, hi = m.wilson(3, 3)
    assert lo == pytest.approx(0.4385, abs=1e-3) and hi == pytest.approx(1)
    assert m.wilson(0, 0) == (0, 1)
    lo, hi = m.wilson(50, 100)
    assert (lo, hi) == (pytest.approx(0.404, abs=1e-3), pytest.approx(0.596, abs=1e-3))


def test_percentile_interpolates():
    assert m.percentile([1, 2, 3, 4], 0.5) == 2.5
    assert m.percentile([5], 0.95) == 5


def test_stdev():
    assert m.stdev([2, 4, 4, 4, 5, 5, 7, 9]) == pytest.approx(2.138, abs=1e-3)
    assert m.stdev([3]) == 0


def test_spearman_with_ties():
    assert m.spearman([1, 2, 3], [10, 20, 30]) == pytest.approx(1)
    assert m.spearman([1, 2, 3], [3, 2, 1]) == pytest.approx(-1)
    assert m.spearman([1, 2, 2, 3], [1, 2, 3, 4]) == pytest.approx(0.9487, abs=1e-3)
    assert m.spearman([1, 1], [1, 2]) is None


def test_weighted_kappa():
    assert m.weighted_kappa([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]) == 1
    assert m.weighted_kappa([1, 5], [5, 1]) == -1
    # a constant rater agrees only by chance
    assert m.weighted_kappa([1, 2, 3, 4, 5], [3, 3, 3, 3, 3]) == pytest.approx(0)
    # 1.5 rounds up to 2, as people do, rather than to the nearest even number
    assert m.weighted_kappa([1.5, 4], [2, 4]) == 1


def test_ordering_counts_a_tie_as_wrong():
    levels = ("strong", "medium", "weak")
    assert m.ordering({"a": {"strong": 4, "medium": 3, "weak": 2}}, levels) == (3, 3)
    assert m.ordering({"a": {"strong": 3, "medium": 3, "weak": 2}}, levels) == (2, 3)
    assert m.ordering({"a": {"strong": 4, "weak": 2}, "b": {"strong": 1, "weak": 2}}, levels) == (1, 2)
