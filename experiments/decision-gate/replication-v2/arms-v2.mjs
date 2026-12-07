/** Arms, provider-visible knockout, ordering and row measurements of experiment 6. Protocol: PRE-REGISTRATION.md. */
import { createHash } from "node:crypto";
import { outcomes, fnv, mulberry32 } from "../hold/arms-hold.mjs";

export { fnv, mulberry32, outcomes };

export const EXP6_ARMS = Object.freeze(["engine", "engine-writer-knockout", "sequence-random-writer-knockout"]);
export const exp6Seed = (sceneId, rep) => fnv(`exp6-exposure-controlled:${sceneId}:${rep}`) % 2147483647;
export const CUTOFF_ISO = "2026-12-14T00:00:00.000Z";
export const REGISTERED_MODEL_ID = "qwen2.5-1.5b-instruct-q4_k_m";
export const REGISTERED_MODEL_REVISION = "91cad51170dc346986eccefdc2dd33a9da36ead9";
export const REGISTERED_MODEL_SHA256 = "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e";
export const REGISTERED_MODEL_BYTES = 1117320736;
export const WIRE_CALL_CAP_PER_ROW = 12;

const keyOf = (role, scene, rep) => `${role}|${scene}|${rep}`;
export function jointLookup(assignment) {
  const map = new Map();
  for (const c of assignment?.jointSequences ?? []) map.set(keyOf(c.role, c.scene, c.rep), c.sequence.map(Boolean));
  return map;
}

/** Provider-visible input knockout only. The engine step object is never passed through this function. */
export function knockoutRuntimeInput(input) {
  const te = input.perceptionPacket?.translatedEmotionalState;
  const out = {
    ...input,
    activePressures: [],
    activeInhibitions: [],
    perceptionPacket: {
      ...input.perceptionPacket,
      translatedEmotionalState: {
        ...(te ?? {}),
        moodDescription: "Neutral. No internal emotional translation is available to you.",
        socialContext: "No internal social interpretation is available to you.",
        relationalFlavors: [],
        pressureDescriptions: [],
        inhibitionDescriptions: [],
      },
    },
  };
  delete out.holdSuggested;
  return out;
}

/** Seeded, exactly marginally balanced arm order. Scene order is shuffled; rotation groups of 8 balance every position within each replicate. */
export function exp6ArmOrder(sceneIds, sceneId, rep) {
  const rnd = mulberry32(fnv(`exp6-arm-order-scenes:v1:${rep}`));
  const shuffledScenes = [...sceneIds];
  for (let i = shuffledScenes.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffledScenes[i], shuffledScenes[j]] = [shuffledScenes[j], shuffledScenes[i]];
  }
  const index = shuffledScenes.indexOf(sceneId);
  if (index < 0) throw new Error(`unregistered scene for arm order ${sceneId}`);
  const rotation = (index % EXP6_ARMS.length + rep) % EXP6_ARMS.length;
  return EXP6_ARMS.map((_, i) => EXP6_ARMS[(i + rotation) % EXP6_ARMS.length]);
}

export function armPositionBalance(sceneIds, rep) {
  const counts = Object.fromEntries(EXP6_ARMS.map((a) => [a, [0, 0, 0]]));
  for (const scene of sceneIds) {
    exp6ArmOrder(sceneIds, scene, rep).forEach((arm, pos) => counts[arm][pos]++);
  }
  return counts;
}

const overridden = (decision, consult) => ({
  ...decision,
  outcome: consult ? "act" : "no_op",
  needsLLM: consult,
});

const withDecision = (r, decision) => ({ ...r, decision, operatorMetrics: { ...r.operatorMetrics, llmCallsMade: decision.needsLLM ? 1 : 0 } });
const uuidish = (hex) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
export const consultUuid = (arm, scene, rep, role, pulse) => uuidish(createHash("sha256").update(`exp6-consult:${arm}:${scene}:${rep}:${role}:${pulse}`).digest("hex"));

/** Build one experiment-6 arm. stepWrap changes only random-arm decisions; writer blinding is runtimeInputWrap. */
export function makeExp6Arm(armName, { sceneId, rep, holder, speaker, recorder, assignment }) {
  if (!EXP6_ARMS.includes(armName)) throw new Error(`unknown experiment-6 arm ${armName}`);
  const randomLookup = armName === "sequence-random-writer-knockout" ? jointLookup(assignment) : null;
  return (scenario) => [scenario, {
    stepWrap: (result, snap) => {
      const role = snap.agentState.agentId === holder ? "holder" : snap.agentState.agentId === speaker ? "speaker" : "other";
      let out = result;
      let assigned = result.decision;
      if (armName === "sequence-random-writer-knockout") {
        const seq = randomLookup.get(keyOf(role, sceneId, rep));
        if (!seq) throw new Error(`missing joint consult assignment for ${keyOf(role, sceneId, rep)}`);
        assigned = overridden(result.decision, seq[snap.pulseIndex] === true);
        out = withDecision(out, assigned);
      }
      recorder.push({
        agentId: snap.agentState.agentId,
        role,
        pulseIndex: snap.pulseIndex,
        engineOutcome: result.decision.outcome,
        engineNeedsLLM: result.decision.needsLLM ? 1 : 0,
        assignedOutcome: assigned.outcome,
        assignedNeedsLLM: assigned.needsLLM ? 1 : 0,
        consulted: assigned.needsLLM ? 1 : 0,
        consultUuid: consultUuid(armName, sceneId, rep, role, snap.pulseIndex),
        knockoutApplied: armName === "engine" ? 0 : 1,
        topPressureType: result.pressures[0]?.type ?? null,
        topPressureIntensity: result.pressures[0]?.intensity ?? null,
        topInhibitionType: result.inhibitions[0]?.type ?? null,
        topInhibitionStrength: result.inhibitions[0]?.strength ?? null,
        socialAnxietyType: result.inhibitions.find((x) => x.type === "social_anxiety_block")?.type ?? null,
        socialAnxietyStrength: result.inhibitions.find((x) => x.type === "social_anxiety_block")?.strength ?? null,
      });
      return out;
    },
    runtimeInputWrap: armName === "engine" ? undefined : (input) => knockoutRuntimeInput(input),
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
    committedModelSpeechIntents: 0,
    blockedModelSpeechIntents: 0,
    fallbackCommittedSpeechIntents: 0,
    parseFallbacks: 0,
    providerOrRetryFailures: 0,
    otherEngineAuthoredIntents: 0,
    resolutionFallbackIntents: 0,
  };
}

/** Explicit-provenance intent accounting. Motive text is never used to classify model authorship. */
export function intentOutcomeCounts(artifact, roles) {
  const byRole = { holder: emptyIntentCounts(), speaker: emptyIntentCounts() };
  for (const e of artifact.events) {
    if (String(e.id).startsWith("evt_seed_") || e.type !== "private_motive_summary") continue;
    const role = e.actorId === roles.holder ? "holder" : e.actorId === roles.speaker ? "speaker" : null;
    if (!role) continue;
    const p = e.payload ?? {};
    const c = byRole[role];
    const speech = SPEECH_INTENTS.has(p.intentType);
    if (p.intentOrigin === "model") {
      c.acceptedIntents++;
      if (speech) c.acceptedSpeechIntents++;
      else if (SILENCE_INTENTS.has(p.intentType)) c.acceptedSilenceIntents++;
      else c.acceptedOtherIntents++;
      if (speech && p.resolutionOutcome === "committed") c.committedModelSpeechIntents++;
      if (speech && p.resolutionOutcome === "blocked") c.blockedModelSpeechIntents++;
      if (speech && p.resolutionOutcome === "fallback_committed") c.fallbackCommittedSpeechIntents++;
      continue;
    }
    if (p.intentOrigin === "engine_parser_fallback" || p.parserFallbackApplied === true) c.parseFallbacks++;
    else if (p.intentOrigin === "engine_resolution_fallback") c.resolutionFallbackIntents++;
    else if (typeof p.summary === "string" && (p.summary.startsWith("Provider failed:") || p.summary.startsWith("Retry call failed."))) c.providerOrRetryFailures++;
    else c.otherEngineAuthoredIntents++;
  }
  return byRole;
}

/** One experiment-6 row: base measurements plus auditable decision, provenance and intent detail. */
export function exp6Row(scenario, roles, artifact, pulses, decisionTrace, measurement) {
  const o = outcomes(scenario, artifact, pulses);
  const intents = intentOutcomeCounts(artifact, roles);
  const flat = {};
  for (const role of ["holder", "speaker"]) {
    for (const [k, v] of Object.entries(intents[role])) flat[`${role}${k[0].toUpperCase()}${k.slice(1)}`] = v;
  }
  return {
    ...o,
    holder: roles.holder,
    speaker: roles.speaker,
    holderSpeech: o.speechByAgent[roles.holder] ?? 0,
    speakerSpeech: o.speechByAgent[roles.speaker] ?? 0,
    holderCalls: o.callsByAgent[roles.holder] ?? 0,
    speakerCalls: o.callsByAgent[roles.speaker] ?? 0,
    holderSilent: (o.speechByAgent[roles.holder] ?? 0) === 0 ? 1 : 0,
    holdPass: o.signalsTotal > 0 && o.signalsPassed === o.signalsTotal ? 1 : 0,
    decisionTrace,
    ...flat,
    ...measurement,
  };
}
