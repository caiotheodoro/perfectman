/**
 * Arms of the experiment-5 replication prefreeze build. This file composes
 * experiment 3/4 arm machinery without editing their frozen files.
 *
 * `yoked-random` is not a fixed arm object because its per-agent consult counts
 * are read from the already written paired engine row. It consults each agent
 * exactly that many times at seeded random pulse positions.
 */
import { DECISION_VARIANTS, HOLD_ARMS, armOrder, fnv, mulberry32 } from "../hold/arms-hold.mjs";
import { SAMPLED_ARMS } from "../sampled/arms-sampled.mjs";

export { fnv, mulberry32 };

const actWrap = DECISION_VARIANTS["always-act"].wrap();
const holdWrap = DECISION_VARIANTS["never-act"].wrap();

function shuffledPulseOrder({ sceneId, rep, model, agentId, pulses }) {
  const rnd = mulberry32(fnv(`yoked:${sceneId}:${rep}:${model}:${agentId}`));
  const order = Array.from({ length: pulses }, (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Consult each agent exactly counts[agentId] times, at seeded random pulses. */
export function yokedRandom(counts, { sceneId, rep, model, pulses }) {
  const slots = {};
  for (const [agentId, k] of Object.entries(counts)) {
    if (!Number.isInteger(k) || k < 0 || k > pulses) throw new Error(`invalid yoked count ${k} for ${agentId}`);
    slots[agentId] = new Set(shuffledPulseOrder({ sceneId, rep, model, agentId, pulses }).slice(0, k));
  }
  return (s) => [s, {
    stepWrap: (r, snap) => (slots[snap.agentState.agentId]?.has(snap.pulseIndex) ? actWrap(r) : holdWrap(r)),
  }];
}

/** Fixed replication arms; yoked-random is constructed per paired engine row. */
export const REPLICATION_ARMS = { ...SAMPLED_ARMS, "never-act": HOLD_ARMS["never-act"] };
export const REPLICATION_ARM_NAMES = Object.freeze(["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"]);

/** Arm order of experiment 4 with yoked-random moved immediately after engine. */
export function replicationOrder(arms, sceneId, rep) {
  const order = armOrder(arms.filter((a) => a !== "yoked-random"), sceneId, rep);
  if (!arms.includes("yoked-random")) return order;
  const at = order.indexOf("engine");
  if (at < 0) throw new Error(`replication order for ${sceneId} rep ${rep} has no engine arm`);
  return [...order.slice(0, at + 1), "yoked-random", ...order.slice(at + 1)];
}

/** Exposed for tests: the seeded pulse slots inside yokedRandom. */
export function yokedSlots({ sceneId, rep, model, agentId, pulses, count }) {
  return shuffledPulseOrder({ sceneId, rep, model, agentId, pulses }).slice(0, count);
}
