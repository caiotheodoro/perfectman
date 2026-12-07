/** Arms and row measurements of experiment 5. Protocol: PRE-REGISTRATION.md. */
import { outcomes, fnv, mulberry32 } from "../hold/arms-hold.mjs";

export { fnv, mulberry32, outcomes };

export const REPLICATION_ARMS = Object.freeze(["engine", "engine-input-knockout", "matched-random-input-knockout"]);
export const replicationSeed = (sceneId, rep) => fnv(`exp5-decision-hold:${sceneId}:${rep}`) % 2147483647;

const act = (r) => ({ outcome: "act", needsLLM: true, initiativeProceed: r.decision.initiativeProceed, privateMotiveSeed: r.decision.privateMotiveSeed });
const hold = { outcome: "no_op", needsLLM: false, initiativeProceed: false, privateMotiveSeed: "" };
const withDecision = (r, decision) => ({ ...r, decision, noOpRecord: null, operatorMetrics: { ...r.operatorMetrics, llmCallsMade: decision.needsLLM ? 1 : 0 } });

/** Remove the direct inputs to resolveDecision from what the provider reads, after that decision is fixed. */
export const decisionInputKnockout = (r) => ({
  ...r,
  pressures: [],
  inhibitions: [],
  perceptionPacket: {
    ...r.perceptionPacket,
    translatedEmotionalState: {
      ...r.perceptionPacket.translatedEmotionalState,
      pressureDescriptions: [],
      inhibitionDescriptions: [],
    },
  },
});

/** Seeded Fisher-Yates arm order for one scene/replicate. */
export function armOrder(arms, sceneId, rep) {
  const rnd = mulberry32(fnv(`exp5-arm-order:${sceneId}:${rep}`));
  const out = [...arms];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const keyOf = (role, pulse, scene, rep) => `${role}|${pulse}|${scene}|${rep}`;

export function assignmentLookup(assignment) {
  const map = new Map();
  for (const c of assignment?.cells ?? []) map.set(keyOf(c.role, c.pulse, c.scene, c.rep), c.consult === true);
  return map;
}

/**
 * Build one experiment-5 arm for one row. The recorder is row-local and receives the pre-override
 * engine decision plus the post-override assigned decision for every agent pulse.
 */
export function makeReplicationArm(armName, { sceneId, rep, holder, speaker, recorder, assignment }) {
  if (!REPLICATION_ARMS.includes(armName)) throw new Error(`unknown experiment-5 arm ${armName}`);
  const randomLookup = armName === "matched-random-input-knockout" ? assignmentLookup(assignment) : null;
  return (scenario) => [scenario, {
    stepWrap: (result, snap) => {
      const role = snap.agentState.agentId === holder ? "holder" : snap.agentState.agentId === speaker ? "speaker" : "other";
      let out = result;
      if (armName === "matched-random-input-knockout") {
        const consult = randomLookup.get(keyOf(role, snap.pulseIndex, sceneId, rep));
        if (consult === undefined) throw new Error(`missing consult assignment for ${keyOf(role, snap.pulseIndex, sceneId, rep)}`);
        out = withDecision(out, consult ? act(out) : hold);
      }
      if (armName !== "engine") out = decisionInputKnockout(out);
      recorder.push({
        agentId: snap.agentState.agentId,
        role,
        pulseIndex: snap.pulseIndex,
        engineOutcome: result.decision.outcome,
        engineNeedsLLM: result.decision.needsLLM ? 1 : 0,
        assignedOutcome: out.decision.outcome,
        assignedNeedsLLM: out.decision.needsLLM ? 1 : 0,
        consulted: out.decision.needsLLM ? 1 : 0,
        knockoutApplied: armName === "engine" ? 0 : 1,
        topPressureType: result.pressures[0]?.type ?? null,
        topPressureIntensity: result.pressures[0]?.intensity ?? null,
        topInhibitionType: result.inhibitions[0]?.type ?? null,
        topInhibitionStrength: result.inhibitions[0]?.strength ?? null,
      });
      return out;
    },
  }];
}

const SPEECH_INTENTS = new Set(["send_message", "reply_to_message"]);
const SILENCE_INTENTS = new Set(["no_op", "delay_response"]);

function emptyIntentCounts() {
  return {
    acceptedIntents: 0,
    acceptedSpeechIntents: 0,
    acceptedSilenceIntents: 0,
    acceptedOtherIntents: 0,
    parseFallbacks: 0,
    providerOrRetryFailures: 0,
    otherEngineAuthoredIntents: 0,
  };
}

/** Per-role model-intent/fallback counts read from committed private_motive_summary events. */
export function intentOutcomeCounts(artifact, roles) {
  const byRole = { holder: emptyIntentCounts(), speaker: emptyIntentCounts() };
  for (const e of artifact.events) {
    if (String(e.id).startsWith("evt_seed_") || e.type !== "private_motive_summary") continue;
    const role = e.actorId === roles.holder ? "holder" : e.actorId === roles.speaker ? "speaker" : null;
    if (!role) continue;
    const p = e.payload ?? {};
    const c = byRole[role];
    if (p.engineAuthored !== true) {
      c.acceptedIntents++;
      if (SPEECH_INTENTS.has(p.intentType)) c.acceptedSpeechIntents++;
      else if (SILENCE_INTENTS.has(p.intentType)) c.acceptedSilenceIntents++;
      else c.acceptedOtherIntents++;
      continue;
    }
    const summary = typeof p.summary === "string" ? p.summary : "";
    if (summary.startsWith("Fallback applied:")) c.parseFallbacks++;
    else if (summary.startsWith("Provider failed:") || summary.startsWith("Retry call failed.")) c.providerOrRetryFailures++;
    else c.otherEngineAuthoredIntents++;
  }
  return byRole;
}

/** One experiment-5 row: the experiment-4 base measurements plus auditable decision and intent detail. */
export function replicationRow(scenario, roles, artifact, pulses, decisionTrace) {
  const o = outcomes(scenario, artifact, pulses);
  const holderSpeech = o.speechByAgent[roles.holder] ?? 0;
  const speakerSpeech = o.speechByAgent[roles.speaker] ?? 0;
  const intents = intentOutcomeCounts(artifact, roles);
  const flat = {};
  for (const role of ["holder", "speaker"]) {
    for (const [k, v] of Object.entries(intents[role])) flat[`${role}${k[0].toUpperCase()}${k.slice(1)}`] = v;
  }
  return {
    ...o,
    holder: roles.holder,
    speaker: roles.speaker,
    holderSpeech,
    speakerSpeech,
    holderCalls: o.callsByAgent[roles.holder] ?? 0,
    speakerCalls: o.callsByAgent[roles.speaker] ?? 0,
    holdPass: o.signalsTotal > 0 && o.signalsPassed === o.signalsTotal ? 1 : 0,
    decisionTrace,
    ...flat,
  };
}
