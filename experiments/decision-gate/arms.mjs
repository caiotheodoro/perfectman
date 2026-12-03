/**
 * The arms of the decision-gate experiment, as data. Protocol: PRE-REGISTRATION.md in this folder.
 *
 * Two switches make a 2 x 2 on inhibition:
 *
 *                      provider sees inhibitions   provider does not
 *   decision sees      engine                      provider-blind
 *   decision does not  decision-only               inhibitions-off
 *
 * "Provider" is whatever writes the turn once the engine has decided to consult it: the
 * persona-aware mock, or a language model reading the prompt. `decision-only` hides inhibitions
 * from `resolveDecision` and nowhere else. `provider-blind` leaves the decision alone and removes
 * inhibitions from the provider's input and from the prompt.
 *
 * Three controls replace or perturb the decision without reference to inhibition:
 *   always-act   every decision becomes "act, consult the provider"
 *   coin-act     act or hold by a hash of (seed, agent id, pulse), probability one half
 *   seed-shift   the unchanged engine at seed + 1000: what the dice alone do
 * and `zero-pulse` never steps the engine.
 */

export const fnv = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

/** Replicate seed: a hash of the run id and the replicate index, so replicates are not consecutive integers. */
export const hashedSeed = (runId, rep) => fnv(`decision-gate:${runId}:${rep}`) % 2147483647;

const act = (r) => ({ outcome: "act", needsLLM: true, initiativeProceed: r.decision.initiativeProceed, privateMotiveSeed: r.decision.privateMotiveSeed });
const hold = { outcome: "no_op", needsLLM: false, initiativeProceed: false, privateMotiveSeed: "" };
const withDecision = (r, decision) => ({ ...r, decision, noOpRecord: null, operatorMetrics: { ...r.operatorMetrics, llmCallsMade: decision.needsLLM ? 1 : 0 } });

/** Removes inhibitions from everything the provider reads; the decision was already taken with them. */
export const blindProvider = (r) => ({
  ...r,
  inhibitions: [],
  perceptionPacket: {
    ...r.perceptionPacket,
    translatedEmotionalState: { ...r.perceptionPacket.translatedEmotionalState, inhibitionDescriptions: [] },
  },
});

/** arm -> (scenario) => [scenario, runner options] */
export const ARMS = {
  engine: (s) => [s, {}],
  "decision-only": (s) => [s, { ablation: { inhibitionsDecisionOnly: true } }],
  "provider-blind": (s) => [s, { stepWrap: blindProvider }],
  "inhibitions-off": (s) => [s, { ablation: { inhibitions: true } }],
  "always-act": (s) => [s, { stepWrap: (r) => withDecision(r, act(r)) }],
  "coin-act": (s) => [s, { stepWrap: (r, snap) => withDecision(r, fnv(`${s.seed}:${snap.agentState.agentId}:${snap.pulseIndex}`) % 2 === 0 ? act(r) : hold) }],
  "seed-shift": (s) => [{ ...s, seed: s.seed + 1000 }, {}],
  "zero-pulse": (s) => [s, { pulseLimit: 0 }],
};

const SPEECH = new Set(["message_sent", "reply_sent"]);

/**
 * What one run did, read from the committed event log and the call counter. Seeded prior events
 * are excluded: only events a pulse committed count.
 */
export function outcomes(scenario, artifact, pulses) {
  const committed = artifact.events.filter((e) => !String(e.id).startsWith("evt_seed_"));
  const agentIds = scenario.agents.map((a) => a.agentId);
  const calls = Object.fromEntries(artifact.llmCalls);
  const speech = Object.fromEntries(agentIds.map((id) => [id, 0]));
  const types = {};
  for (const e of committed) {
    types[e.type] = (types[e.type] ?? 0) + 1;
    if (SPEECH.has(e.type) && e.actorId in speech) speech[e.actorId]++;
  }
  // A consult the provider answered with silence: the character's own no_op, never an engine fallback.
  let providerSilence = 0;
  let providerAnswers = 0;
  for (const e of committed) {
    if (e.type !== "private_motive_summary") continue;
    const p = e.payload ?? {};
    if (p.engineAuthored === true) continue;
    providerAnswers++;
    if (p.intentType === "no_op") providerSilence++;
  }
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return {
    agentPulses: agentIds.length * pulses,
    calls: sum(calls),
    callsByAgent: calls,
    speech: sum(speech),
    speechByAgent: speech,
    providerAnswers,
    providerSilence,
    fallbacks: artifact.fallbackCount,
    eventTypes: types,
    signalsPassed: artifact.passedSignals,
    signalsTotal: artifact.totalSignals,
    failed: artifact.signalResults.filter((r) => !r.skipped && !r.passed).map((r) => r.signal).sort(),
  };
}
