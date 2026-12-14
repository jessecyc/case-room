// The interview clock. Normally just the real time.
//
// The eval harness replays a 30-minute interview in about 3 minutes, so it starts the server with
// CASEROOM_SIM_CLOCK=1 and says how long each answer would have taken to speak. Without that, the
// interviewer would never feel time pressure and every report would say the candidate rushed.
const SIMULATED = process.env.CASEROOM_SIM_CLOCK === "1";

export const nowMs = (session) => Date.now() + (SIMULATED ? session.simOffsetMs || 0 : 0);
export const nowIso = (session) => new Date(nowMs(session)).toISOString();

export function passTime(session, seconds) {
  if (!SIMULATED || !(seconds > 0)) return;
  session.simOffsetMs = (session.simOffsetMs || 0) + Math.min(seconds, 3600) * 1000;
}
