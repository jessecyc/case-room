"""Demo mode: a scripted interviewer used when no Claude API credentials are configured. Mirrors server/demo.js.

It walks through the real case guide (prompt, clarifications, questions, exhibits) so the whole
interface can be tried end to end. The AI interviewer replaces it once an API key is set.
"""

from __future__ import annotations

import asyncio
import math
import random
import re

from .clock import real_iso
from .prompts.evaluator import dimensions_for


async def stream_text(text: str, push) -> None:
    i = 0
    while i < len(text):
        n = 2 + math.floor(random.random() * 5)
        push(text[i : i + n])
        i += n
        await asyncio.sleep(0.014)


def lang_for(session: dict, segment: str) -> str:
    lang = session["config"]["language"]
    if lang == "en":
        return "en"
    if lang == "mixed":
        return "en" if segment == "case" else "zh"
    return "zh"


def _greet(lang: str, p: dict, f: dict) -> str:
    if lang == "en":
        return f"Hi, nice to meet you! I'm {p['name']}, {p['title']} at {f['name']}, {p['office']}. We'll chat briefly about your experience, then do a case, and leave time for your questions. (Demo mode: this interviewer follows a fixed script. Add a Claude API key to get the real AI interviewer.)"
    return f"嗨，你好！我是 {p['name']}，{f['name']} {p['office']} 的 {p['title']}。今天大概會花一點時間聊聊你的經驗，接著做一個 case，最後留時間給你問問題。（目前是示範模式：面試官是預設腳本，設定 Claude API 金鑰後會換成真正的 AI 面試官。）"


T = {
    "toCase": {"zh": "好，謝謝分享。我們進入今天的 case。", "en": "Great, thanks for sharing. Let's move on to the case."},
    "clarifyMore": {"zh": "還有其他想釐清的嗎？或是需要一點時間整理你的架構？", "en": "Anything else you'd like to clarify, or do you want a moment to structure your thoughts?"},
    "takeTime": {"zh": "當然，給你一分半鐘。", "en": "Sure, take a minute and a half."},
    "walkMe": {"zh": "好，請帶我走一遍你的架構。", "en": "OK, walk me through your approach."},
    "probeStructure": {"zh": "謝謝。這幾個面向裡，你會先從哪一個開始？為什麼？", "en": "Thanks. Which of these areas would you look at first, and why?"},
    "showExhibit": {"zh": "我給你看一張圖表。", "en": "Let me share an exhibit with you."},
    "next": {"zh": "好，我們往下走。", "en": "OK, let's move on."},
    "soWhat": {"zh": "這對客戶代表什麼？", "en": "So what does that mean for the client?"},
    "synth": {"zh": "客戶的 CEO 剛好進來了，她只有一分鐘。你的建議是什麼？", "en": "The CEO just joined the call and has one minute. What's your recommendation?"},
    "qa": {"zh": "謝謝，很完整。我們還有幾分鐘，你有什麼問題想問我嗎？", "en": "Thank you. We have a few minutes left — any questions for me?"},
    "close": {
        "zh": "好問題。我自己最喜歡的是每個專案都能學到全新的產業。今天就到這裡，謝謝你的時間，祝你順利！",
        "en": "Good question. What I enjoy most is learning a new industry with every engagement. That's all for today — thanks for your time, and best of luck!",
    },
    "noClar": {"zh": "好問題，這個部分先不用擔心，可以先做合理假設。", "en": "Good question — let's not worry about that for now; feel free to assume something reasonable."},
}

ZH_MAP = [
    (r"目標|目的|成功|指標", r"goal|objective|success|metric"),
    (r"時間|多久|期限", r"time|timeline|horizon|year"),
    (r"地區|地理|國家|城市|市場", r"geograph|region|country|city|market"),
    (r"商業模式|營收|收入|怎麼賺", r"business model|revenue|model"),
    (r"競爭|對手", r"compet"),
    (r"限制|預算|資金", r"constraint|budget|capital|limit"),
    (r"客戶|顧客|消費者", r"customer|client|consumer"),
]


def pick_clarifications(session: dict, text: str) -> list[str]:
    c, st = session["case"], session["demoState"]
    st.setdefault("clarGiven", [])
    lower = text.lower()
    scored = []
    for i, cl in enumerate(c["clarifications"]):
        score = 0
        topic = cl["topic"].lower()
        for w in [w for w in re.split(r"[^a-z]+", topic) if len(w) > 3]:
            if w in lower:
                score += 2
        for zh, en in ZH_MAP:
            if re.search(zh, text) and re.search(en, topic, re.I):
                score += 3
        scored.append((i, score))
    hits = [i for i, s in sorted([x for x in scored if x[1] > 0], key=lambda x: -x[1])[:2]]
    if not hits:
        nxt = next((i for i in range(len(c["clarifications"])) if i not in st["clarGiven"]), -1)
        hits = [nxt] if nxt >= 0 else []
    for i in hits:
        if i not in st["clarGiven"]:
            st["clarGiven"].append(i)
    return [c["clarifications"][i]["answer"] for i in hits]


def analysis_questions(c: dict) -> list[dict]:
    qs = [q for q in c["questions"] if q["type"] != "synthesis"]
    if qs and qs[0]["type"] == "structure":
        qs.pop(0)
    return qs


def ask_question(session: dict, q: dict, first: bool) -> str:
    lang = lang_for(session, "case")
    out = "[[STAGE:analysis]]\n" if first else f"{T['next'][lang]} "
    out += q["ask"]
    data = q.get("dataToGive")
    if data and not re.match(r"if asked", data.strip(), re.I):
        out += f"\n\n{data}"
    if q.get("exhibitId"):
        out += f"\n\n{T['showExhibit'][lang]}\n[[EXHIBIT:{q['exhibitId']}]]"
    return out


def case_prompt(session: dict) -> str:
    c = session["case"]
    return f"[[STAGE:prompt]]\n{c['prompt'] if lang_for(session, 'case') == 'en' else c['promptZh']}"


def is_question(text: str) -> bool:
    return bool(re.search(r"[?？]|^(請問|想問|可以問|請教|what|how|is|are|do|does|can|could)", text.strip(), re.I))


def wants_time(text: str) -> bool:
    return bool(re.search(r"(給我|需要|要).{0,6}(時間|一分鐘|幾分鐘)|整理一下|整理思路|想一下|take a (minute|moment)|a (minute|moment) to|time to (think|structure)", text, re.I))


def live_case(session: dict, inp: dict) -> str:
    st, c = session["demoState"], session["case"]
    text = str(inp.get("text") or "")
    lf, lc = lang_for(session, "fit"), lang_for(session, "case")
    fit_q = (session.get("fitQuestions") or [None])[0]
    step = st["step"]
    if step == "start":
        out = f"[[STAGE:opening]]\n{_greet(lf, session['persona'], session['firm'])}\n\n"
        if session["config"].get("includeFit") and fit_q:
            st["step"], st["probe"] = "fit", 0
            return out + f"[[STAGE:fit]]\n{fit_q['question'].get(lf) or fit_q['question']['en']}"
        st["step"] = "clarify"
        return out + case_prompt(session)
    if step == "fit":
        probes = (fit_q or {}).get("probes") or []
        if st["probe"] < min(2, len(probes)):
            st["probe"] += 1
            return probes[st["probe"] - 1]
        st["step"] = "clarify"
        return f"{T['toCase'][lf]}\n\n{case_prompt(session)}"
    if step == "clarify":
        if inp.get("kind") in ("timeup", "ready"):
            st["step"] = "structure"
            return f"[[STAGE:structure]]\n{T['walkMe'][lc]}"
        if inp.get("kind") == "notes" or len(text) > 120:
            st["step"] = "structure_probe"
            return f"[[STAGE:structure]]\n{T['probeStructure'][lc]}"
        if wants_time(text):
            return f"{T['takeTime'][lc]}\n[[TIMER:90]]"
        if is_question(text):
            answers = pick_clarifications(session, text)
            return f"{' '.join(answers) if answers else T['noClar'][lc]}\n\n{T['clarifyMore'][lc]}"
        return f"{T['takeTime'][lc]}\n[[TIMER:90]]"
    if step == "structure":
        st["step"] = "structure_probe"
        return T["probeStructure"][lc]
    if step == "structure_probe":
        qs = analysis_questions(c)
        st["step"], st["q"], st["probe"] = "question", 0, 0
        if not qs:
            st["step"] = "synthesis"
            return f"[[STAGE:synthesis]]\n{T['synth'][lc]}"
        return ask_question(session, qs[0], True)
    if step == "question":
        qs = analysis_questions(c)
        q = qs[st["q"]] if st["q"] < len(qs) else None
        if q and st["probe"] == 0:
            st["probe"] = 1
            return (q.get("followUps") or [None])[0] or T["soWhat"][lc]
        st["q"] += 1
        st["probe"] = 0
        if st["q"] < len(qs):
            return ask_question(session, qs[st["q"]], False)
        st["step"] = "synthesis"
        return f"[[STAGE:synthesis]]\n{T['synth'][lc]}"
    if step == "synthesis":
        st["step"] = "qa"
        return f"[[STAGE:qa]]\n{T['qa'][lf]}"
    st["step"] = "done"
    return f"[[STAGE:closing]]\n{T['close'][lf]}\n[[END]]"


def written_case(session: dict, inp: dict) -> str:
    st = session["demoState"]
    w = session["case"]["writtenCase"]
    lc, lg = lang_for(session, "case"), lang_for(session, "fit")
    if st["step"] == "start":
        st["step"] = "prep"
        first = _greet(lg, session["persona"], session["firm"]).split("。")[0]
        pack = (
            f"Here's the case pack. You'll have {w['prepMinutes']} minutes to prepare: {w['deliverable']}. I'll be back for your presentation."
            if lc == "en"
            else f"這是案例資料包。你有 {w['prepMinutes']} 分鐘準備：{w['deliverable']}。時間到我再回來聽你簡報。"
        )
        return f"[[STAGE:opening]]\n{first}。\n\n{pack}\n[[STAGE:prompt]]\n[[TIMER:{w['prepMinutes'] * 60}]]"
    if st["step"] == "prep":
        st["step"], st["q"] = "pq", 0
        if not str(inp.get("text") or "").strip():
            ask = "Thanks for handing these in. Please walk me through your storyline in two to three minutes." if lc == "en" else "謝謝。請用兩到三分鐘帶我走一遍你的故事線。"
            return f"[[STAGE:synthesis]]\n{ask}"
        q = w["partnerQuestions"][st["q"]] if st["q"] < len(w["partnerQuestions"]) else None
        st["q"] += 1
        return f"[[STAGE:synthesis]]\n{q or T['soWhat'][lc]}"
    if st["step"] == "pq":
        if st["q"] < min(3, len(w["partnerQuestions"])):
            st["q"] += 1
            return w["partnerQuestions"][st["q"] - 1]
        st["step"] = "qa"
        return f"[[STAGE:qa]]\n{T['qa'][lg]}"
    st["step"] = "done"
    return f"[[STAGE:closing]]\n{T['close'][lg]}\n[[END]]"


TEAM_LINES = {
    "en": [
        "I think we should just go with the cheapest option and move on — we don't have much time.",
        "Can I add something? Looking at the second exhibit, the cost gap is bigger than it looks.",
        "What if we also think about a completely new business model here? Like a subscription?",
        "Let's make sure we agree on the criteria first, otherwise we'll keep going in circles.",
    ],
    "zh": [
        "我覺得直接選最便宜的方案就好，時間不多，我們先定下來吧。",
        "我可以補充一下嗎？看第二張圖，成本差距其實比看起來大。",
        "要不要也想想完全不同的商業模式？例如訂閱制？",
        "我們先對評估標準有共識吧，不然會一直繞圈圈。",
    ],
}


def group_case(session: dict, inp: dict) -> str:
    st = session["demoState"]
    g = session["case"]["groupCase"]
    lang = lang_for(session, "case")
    a = session["persona"]["name"]
    names = [t["name"] for t in g["teammates"]]
    en = lang == "en"
    if st["step"] == "start":
        st["step"] = "reading"
        welcome = (
            f"Welcome everyone, I'm {a}, I'll be observing today. You'll have {g['readMinutes']} minutes to read the brief, then {g['discussionMinutes']} minutes to discuss as a group, then present your recommendation. (Demo mode: scripted participants.)"
            if en
            else f"大家好，我是 {a}，今天擔任觀察員。你們先有 {g['readMinutes']} 分鐘閱讀資料，接著 {g['discussionMinutes']} 分鐘小組討論，最後向我報告你們的建議。（示範模式：參與者為預設腳本。）"
        )
        hellos = "\n".join(f"[[AS:{n}]]\n" + (f"Hi, I'm {n}." if en else f"大家好，我是 {n}。") for n in names)
        return f"[[STAGE:opening]]\n[[AS:{a}]]\n{welcome}\n{hellos}\n[[STAGE:prompt]]\n[[TIMER:{g['readMinutes'] * 60}]]"
    if st["step"] == "reading":
        st["step"], st["round"] = "disc", 0
        open_line = "Reading time is over. The floor is yours." if en else "閱讀時間到，請開始討論。"
        return f"[[STAGE:analysis]]\n[[AS:{a}]]\n{open_line}\n[[AS:{names[0]}]]\n{TEAM_LINES[lang][0]}"
    if st["step"] == "disc":
        st["round"] += 1
        if st["round"] <= 3:
            n = names[st["round"] % len(names)]
            return f"[[AS:{n}]]\n{TEAM_LINES[lang][st['round'] % len(TEAM_LINES[lang])]}"
        st["step"] = "present"
        line = "Time's up. Who would like to present the group's recommendation?" if en else "時間到。誰要代表小組報告建議？"
        return f"[[STAGE:synthesis]]\n[[AS:{a}]]\n{line}"
    if st["step"] == "present":
        st["step"] = "qa"
        line = "Thank you. A question for you specifically: what was the biggest disagreement in the group, and how was it resolved?" if en else "謝謝。想特別問你：剛剛小組最大的分歧是什麼？最後怎麼解決的？"
        return f"[[STAGE:qa]]\n[[AS:{a}]]\n{line}"
    st["step"] = "done"
    line = "Thank you all, that's the end of the exercise." if en else "謝謝大家，今天的團體討論到此結束。"
    return f"[[STAGE:closing]]\n[[AS:{a}]]\n{line}\n[[END]]"


def fit_only(session: dict, inp: dict) -> str:
    st = session["demoState"]
    lang = lang_for(session, "fit")
    qs = session.get("fitQuestions") or []
    if st["step"] == "start":
        st["step"], st["q"], st["probe"] = "fit", 0, 0
        return f"[[STAGE:opening]]\n{_greet(lang, session['persona'], session['firm'])}\n\n[[STAGE:fit]]\n{qs[0]['question'].get(lang) or qs[0]['question']['en']}"
    if st["step"] == "fit":
        q = qs[st["q"]]
        max_probe = 3 if st["q"] == 0 else 1
        if st["probe"] < min(max_probe, len(q.get("probes") or [])):
            st["probe"] += 1
            return q["probes"][st["probe"] - 1]
        st["q"] += 1
        st["probe"] = 0
        if st["q"] < min(2, len(qs)):
            return qs[st["q"]]["question"].get(lang) or qs[st["q"]]["question"]["en"]
        st["step"] = "qa"
        return f"[[STAGE:qa]]\n{T['qa'][lang]}"
    st["step"] = "done"
    return f"[[STAGE:closing]]\n{T['close'][lang]}\n[[END]]"


def sizing_interview(session: dict, inp: dict) -> str:
    st = session["demoState"]
    text = str(inp.get("text") or "")
    lang = lang_for(session, "case")
    lf = lang_for(session, "fit")

    def say(zh: str, en: str) -> str:
        return en if lang == "en" else zh

    step = st["step"]
    if step == "start":
        st["step"] = "clarify"
        return f"[[STAGE:opening]]\n{_greet(lf, session['persona'], session['firm'])}\n\n{case_prompt(session)}"
    if step == "clarify":
        if inp.get("kind") in ("timeup", "ready") or (not wants_time(text) and not is_question(text)):
            st["step"] = "assume"
            return f"[[STAGE:structure]]\n{say('好，先不用算，帶我走一遍你的估算邏輯：你會怎麼拆？', 'OK. Before any numbers, walk me through your logic. How would you break it down?')}"
        if wants_time(text):
            return f"{say('當然，給你一分鐘。', 'Sure, take a minute.')}\n[[TIMER:60]]"
        return f"{say('好問題，你可以自己做一個合理的假設，告訴我是什麼就好。', 'Good question. Make a reasonable assumption and tell me what it is.')}\n\n{T['clarifyMore'][lang]}"
    if step == "assume":
        st["step"] = "challenge"
        return f"[[STAGE:analysis]]\n{say('好，請把數字放進去，一步一步算給我聽。', 'OK, now put numbers on each piece and walk me through the math.')}"
    if step == "challenge":
        st["step"] = "answer"
        return say("你最沒把握的是哪一個假設？為什麼這樣抓？", "Which assumption are you least sure about, and why did you pick that number?")
    if step == "answer":
        st["step"] = "sanity"
        ask = say("所以你的最終答案是多少？單位是什麼？", "So what's your final answer, and in what unit?")
        return f"[[STAGE:synthesis]]\n{ask}"
    if step == "sanity":
        st["step"] = "qa"
        return say("你會怎麼驗證這個數字合不合理？", "How would you sanity-check that number?")
    if step == "qa":
        st["step"] = "close"
        return f"[[STAGE:qa]]\n{T['qa'][lf]}"
    st["step"] = "done"
    return f"[[STAGE:closing]]\n{T['close'][lf]}\n[[END]]"


def next_reply(session: dict, inp: dict) -> str:
    fmt = session["config"]["format"]
    if fmt == "written":
        return written_case(session, inp)
    if fmt == "group":
        return group_case(session, inp)
    if fmt == "fit":
        return fit_only(session, inp)
    if fmt == "market_sizing":
        return sizing_interview(session, inp)
    return live_case(session, inp)


TIPS = {
    "opening": "先用一兩句話自然地打招呼，表現出對這次面試的興趣。",
    "fit": "用「情境 → 你做了什麼 → 結果 → 學到什麼」講故事，記得說「我」而不是「我們」，並帶出具體數字。",
    "prompt": "先複述題目與客戶目標，再問 2–3 個會改變你分析方向的釐清問題（目標、範圍、商業模式、時間）。",
    "structure": "給出 3–4 個 MECE 的面向，每個面向下列 2–3 個這個客戶專屬的子問題，最後說你會先從哪裡開始、為什麼。",
    "analysis": "讀圖先看標題、軸與單位，再講最重要的一個發現，最後一定要說出這對客戶代表什麼（so what）。算數前先講算式。",
    "synthesis": "先講結論（明確的建議），再給三個有數字支撐的理由，最後補上主要風險與下一步。",
    "qa": "問一個真誠、具體、和面試官個人經驗有關的問題。",
    "closing": "面試結束了，到報告頁看看哪裡可以進步。",
}


def hint(session: dict) -> str:
    return f"（示範提示）{TIPS.get(session.get('stage')) or TIPS['analysis']}"


# --------------------------------------------------------------- heuristic demo evaluation


def evaluate(session: dict) -> dict:
    cand = [t for t in session["transcript"] if t["role"] == "candidate" and t.get("text") and t["text"] != "（未作答）"]
    texts = [t["text"] for t in cand]
    joined = "\n".join(texts)
    words = len(joined)
    nums = len(re.findall(r"\d[\d,.]*", joined))
    structured = len(re.findall(r"首先|第一|第二|第三|三個|兩個|面向|first|second|third|three|two areas|bucket", joined, re.I))
    so_what = len(re.findall(r"代表|意味|所以|因此|建議|recommend|means|implies|so what|therefore", joined, re.I))
    reached = any(entry["stage"] == "synthesis" for entry in session["stageLog"])

    def clamp(x: float) -> float:
        return max(1, min(5, math.floor(x * 2 + 0.5) / 2))

    base = 3 if len(cand) >= 4 else 2
    dims = []
    for d in dimensions_for(session["config"]):
        score = base
        if d["key"] in ("structuring", "story_structure", "insight_storyline", "leadership", "contribution"):
            score += 0.5 if structured > 2 else -0.5
        if d["key"] == "quantitative":
            score += 0.5 if nums > 4 else -1
        if d["key"] in ("communication", "qa_handling", "collaboration"):
            score += 0.5 if so_what > 2 else 0
        if d["key"] in ("problem_solving", "business_judgment", "analysis", "personal_impact"):
            score += 0.5 if words > 800 else -0.5
        dims.append({
            "key": d["key"], "name": d["name"], "score": clamp(score),
            "rationale": "示範模式依簡單訊號（回答次數、字數、數字、結構用語）估計分數，僅供體驗流程。連上 Claude API 後，AI 面試官會逐句閱讀你的回答並依顧問業評分標準詳細評分。",
            "evidence": [{"quote": q[:80], "comment": "示範模式不做逐句評語。"} for q in texts[:1]],
            "improvement": "設定 API 金鑰後重新面試一次，取得具體建議。",
        })
    avg = sum(d["score"] for d in dims) / len(dims)
    c = session.get("case")
    verdict = "strong_pass" if avg >= 4.3 else "pass" if avg >= 3.5 else "borderline" if avg >= 3 else "fail"
    if c and c.get("kind") == "sizing":
        model_answer = {"structure": "\n".join(f"- {s}" for s in c["approach"]), "keyInsights": c["keyAssumptions"], "synthesis": f"{c['referenceEstimate']}\n{c['sanityCheck']}"}
    elif c:
        model_answer = {
            "structure": "\n".join(f"- {s}" for s in c["structureGuide"]["goodStructure"]),
            "keyInsights": [q["insight"] for q in c["questions"] if q.get("insight")],
            "synthesis": c["recommendation"]["answer"] + "\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(c["recommendation"]["reasons"])),
        }
    else:
        model_answer = {"structure": "- 情境（Situation）\n- 你的行動（Action，用「我」）\n- 結果（Result，量化）\n- 反思（Learning）", "keyInsights": [], "synthesis": ""}
    reached_text = "，並走到總結階段" if reached else "，但尚未走到總結階段"
    return {
        "demo": True,
        "overall": {
            "score": math.floor(avg * 10 + 0.5) / 10,
            "verdict": verdict,
            "headline": "示範模式評估：這份報告只是流程示範，不代表真實表現。",
            "summary": f"你一共回答了 {len(cand)} 次、約 {words} 字，提到 {nums} 個數字{reached_text}。連上 Claude API 後，AI 面試官會根據完整對話、案例解答與各公司評分標準，給出逐項分數、關鍵時刻分析與數學核對。",
        },
        "dimensions": dims,
        "stageReview": [{"stage": entry["stage"], "assessment": "示範模式不評估各階段表現。", "tip": hint({**session, "stage": entry["stage"]}).replace("（示範提示）", "")} for entry in session["stageLog"]],
        "keyMoments": [],
        "mathCheck": [
            {"question": q["ask"], "candidateAnswer": "（示範模式不自動核對）", "correctAnswer": q["calculation"], "correct": False, "unchecked": True, "note": "可對照你的筆記自行檢查。"}
            for q in ((c or {}).get("questions") or [])
            if q.get("type") == "math" and q.get("calculation")
        ],
        "modelAnswer": model_answer,
        "practicePlan": [
            {"focus": "連上 Claude API 取得真實評分", "drill": "full_case", "why": "示範模式無法判斷內容品質。"},
            {"focus": "心算速度", "drill": "mental_math", "why": "不需要 API 也能練習。"},
        ],
        "interviewerNote": "Demo mode — no AI assessment was performed.",
        "generatedAt": real_iso(),
    }
