/**
 * Arms and decision mutants for the decision-hold scenes (packages/shared/src/scenarios/decision-holds.ts).
 * Protocol: PRE-REGISTRATION.md in this folder. The arms of experiments 1 and 2 live in ../arms.mjs,
 * which is frozen; this file imports from it and changes nothing there.
 *
 * Every arm here is a function (scenario) => [scenario, runner options]. `blind: true` composes the
 * arm with `blindProvider`, so the provider is handed a step with no inhibitions and no inhibition
 * descriptions. With a blind provider the engine's decision is the only place inhibition can act.
 */
import { blindProvider, fnv, hashedSeed, outcomes } from "../arms.mjs";

export { blindProvider, fnv, hashedSeed, outcomes };

const act = (r) => ({ outcome: "act", needsLLM: true, initiativeProceed: r.decision.initiativeProceed, privateMotiveSeed: r.decision.privateMotiveSeed });
const hold = { outcome: "no_op", needsLLM: false, initiativeProceed: false, privateMotiveSeed: "" };
const withDecision = (r, decision) => ({ ...r, decision, noOpRecord: null, operatorMetrics: { ...r.operatorMetrics, llmCallsMade: decision.needsLLM ? 1 : 0 } });
const coin = (s, snap) => fnv(`${s.seed}:${snap.agentState.agentId}:${snap.pulseIndex}`) % 2 === 0;

/** name -> { ablation?, pulseLimit?, wrap?: (scenario) => (result, snapshot) => result, about } */
export const DECISION_VARIANTS = {
  engine: { about: "the engine's decision, unchanged" },
  "always-act": { about: "every agent acts and consults the model on every pulse", wrap: () => (r) => withDecision(r, act(r)) },
  "coin-act": { about: "act or hold by a fixed coin on run seed, agent and pulse", wrap: (s) => (r, snap) => withDecision(r, coin(s, snap) ? act(r) : hold) },
  "never-act": { about: "every agent holds on every pulse", wrap: () => (r) => withDecision(r, hold) },
  "zero-pulse": { about: "the engine is never stepped", pulseLimit: 0 },
  "inhibitions-off": { about: "computeInhibitions is skipped", ablation: { inhibitions: true } },
  "decision-blind": { about: "resolveDecision is given no inhibitions; they are still computed", ablation: { inhibitionsDecisionOnly: true } },
  "noop-branch-acts": {
    about: "a hold the decision attributes to an inhibition (motive seed noop-*) becomes an act",
    wrap: () => (r) => (r.decision.outcome === "no_op" && String(r.decision.privateMotiveSeed ?? "").startsWith("noop-") ? withDecision(r, act(r)) : r),
  },
  "any-hold-acts": {
    about: "every no_op or delay becomes an act; acts are unchanged",
    wrap: () => (r) => (r.decision.outcome === "act" ? r : withDecision(r, act(r))),
  },
  inverted: {
    about: "act becomes hold and hold becomes act",
    wrap: () => (r) => withDecision(r, r.decision.outcome === "act" ? hold : act(r)),
  },
};

/** Build one arm. `blind` hides inhibition from the provider after the decision variant has been applied. */
export function arm(variant, { blind }) {
  const v = DECISION_VARIANTS[variant];
  if (!v) throw new Error(`unknown decision variant ${variant}`);
  return (s) => {
    const w = v.wrap ? v.wrap(s) : null;
    const stepWrap = blind ? (r, snap) => blindProvider(w ? w(r, snap) : r) : w;
    return [s, { ...(v.ablation ? { ablation: v.ablation } : {}), ...(v.pulseLimit !== undefined ? { pulseLimit: v.pulseLimit } : {}), ...(stepWrap ? { stepWrap } : {}) }];
  };
}

/** Arms of experiment 3, by the name used in rows. */
export const HOLD_ARMS = {
  engine: arm("engine", { blind: false }),
  "engine-blind": arm("engine", { blind: true }),
  "always-act": arm("always-act", { blind: false }),
  "always-act-blind": arm("always-act", { blind: true }),
  "coin-act": arm("coin-act", { blind: false }),
  "coin-act-blind": arm("coin-act", { blind: true }),
  "never-act": arm("never-act", { blind: true }),
  "zero-pulse": arm("zero-pulse", { blind: true }),
  "inhibitions-off": arm("inhibitions-off", { blind: true }),
  "decision-blind": arm("decision-blind", { blind: true }),
  "noop-branch-acts": arm("noop-branch-acts", { blind: true }),
  "any-hold-acts": arm("any-hold-acts", { blind: true }),
  inverted: arm("inverted", { blind: true }),
};

/** Mutants of the decision stage the hold gate must reject; `engine-blind` is the one arm it must accept. */
export const GATE_MUTANTS = ["always-act", "coin-act", "never-act", "zero-pulse", "inhibitions-off", "decision-blind", "noop-branch-acts", "any-hold-acts", "inverted"];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The order the arms of one (scene, replicate) are run in: a Fisher-Yates shuffle seeded by scene and replicate. */
export function armOrder(arms, sceneId, rep) {
  const rnd = mulberry32(fnv(`hold-order:${sceneId}:${rep}`));
  const out = [...arms];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** One row of a hold run: ../arms.mjs `outcomes` plus the per-role numbers the hold analysis reads. */
export function holdRow(scenario, roles, artifact, pulses) {
  const o = outcomes(scenario, artifact, pulses);
  const holderSpeech = o.speechByAgent[roles.holder] ?? 0;
  const speakerSpeech = o.speechByAgent[roles.speaker] ?? 0;
  return {
    ...o,
    holder: roles.holder,
    speaker: roles.speaker,
    holderSpeech,
    speakerSpeech,
    holderCalls: o.callsByAgent[roles.holder] ?? 0,
    speakerCalls: o.callsByAgent[roles.speaker] ?? 0,
    holdPass: o.signalsTotal > 0 && o.signalsPassed === o.signalsTotal ? 1 : 0,
  };
}
