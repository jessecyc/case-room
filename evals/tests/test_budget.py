import pytest
from caseroom_evals.budget import Budget, BudgetExceeded, cost_usd

USAGE = {"input_tokens": 1_000_000, "output_tokens": 100_000, "cache_read_input_tokens": 1_000_000, "cache_creation_input_tokens": 0}


def test_cost_uses_cache_prices():
    assert cost_usd("claude-opus-5-5", USAGE) == pytest.approx(4 + 2 + 0.2)


def test_unknown_models_are_not_silently_free():
    with pytest.raises(KeyError):
        cost_usd("claude-mystery-9", USAGE)


def test_the_cap_counts_money_spent_and_work_in_progress(tmp_path):
    b = Budget(10, tmp_path / "ledger.jsonl")
    b.record("interviewer", "claude-opus-5-5", USAGE)  # 6.2
    b.reserve(2)
    with pytest.raises(BudgetExceeded):
        b.reserve(2)
    b.release(2)
    b.reserve(2)


def test_spending_is_remembered_between_runs(tmp_path):
    path = tmp_path / "ledger.jsonl"
    Budget(10, path).record("judge", "claude-opus-5-5", USAGE)
    assert Budget(10, path).spent() == pytest.approx(6.2)
    assert Budget(10, path).spent("interviewer") == 0
