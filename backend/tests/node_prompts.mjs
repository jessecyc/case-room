// Builds the prompts the Node server would send for the sessions in a JSON file, so the Python
// port can be compared with it word for word (backend/tests/test_prompt_parity.py).
import fs from "node:fs";
import { buildInterviewerSystem, makePersona } from "../../server/prompts/interviewer.js";
import { buildEvaluatorUser } from "../../server/prompts/evaluator.js";
import { buildCoachUser } from "../../server/prompts/support.js";

const sessions = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const out = sessions.map((s) => ({
  interviewer: buildInterviewerSystem(s, s.fitQuestions),
  evaluator: buildEvaluatorUser(s, s.hintsUsed),
  coach: buildCoachUser(s),
  persona: makePersona(s.id, s.firm, s.config),
}));
process.stdout.write(JSON.stringify(out));
