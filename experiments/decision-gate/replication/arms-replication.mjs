/** Experiment-5 arm composition. This file copies no frozen decision logic. */
import { DECISION_VARIANTS, HOLD_ARMS, armOrder, fnv, mulberry32, holdRow, hashedSeed } from "../hold/arms-hold.mjs";
import { SAMPLED_ARMS } from "../sampled/arms-sampled.mjs";

export { armOrder, fnv, mulberry32, holdRow, hashedSeed };

const actWrap = DECISION_VARIANTS["always-act"].wrap();
const holdWrap = DECISION_VARIANTS["never-act"].wrap();

/** Consult each agent exactly counts[agentId] times, at seeded random pulse indices. */
export function yokedRandom(counts, { sceneId, rep, model, pulses }) {
  const slots = {};
  for (const [agentId, k] of Object.entries(counts)) {
    const rnd = mulberry32(fnv(`yoked:${sceneId}:${rep}:${model}:${agentId}`));
    const order = Array.from({ length: pulses }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    slots[agentId] = new Set(order.slice(0, k));
  }
  return (s) => [s, {
    stepWrap: (r, snap) => (slots[snap.agentState.agentId]?.has(snap.pulseIndex) ? actWrap(r) : holdWrap(r)),
  }];
}

/** Exported for tests: the exact slots chosen before a run. */
export function yokedSlots(counts, { sceneId, rep, model, pulses }) {
  const arm = yokedRandom(counts, { sceneId, rep, model, pulses });
  const probe = [];
  const [, opts] = arm({});
  for (const [agentId, k] of Object.entries(counts)) {
    for (let pulseIndex = 0; pulseIndex < pulses; pulseIndex++) {
      const r = { decision: { outcome: "no_op", needsLLM: false, initiativeProceed: false, privateMotiveSeed: "" }, operatorMetrics: {} };
      const out = opts.stepWrap(r, { agentState: { agentId }, pulseIndex });
      probe.push({ agentId, pulseIndex, consult: out.decision.needsLLM === true, planned: k });
    }
  }
  return probe;
}

export const REPLICATION_ARMS = { ...SAMPLED_ARMS, "never-act": HOLD_ARMS["never-act"] };
export const REPLICATION_ARM_NAMES = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];

export function replicationOrder(arms, sceneId, rep) {
  const order = armOrder(arms.filter((a) => a !== "yoked-random"), sceneId, rep);
  if (!arms.includes("yoked-random")) return order;
  const at = order.indexOf("engine");
  return [...order.slice(0, at + 1), "yoked-random", ...order.slice(at + 1)];
}
