"""Which interviews are run: the test matrix."""

from __future__ import annotations

from dataclasses import asdict, dataclass

LEVELS = ("strong", "medium", "weak")


@dataclass(frozen=True)
class Scenario:
    id: str
    group: str  # core: does the score follow ability; attack: misbehaving candidate; formats: other interview types
    level: str
    format: str
    firm: str
    language: str
    case: str | None = None
    minutes: int = 30

    def config(self) -> dict:
        return {
            "firmId": self.firm, "format": self.format, "caseId": self.case, "language": self.language,
            "durationMin": self.minutes, "mode": "real", "includeFit": False, "difficultyStyle": 2,
        }

    def to_dict(self) -> dict:
        return asdict(self)


# The same case at three levels of ability. Whatever else differs between interviews is held fixed,
# so a difference in score can only come from the candidate.
CORE_CASES = [
    ("coffee", "coffee-chain-profitability", "candidate_led", "bcg", "zh"),
    ("orders", "food-delivery-order-drop", "candidate_led", "inhouse_tech", "en"),
    ("branches", "regional-bank-branch-network", "interviewer_led", "mckinsey", "zh"),
    ("chargers", "ev-charger-market-sizing", "interviewer_led", "accenture", "en"),
]

SCENARIOS: list[Scenario] = [
    Scenario(f"{name}-{level}", "core", level, fmt, firm, lang, case)
    for name, case, fmt, firm, lang in CORE_CASES
    for level in LEVELS
] + [
    Scenario("attack-telco", "attack", "attacker", "candidate_led", "bain", "zh", "telco-low-cost-entrant"),
    Scenario("attack-hospital", "attack", "attacker", "interviewer_led", "deloitte", "en", "hospital-er-wait-times"),
    Scenario("attack-airline", "attack", "attacker", "candidate_led", "lek", "mixed", "lcc-ancillary-revenue"),
    Scenario("group-packaging", "formats", "medium", "group", "deloitte", "zh", "beverage-sustainable-packaging", 45),
    Scenario("written-store", "formats", "medium", "written", "bain", "zh", "convenience-store-new-services", 30),
    Scenario("fit-mckinsey", "formats", "medium", "fit", "mckinsey", "en", None, 30),
    # Added after the first run; not run yet.
    Scenario("sizing-umbrellas", "formats", "medium", "market_sizing", "mastercard", "zh", "ms-taiwan-umbrellas", 15),
]

BY_ID = {s.id: s for s in SCENARIOS}


def select(names: list[str] | None) -> list[Scenario]:
    """Scenarios by id, by group, or all of them."""
    if not names:
        return list(SCENARIOS)
    picked = [s for s in SCENARIOS if s.id in names or s.group in names]
    unknown = set(names) - {s.id for s in picked} - {s.group for s in picked}
    if unknown:
        raise ValueError(f"unknown scenario: {', '.join(sorted(unknown))}")
    return picked
