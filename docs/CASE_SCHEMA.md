# Case file schema (data/cases/*.json)

Each case is one JSON file in `data/cases/`, named `<id>.json`. The AI interviewer receives the
whole file as its hidden "interviewer guide" (like a university casebook page), so the file must
contain everything a real interviewer would have in front of them: the prompt, what to reveal only
if asked, the exhibits, the expected math with answers, the insights, and the ideal recommendation.

Validate every file with:

```
node scripts/validate-cases.mjs
```

## Top-level fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | kebab-case, equals the file name without `.json` |
| `version` | number | yes | `1` |
| `title` | `{ zh, en }` | yes | short title. `zh` in Traditional Chinese (Taiwan) |
| `summary` | `{ zh, en }` | yes | one sentence describing the situation WITHOUT revealing the answer |
| `industry` | string | yes | e.g. `"Retail / F&B"` |
| `caseType` | enum | yes | see "Case types" |
| `formats` | enum[] | yes | which interview formats this case supports: `interviewer_led`, `candidate_led`, `written`, `group` |
| `difficulty` | 1 \| 2 \| 3 | yes | 1 = entry, 2 = standard MBB first round, 3 = hard / final round |
| `estimatedMinutes` | number | yes | live case length excluding fit, typically 25–35 |
| `firmFit` | string[] | yes | firm style ids this case is typical of (see "Firm ids") |
| `region` | string | yes | e.g. `"Taiwan"`, `"Southeast Asia"`, `"Global"` |
| `calculatorAllowed` | boolean | yes | `false` for MBB-style; `true` for data-heavy cases (Mastercard / Big4 data case / BizOps) |
| `prompt` | string | yes | the case prompt the interviewer reads aloud, in English, 60–140 words, ends with the question |
| `promptZh` | string | yes | the same prompt in natural Traditional Chinese (Taiwan), keeping common consulting English terms where Taiwanese consultants would |
| `objective` | string | yes | the client's real question / success metric in one sentence |
| `clarifications` | `{ topic, answer }[]` | yes | 4–8 items. Information given ONLY if the candidate asks a relevant clarifying question (geography, timeline, goal, business model, constraints…) |
| `facts` | `{ topic, detail }[]` | yes | 6–15 items. Additional data the interviewer can share verbally when the candidate asks for it during analysis. Must be numerically consistent with exhibits and calculations |
| `structureGuide` | object | yes | see below |
| `questions` | object[] | yes | 4–7 ordered questions/milestones, see below |
| `exhibits` | object[] | yes | 2–5 exhibits, see "Exhibits" |
| `recommendation` | object | yes | `{ answer, reasons[], risks[], nextSteps[] }` – the ideal final synthesis |
| `commonMistakes` | string[] | yes | 4–8 typical candidate mistakes on this case |
| `interviewerNotes` | string[] | yes | 3–6 tips for running this case realistically (where to push back, curveballs, what separates great vs good) |
| `writtenCase` | object \| null | yes | required (non-null) when `formats` includes `written`; see below |
| `groupCase` | object \| null | yes | required (non-null) when `formats` includes `group`; see below |

### Case types (`caseType`)

`profitability`, `market_entry`, `growth`, `pricing`, `mna`, `new_product`, `cost_reduction`,
`operations`, `market_sizing`, `competitive_response`, `private_equity`, `turnaround`,
`public_sector`, `metrics_root_cause`, `data_analysis`, `digital_transformation`, `sustainability`

### Firm ids (`firmFit`)

`mckinsey`, `bcg`, `bain`, `oliver_wyman`, `kearney`, `lek`, `roland_berger`, `strategyand`,
`ey_parthenon`, `accenture`, `deloitte`, `pwc`, `kpmg`, `ey`, `mastercard`, `zs`, `inhouse_tech`,
`inhouse_corporate`

## structureGuide

```json
{
  "goodStructure": ["Bucket 1: ... (sub-questions)", "Bucket 2: ...", "Bucket 3: ..."],
  "keyHypotheses": ["...", "..."],
  "redFlags": ["generic memorized framework with no tailoring", "..."]
}
```

## questions[] (ordered)

In an interviewer-led case the interviewer asks these in order. In a candidate-led case they are
the milestones the candidate should reach; the interviewer reveals the related exhibit/data when
the candidate asks for it, and nudges toward the next milestone if the candidate stalls.

```json
{
  "id": "q1",
  "type": "structure | exhibit | math | brainstorm | judgment | synthesis",
  "ask": "Exact question the interviewer asks (English)",
  "exhibitId": "ex1 or null",
  "dataToGive": "data the interviewer gives verbally with this question, or null",
  "expectedAnswer": "what a strong answer contains",
  "calculation": "step-by-step math with the final number, or null",
  "insight": "the so-what the candidate should draw",
  "goodAnswerSignals": ["...", "..."],
  "followUps": ["probing follow-up question 1", "..."]
}
```

Rules:
- The first question is usually `structure` ("How would you approach this?"), the last is `synthesis`.
- At least one `math` question with a clean, mental-math-friendly calculation (unless `calculatorAllowed` is true, in which case numbers may be messier).
- At least one `exhibit` question and one `brainstorm` question.
- Every number in `calculation` must be consistent with `facts` and `exhibits`. Re-check the arithmetic.

## Exhibits

Exhibits are rendered as consulting-style slides by the app's own SVG renderer. Titles are neutral
(describe the data, do not state the insight – the candidate must find it).

```json
{
  "id": "ex1",
  "title": "Revenue and operating cost per store, FY2023–FY2025",
  "kind": "bar | groupedBar | stackedBar | line | pie | waterfall | table",
  "unit": "NT$ M",
  "categories": ["FY2023", "FY2024", "FY2025"],
  "series": [
    { "name": "Revenue", "values": [120, 132, 140] },
    { "name": "Operating cost", "values": [100, 118, 131] }
  ],
  "horizontal": false,
  "table": null,
  "source": "Company management accounts",
  "note": "optional footnote or null"
}
```

Per kind:
- `bar`: exactly 1 series. `horizontal: true` for long category labels or rankings.
- `groupedBar`, `line`: 1–4 series sharing `categories`.
- `stackedBar`: 2–6 series; each category is one stacked column.
- `pie`: 1 series, 2–7 slices; `categories` are slice names; values are shares or amounts.
- `waterfall`: 1 series; `categories` are steps; values are deltas, except steps listed in
  `"totals": [0, 5]` (indices) whose value is the absolute subtotal. Add `"totals"` at exhibit level.
- `table`: `categories`/`series` may be empty arrays; provide
  `"table": { "columns": ["Segment", "Revenue (NT$ M)", "Margin"], "rows": [["A", 120, "12%"]] }`.
  Up to ~12 rows × 7 columns. Use tables for data-heavy cases.

All values are plain numbers (no strings, no units inside values) except in `table.rows`.

## writtenCase (when formats include "written")

```json
{
  "prepMinutes": 30,
  "background": "A 300–600 word case pack (memo from the client / engagement brief) in English. References exhibits by id.",
  "exhibitIds": ["ex1", "ex2", "ex3"],
  "deliverable": "What the candidate must present, e.g. 'Prepare 3–4 slides with your recommendation for the CEO'",
  "partnerQuestions": ["Q&A questions the partner will probe during the presentation", "..."]
}
```

## groupCase (when formats include "group")

```json
{
  "readMinutes": 10,
  "discussionMinutes": 25,
  "brief": "300–500 word material handed to all participants (English)",
  "exhibitIds": ["ex1", "ex2"],
  "task": "What the group must agree on and present",
  "teammates": [
    { "name": "Kevin", "style": "dominant, pushes his own idea, talks fast", "privateInfo": "optional: extra info only this teammate holds, or null" },
    { "name": "Mei", "style": "analytical, quiet, has the right number but needs to be invited in", "privateInfo": null },
    { "name": "Jason", "style": "creative, goes off on tangents", "privateInfo": null }
  ],
  "assessorFocus": ["what the assessor watches for", "..."]
}
```
