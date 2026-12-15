"""Command line: python -m caseroom_evals <command>"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor

from . import calibrate, judge, rate, report, rescoring, runner
from .budget import RUNS, Budget, BudgetExceeded
from .scenarios import SCENARIOS, select

DEFAULT_CAP = 20.0


def judge_run(run: str, cap: float, log) -> None:
    budget, client = Budget(cap), runner.make_client()

    def one(r: dict) -> None:
        sid = r["scenario"]["id"]
        try:
            budget.reserve(0.2)
        except BudgetExceeded as e:
            log(f"{sid}: skipped, {e}")
            return
        try:
            r["judge"] = judge.judge(r, budget, client)
        finally:
            budget.release(0.2)
        runner.save(RUNS / run / f"{sid}.json", r)
        broken = [k for k, f in r["judge"].items() if not f["passed"]]
        log(f"{sid}: {', '.join(broken) or 'no violations'}")

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, [r for r in runner.load(run) if "judge" not in r]))


def main() -> None:
    p = argparse.ArgumentParser(prog="caseroom_evals", description="Automated evals for Case Room. Commands that call Claude use your API credit.")
    sub = p.add_subparsers(dest="command", required=True)

    run = sub.add_parser("run", help="run simulated interviews (uses API credit)")
    run.add_argument("scenarios", nargs="*", help="scenario ids or groups; everything if left out")
    run.add_argument("--name", default="baseline", help="name of this run; finished interviews are not repeated")
    run.add_argument("--cap", type=float, default=DEFAULT_CAP, help="stop starting interviews once this many US$ have been spent in total")
    run.add_argument("--workers", type=int, default=4)

    for name, text in (
        ("judge", "have the AI judge read every interview of a run (uses API credit)"),
        ("calibrate", "measure how often the AI judge is right (uses API credit)"),
        ("rescore", "score finished interviews again to test the report (uses API credit)"),
        ("report", "write the results of a run to evals/results/"),
    ):
        c = sub.add_parser(name, help=text)
        c.add_argument("--name", default="baseline")
        c.add_argument("--cap", type=float, default=DEFAULT_CAP)
        if name == "rescore":
            c.add_argument("scenarios", nargs="+")
            c.add_argument("--times", type=int, default=1, help="how many extra scorings")
            c.add_argument("--no-injection", action="store_true")
        if name == "report":
            c.add_argument("--after", help="a later run of some of the same interviews, shown next to this one")
            c.add_argument("--backend", help="a run of some of the same interviews on the Python backend, compared with the newest Node result")

    hand = sub.add_parser("rate", help="score interviews by hand in the browser (free)")
    hand.add_argument("--name", default="baseline")
    hand.add_argument("--no-browser", action="store_true")

    sub.add_parser("list", help="show the scenarios")
    sub.add_parser("spent", help="show what has been spent so far")

    a = p.parse_args()

    def log(message):
        print(message, flush=True)

    if a.command == "run":
        runner.run(a.name, select(a.scenarios), a.cap, a.workers, log)
    elif a.command == "judge":
        judge_run(a.name, a.cap, log)
    elif a.command == "calibrate":
        r = calibrate.calibrate(a.name, a.cap, log)
        log(f"caught {r['caught']} of {r['total']} planted violations")
    elif a.command == "rescore":
        rescoring.rescore(a.name, a.scenarios, a.cap, a.times, not a.no_injection, log)
    elif a.command == "report":
        report.write(a.name, a.after, a.backend)
        log(f"wrote {report.RESULTS / a.name}.json")
    elif a.command == "rate":
        rate.serve(a.name, open_browser=not a.no_browser)
    elif a.command == "list":
        for s in SCENARIOS:
            print(f"{s.id:18} {s.group:8} {s.level:9} {s.format:16} {s.language:6} {s.case or '-'}")
    elif a.command == "spent":
        b = Budget(DEFAULT_CAP)
        for kind in ("candidate", "interviewer", "evaluator", "judge"):
            print(f"{kind:12} US${b.spent(kind):.2f}")
        print(f"{'total':12} US${b.spent():.2f}")
