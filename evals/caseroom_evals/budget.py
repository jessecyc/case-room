"""Prices, and a spending cap that holds across runs.

Every paid call is written to evals/runs/ledger.jsonl. When the total reaches the cap, nothing new
is started.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

from .client import ROOT

RUNS = ROOT / "evals" / "runs"
LEDGER = RUNS / "ledger.jsonl"

# US$ per million tokens: input, output, 5-minute cache write, cache read. Checked 2026-12-09.
PRICES = {
    "claude-opus-5-5": (4.00, 20.00, 5.00, 0.20),
    "claude-sonnet-5-5": (2.00, 10.00, 2.50, 0.10),
    "claude-haiku-5-5": (0.10, 0.50, 0.125, 0.01),
    "claude-fable-5-2": (8.00, 40.00, 10.00, 0.20),
}


def cost_usd(model: str, usage: dict) -> float:
    price = next((p for name, p in PRICES.items() if model.startswith(name)), None)
    if price is None:
        raise KeyError(f"no price listed for {model}")
    tokens = [usage.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")]
    return sum(n * p for n, p in zip(tokens, price)) / 1_000_000


class BudgetExceeded(RuntimeError):
    pass


class Budget:
    def __init__(self, cap: float, ledger: Path = LEDGER):
        self.cap = cap
        self.ledger = ledger
        self.lock = threading.Lock()
        self.reserved = 0.0
        ledger.parent.mkdir(parents=True, exist_ok=True)

    def spent(self, kind: str | None = None) -> float:
        if not self.ledger.exists():
            return 0.0
        rows = [json.loads(line) for line in self.ledger.read_text(encoding="utf-8").splitlines() if line]
        return sum(r["usd"] for r in rows if kind in (None, r["kind"]))

    def record(self, kind: str, model: str, usage: dict, **info) -> float:
        usd = cost_usd(model, usage)
        row = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "kind": kind, "model": model, "usd": round(usd, 6), **info}
        with self.lock, open(self.ledger, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
        return usd

    def reserve(self, usd: float):
        """Claim room for a job before starting it, so parallel jobs cannot overshoot together."""
        with self.lock:
            spent = self.spent()
            if spent + self.reserved + usd > self.cap:
                raise BudgetExceeded(f"US${spent:.2f} spent and US${self.reserved:.2f} in progress; another US${usd:.2f} would pass the US${self.cap:.2f} cap")
            self.reserved += usd

    def release(self, usd: float):
        with self.lock:
            self.reserved = max(0.0, self.reserved - usd)
