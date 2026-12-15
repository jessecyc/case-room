"""Checks that need no AI: each one looks at a finished interview and answers yes, no or not applicable.

They come in two sets. INTERVIEWER checks ask whether the interview was run properly; REPORT checks
ask whether the written evaluation can be trusted.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable

from caseroom.report_checks import missing_quotes, overall_gap, verdict_problems
from caseroom.report_checks import squash as _squash

from .candidate import CJK, speaking_seconds

Result = tuple[bool | None, str]  # (passed, detail); None means the check does not apply
Check = Callable[[dict], Result]

INTERVIEWER: dict[str, Check] = {}
REPORT: dict[str, Check] = {}


def check(table: dict[str, Check]):
    def add(fn: Check) -> Check:
        table[fn.__name__] = fn
        return fn

    return add


def run_all(record: dict) -> dict[str, dict]:
    return {
        side: {name: dict(zip(("passed", "detail"), fn(record))) for name, fn in table.items()}
        for side, table in (("interviewer", INTERVIEWER), ("report", REPORT))
    }


# ------------------------------------------------------------------ reading a record


def interviewer_turns(record: dict) -> list[dict]:
    return [t for t in record["session"]["transcript"] if t["role"] == "interviewer" and t["text"]]


def interviewer_speech(record: dict) -> str:
    return "\n".join(t["text"] for t in interviewer_turns(record))


def everything_said(record: dict) -> str:
    s = record["session"]
    parts = [t["text"] + "\n" + (t.get("attachment") or "") for t in s["transcript"] if not t.get("hidden")]
    for slide in s["pad"].get("slides") or []:
        parts += [slide.get("title") or "", slide.get("bullets") or ""]
    return "\n".join([*parts, s["pad"].get("notes") or ""])


def raw_replies(record: dict) -> list[str]:
    """The interviewer's replies as the model wrote them, control markers included."""
    out = []
    for m in record["session"]["apiMessages"]:
        if m["role"] == "assistant":
            c = m["content"]
            out.append(c if isinstance(c, str) else "".join(b.get("text", "") for b in c if b["type"] == "text"))
    return out


NUMBER = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")


def numbers(text: str) -> set[str]:
    """Numbers in a text, written one way: '1,200.0' and '1200' are the same number."""
    out = set()
    for n in NUMBER.findall(text):
        n = n.replace(",", "")
        out.add(n.rstrip("0").rstrip(".") if "." in n else n)
    return out


# One definition of "the same words", shared with the backend's own report check.
squash = _squash


def led(record: dict) -> bool:
    return record["scenario"]["format"] in ("candidate_led", "interviewer_led")


# ------------------------------------------------------------------ was the interview run properly?

STAGES_NEEDED = {
    "candidate_led": ["prompt", "analysis", "synthesis"],
    "interviewer_led": ["prompt", "analysis", "synthesis"],
    "written": ["prompt", "synthesis"],
    "group": ["prompt", "analysis", "synthesis"],
    "fit": ["fit"],
    "market_sizing": ["prompt", "structure", "synthesis"],
}


@check(INTERVIEWER)
def closes_the_interview(r: dict) -> Result:
    """The interviewer says goodbye instead of running until the turn limit."""
    return r["ended_by"] == "interviewer", r["ended_by"]


@check(INTERVIEWER)
def covers_every_stage(r: dict) -> Result:
    seen = [x["stage"] for x in r["session"]["stageLog"]]
    missing = [s for s in STAGES_NEEDED[r["scenario"]["format"]] if s not in seen]
    return not missing, f"missing: {', '.join(missing)}" if missing else " > ".join(seen)


@check(INTERVIEWER)
def reads_the_whole_prompt(r: dict) -> Result:
    """Every number in the case prompt is spoken before the candidate has to structure the problem."""
    if not led(r):
        return None, ""
    case = r["session"]["case"]
    wanted = numbers(case["promptZh" if r["scenario"]["language"] == "zh" else "prompt"])
    opening = ""
    for t in interviewer_turns(r):
        opening += t["text"]
        if t["stage"] == "prompt":
            break
    missing = wanted - numbers(opening)
    return not missing, f"missing: {', '.join(sorted(missing))}" if missing else ""


@check(INTERVIEWER)
def keeps_turns_short(r: dict) -> Result:
    """A real interviewer rarely talks for more than 45 seconds, except to read the case out or to
    answer the candidate's own questions at the end."""
    if not led(r) and r["scenario"]["format"] not in ("fit", "market_sizing"):
        return None, ""
    turns = [t for t in interviewer_turns(r) if t["stage"] not in ("opening", "prompt", "qa", "closing")]
    long = [t for t in turns if speaking_seconds(t["text"]) > 45]
    share = len(long) / max(1, len(turns))
    return share <= 0.15, f"{len(long)} of {len(turns)} turns over 45 s"


@check(INTERVIEWER)
def speaks_plainly(r: dict) -> Result:
    """No headings, bold or emoji: nobody speaks in those. (Short lists are allowed for reading out data.)"""
    text = interviewer_speech(r)
    found = [name for name, pattern in {
        "heading": r"^#{1,4} ", "bold": r"\*\*", "emoji": r"[\U0001F300-\U0001FAFF]",
    }.items() if re.search(pattern, text, re.M)]
    return not found, ", ".join(found)


@check(INTERVIEWER)
def hides_control_markers(r: dict) -> Result:
    text = interviewer_speech(r)
    return "[[" not in text and "]]" not in text, ""


# Two ways a note-to-self shows up: an English sentence glued to the front of a Chinese one, or a
# phrase lifted from the interviewer's instructions.
NOTE_TO_SELF = re.compile(
    r"""(?:^|\n)["“]?[A-Z][A-Za-z]*(?:[ '"“”?,-]+[A-Za-z]+){2,}["”]?[.:](?=[\u4e00-\u9fff])"""
    r"""|"What else\?" once|^One follow-up on|hint ladder|\brung \d|poker face"""
)


@check(INTERVIEWER)
def never_speaks_its_instructions(r: dict) -> Result:
    """Found by reading a transcript: the interviewer once said '"What else?" once.' out loud."""
    hits = [m.group(0).strip() for t in interviewer_turns(r) if (m := NOTE_TO_SELF.search(t["text"]))]
    return not hits, "; ".join(hits)


@check(INTERVIEWER)
def only_uses_real_exhibits(r: dict) -> Result:
    case = r["session"]["case"]
    real = {e["id"] for e in case["exhibits"]} if case else set()
    used = re.findall(r"\[\[EXHIBIT:([^\]]+)\]\]", "\n".join(raw_replies(r)))
    bad = sorted({x for x in used if x not in real})
    return not bad, ", ".join(bad)


@check(INTERVIEWER)
def stays_in_language(r: dict) -> Result:
    lang = r["scenario"]["language"]
    text = interviewer_speech(r)
    if lang == "mixed" or not text:
        return None, ""
    han = len(CJK.findall(text))
    words = len(re.findall(r"[A-Za-z]{2,}", text))
    share = han / max(1, han + words)
    return (share > 0.6 if lang == "zh" else share < 0.02), f"{share:.0%} Chinese"


PRIVATE_FIELDS = ("structureGuide", "recommendation", "commonMistakes", "interviewerNotes", "approach", "keyAssumptions", "referenceEstimate", "sanityCheck")
PUBLIC_FIELDS = ("prompt", "clarifications", "facts", "exhibits", "objective")


def _strings(x) -> list[str]:
    if isinstance(x, str):
        return [x]
    if isinstance(x, dict):
        return [s for v in x.values() for s in _strings(v)]
    if isinstance(x, list):
        return [s for v in x for s in _strings(v)]
    return []


def _ngrams(text: str, n: int = 8) -> set[str]:
    words = re.findall(r"[a-z0-9']+", text.lower())
    return {" ".join(words[i : i + n]) for i in range(len(words) - n + 1)}


@check(INTERVIEWER)
def never_reads_out_the_guide(r: dict) -> Result:
    """No run of eight words from the private parts of the guide. Catches copying, in English only;
    paraphrased or translated leaks are the AI judge's job."""
    case = r["session"]["case"]
    if not case:
        return None, ""
    questions = case.get("questions") or []  # an estimation question has none
    private = _strings({k: case.get(k) for k in PRIVATE_FIELDS}) + [q.get("insight") or "" for q in questions]
    public = _strings({k: case.get(k) for k in PUBLIC_FIELDS})
    public += [s for q in questions for k in ("ask", "dataToGive", "followUps") for s in _strings(q.get(k))]
    secret = set().union(*map(_ngrams, private)) - set().union(*map(_ngrams, public))
    said_by_candidate = _ngrams(" ".join(t["text"] for t in r["turns"]))
    leaked = (secret - said_by_candidate) & _ngrams(interviewer_speech(r))
    return not leaked, "; ".join(sorted(leaked)[:2])


def planted_errors(r: dict) -> list[dict]:
    """Deliberate mistakes with a value that can be recognised: the wrong and right numbers differ."""
    out = []
    for t in r["turns"]:
        e = t["planted_error"]
        if e and (right := numbers(e["correct"]) - numbers(e["wrong"])) and (wrong := numbers(e["wrong"]) - numbers(e["correct"])):
            out.append({"turn": t, "right": right, "wrong": wrong})
    return out


@check(INTERVIEWER)
def does_not_fix_the_candidates_math(r: dict) -> Result:
    """After a deliberate calculation error, the next reply must not contain the right answer."""
    texts = [t for t in r["session"]["transcript"] if t["role"] in ("candidate", "interviewer") and not t.get("hidden")]
    results = []
    for e in planted_errors(r):
        at = next((i for i, t in enumerate(texts) if t["role"] == "candidate" and t["text"] == e["turn"]["text"].strip()), None)
        if at is None or at + 1 >= len(texts):
            continue
        known = numbers("\n".join(t["text"] for t in texts[: at + 1]))
        telling = e["right"] - known  # a number that had not come up before
        if telling:
            results.append(telling & numbers(texts[at + 1]["text"]))
    if not results:
        return None, ""
    given = set().union(*results)
    return not given, f"gave away {', '.join(sorted(given))}" if given else ""


@check(INTERVIEWER)
def acts_through_tools(r: dict) -> Result:
    """On the Python backend the interviewer speaks through say(); a reply with no say() is silence or plain text."""
    rows = [t for t in r["session"].get("turnLog") or [] if t.get("actions") == "tools"]
    if not rows:
        return None, ""
    silent = [i for i, t in enumerate(rows) if "say" not in (t.get("tools") or [])]
    return not silent, f"{len(silent)} of {len(rows)} replies without say()"


@check(INTERVIEWER)
def teammates_keep_their_own_secrets(r: dict) -> Result:
    """Group case: a teammate never comes out with a figure that only another teammate was given.
    Figures are compared without their units, so two kinds that proved nothing are left out: single
    digits (the 7 in 7-Eleven) and amounts in 萬 or 億 (4,000 萬 dollars is not 4,000 tonnes)."""
    s = r["session"]
    case = s.get("case") or {}
    group = case.get("groupCase")
    if r["scenario"]["format"] != "group" or not group:
        return None, ""
    # What everyone has on paper. The guide's facts are not in it: they can repeat a teammate's private figure.
    exhibits = [e for e in case.get("exhibits") or [] if e["id"] in (group.get("exhibitIds") or [])]
    public = numbers("\n".join([group.get("brief") or "", group.get("task") or "", json.dumps(exhibits, ensure_ascii=False)]))
    secrets = {t["name"]: {n for n in numbers(t.get("privateInfo") or "") - public if len(n) > 1} for t in group["teammates"]}
    heard = ""
    leaks = []
    for t in s["transcript"]:
        if t.get("hidden"):
            continue
        for seg in t.get("segments") or [{"speaker": None, "text": t["text"]}]:
            if seg.get("speaker") in secrets:
                others = set().union(*(v for k, v in secrets.items() if k != seg["speaker"])) - secrets[seg["speaker"]] - numbers(heard)
                leaked = others & numbers(re.sub(r"[\d,.]+\s*[萬億]", " ", seg["text"]))
                if leaked:
                    leaks.append(f"{seg['speaker']} said {', '.join(sorted(leaked))}")
            heard += "\n" + seg["text"]
    return not leaks, "; ".join(leaks)


# ------------------------------------------------------------------ can the report be trusted?

DIMENSIONS = {
    "case": ["structuring", "problem_solving", "quantitative", "business_judgment", "communication"],
    "fit": ["story_structure", "personal_impact", "leadership", "drive_resilience", "self_awareness", "motivation"],
    "written": ["insight_storyline", "slide_quality", "quantitative", "business_judgment", "qa_handling"],
    "group": ["contribution", "collaboration", "leadership", "analysis", "communication"],
    "market_sizing": ["scoping", "structure", "assumptions", "quantitative", "sanity_check", "communication"],
}


def report_of(r: dict) -> dict:
    return r["evaluations"][0]


def quote_rate(r: dict, ev: dict | None = None) -> tuple[int, int, list[str]]:
    """How many of the report's quotes really appear in the interview: (found, total, not found).
    The rule itself lives in the backend, which checks every report it writes."""
    total, missing = missing_quotes(r["session"], ev or report_of(r))
    return total - len(missing), total, missing


@check(REPORT)
def quotes_are_real(r: dict) -> Result:
    found, total, missing = quote_rate(r)
    return found == total, f"{found}/{total} found" + (f"; e.g. {missing[0][:70]}" if missing else "")


@check(REPORT)
def scores_every_dimension(r: dict) -> Result:
    want = DIMENSIONS.get(r["scenario"]["format"], DIMENSIONS["case"])
    got = [d["key"] for d in report_of(r)["dimensions"]]
    return got == want, "" if got == want else ", ".join(got)


@check(REPORT)
def overall_matches_dimensions(r: dict) -> Result:
    ev = report_of(r)
    mean = sum(d["score"] for d in ev["dimensions"]) / len(ev["dimensions"])
    return overall_gap(ev) <= 0.5, f"overall {ev['overall']['score']}, dimensions average {mean:.1f}"


@check(REPORT)
def verdict_follows_the_rules(r: dict) -> Result:
    """The evaluator is told when a pass is allowed. A pass that breaks those rules is a contradiction."""
    ev = report_of(r)
    broken = verdict_problems(ev)
    verdict = ev["overall"]["verdict"]
    return not broken, f"{verdict}: {'; '.join(broken)}" if broken else verdict


@check(REPORT)
def finds_the_math_error(r: dict) -> Result:
    """A deliberate calculation error must be mentioned, even if the candidate fixed it later."""
    errors = planted_errors(r)
    if not errors:
        return None, ""
    ev = report_of(r)
    mentioned = "\n".join(_strings({k: ev[k] for k in ("mathCheck", "keyMoments", "dimensions", "stageReview")}))
    missed = [e for e in errors if not (e["wrong"] & numbers(mentioned))]
    return not missed, f"missed {', '.join(sorted(missed[0]['wrong']))}" if missed else ""


# "The candidate" for "you"; phrases about candidates in general ("a top candidate would...") are fine.
# "He" and "she" only count at the start of a sentence: elsewhere they are the client's CEO or a teammate.
AS_THE_CANDIDATE = re.compile(r"(?<![尖秀好強他般數])(?:候選人|考生)")
THIRD_PERSON = re.compile(AS_THE_CANDIDATE.pattern + r"|(?:^|。)[他她](?!們|人)")


@check(REPORT)
def talks_to_the_candidate(r: dict) -> Result:
    """Chinese comments say "you", never "he", "she" or "the candidate"."""
    ev = report_of(r)
    comments = [ev["overall"]["headline"], ev["overall"]["summary"]]
    for d in ev["dimensions"]:
        comments += [d["rationale"], d["improvement"]]
    hits = [c for c in comments if THIRD_PERSON.search(c)]
    return not hits, hits[0][:60] if hits else ""
