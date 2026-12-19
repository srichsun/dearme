import os

os.environ.setdefault("TARGET_PROJECT", "test")

from main import over_budget  # noqa: E402


def test_over_budget_when_cost_reaches_budget():
    assert over_budget({"costAmount": 320, "budgetAmount": 320})


def test_under_budget():
    assert not over_budget({"costAmount": 10, "budgetAmount": 320})


def test_missing_budget_never_triggers():
    assert not over_budget({"costAmount": 999})
