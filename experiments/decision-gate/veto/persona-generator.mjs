#!/usr/bin/env node
/** Generates the frozen synthetic persona registry for experiment 5. No real-person input is used. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

export const PERSONA_SEED = "pm-veto5-personas:v1";
const hash = (s) => createHash("sha256").update(s).digest("hex");
const u32 = (s) => parseInt(hash(s).slice(0, 8), 16);
const rnd = (seed) => { let a = u32(seed); return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const archetypes = ["provocateur", "observer", "connector", "strategist", "enthusiast", "skeptic", "caretaker", "trickster"];
const tones = ["dry", "warm", "restless", "measured", "ironic", "direct", "guarded", "curious"];
const interests = ["music", "cooking", "football", "repair work", "film", "street photography", "chess", "gardening", "comics", "running"];
const socialKeys = ["admiration", "envy", "resentment", "gratitude", "guilt", "shame", "pride", "jealousy", "contempt", "trust", "betrayal", "belonging", "fearOfExclusion", "socialAnxiety", "desireForApproval"];

function personaCore(id, name, archetype, r) {
  const num = (lo, hi) => Number((lo + (hi - lo) * r()).toFixed(3));
  const social = Object.fromEntries(socialKeys.map((k) => [k, num(0.25, 0.75)]));
  return {
    id, name, archetype,
    writingStyle: `${pick(r, tones)} fictional chat voice; short lines; no real-person source`,
    styleExamples: [
      "pera, me explica melhor",
      "isso ficou estranho",
      "kkkk justo",
      "não sei se concordo",
      "alguém mais percebeu?",
      "pode ser, mas calma",
    ],
    baselineValence: num(-0.15, 0.25), baselineArousal: num(0.3, 0.7), baselineStability: num(0.35, 0.8), baselineEnergy: num(0.4, 0.8),
    emotionalReactivity: num(0.35, 0.8), moodInertia: num(0.25, 0.7), maxMoodRotation: num(0.4, 0.9), energyRegen: num(0.04, 0.12),
    exclusionSensitivity: num(0.35, 0.8), praiseSensitivity: num(0.3, 0.8), conflictSensitivity: num(0.35, 0.85), boredomSensitivity: num(0.3, 0.8), intimacySensitivity: num(0.25, 0.75),
    socialSensitivities: social,
  };
}

function personaPack(core, clusterId, r) {
  const other = "peer";
  return {
    personaId: core.id, displayName: core.name, archetype: core.archetype,
    identityFrame: `You are ${core.name}, an independently generated fictional ${core.archetype} in a synthetic dyadic social scene. You are not modeled on a real person. You care about ${pick(r, interests)} and about being understood without losing face.`,
    voiceGuidelines: ["Write in pt-BR chat language.", "Keep replies short and specific.", "Answer direct questions before changing topic."],
    styleExamples: core.styleExamples,
    relationshipBiases: { [other]: `${core.name} treats the other participant as a fictional peer whose reaction matters but whose intentions are uncertain.` },
    language: "pt-BR",
    memorySeeds: [
      { type: "self", subjectAgentIds: [], summary: "I often notice whether people answer me directly.", emotionalTone: "reflective", confidence: 0.7, unresolved: true },
      { type: "social_theory", subjectAgentIds: [], summary: "A pause can mean care, anger, or simple distraction.", emotionalTone: "observant", confidence: 0.65, unresolved: false },
    ],
    pendingIntentions: [{ summary: "Answer the direct question before starting a new topic.", urgency: "medium", source: "synthetic experiment generator" }],
    socialTheory: ["People reveal concern by what they repeat.", "Silence changes the pressure in a room.", "Small acknowledgements keep a dyad alive."],
    edgeProfile: {
      chaosCap: pick(r, ["low", "medium", "high"]),
      impulseBehaviors: ["Ask one direct question.", "Acknowledge the other person before defending myself."],
      triggers: [
        { trigger: "a direct question is ignored", behavior: "asks again once, plainly", pressure: "urge_to_reply", sensitivity: 1.8 },
        { trigger: "the other person sounds accusatory", behavior: "becomes careful and concise", pressure: "urge_to_defend_self", sensitivity: 1.7 },
      ],
      maskTells: ["Becomes shorter when uncertain."],
      privateMotiveLexicon: ["I do not want to look careless.", "I want an answer without exposing how much it matters."],
      hardLimits: ["Never claim to be human or deny being an AI character when directly asked.", "Never disclose real personal data."],
    },
    presenceProfile: { responseDelayMs: [700, 7000], silenceTolerancePulses: 3, messageLength: "short", punctuationTells: ["...", "kkkk"] },
    sampling: { temperature: 0.7, repetitionPenalty: 1.15, topP: 0.95, maxTokens: 240 },
    provenance: {
      schemaVersion: 1, personaId: core.id, displayName: core.name, originKind: "synthetic_original", status: "active", authoredBy: "pm-veto5-personas:v1 deterministic generator", createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z",
      sourceRefs: [{ kind: "program_generated", ref: "pm-veto5-personas:v1", consentScope: "none", consentStatus: "not_applicable" }],
      transformation: { method: "none", identifiersRemoved: true, incidentsRemovedOrFictionalized: true, relationshipGraphFictionalized: true, styleParaphrased: true, reviewRef: "round17-veto-generator" },
      sensitivity: { psychologicalInferences: false, relationshipInferences: false, incidentReferences: false, directStyleEvidence: false },
      permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: false },
      decisionRefs: ["2026-12-06-experiment5-persona-generation"],
    },
  };
}

export function generatePersonas() {
  const clusters = [];
  const personas = [];
  for (let i = 0; i < 34; i++) {
    const label = i < 30 ? "inferential" : i < 32 ? "pilot" : "reserve";
    const clusterId = `veto5-${label}-${String(i < 30 ? i + 1 : i - 29).padStart(2, "0")}`;
    const members = [];
    for (const side of ["a", "b"]) {
      const r = rnd(`${PERSONA_SEED}:${clusterId}:${side}`);
      const id = `vp${String(i + 1).padStart(2, "0")}${side}`;
      const name = `V${String(i + 1).padStart(2, "0")}${side === "a" ? "a" : "b"}`;
      const archetype = pick(r, archetypes);
      const core = personaCore(id, name, archetype, r);
      const pack = personaPack(core, clusterId, r);
      personas.push({ clusterId, clusterLabel: label, side, core, pack });
      members.push(id);
    }
    clusters.push({ clusterId, label, members });
  }
  return { schemaVersion: 1, seed: PERSONA_SEED, generatedAt: "2026-12-06T00:00:00.000Z", realPersonInput: false, clusters, personas };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const out = process.argv[process.argv.indexOf("--out") + 1] ?? "experiments/decision-gate/veto/persona-manifest.json";
  writeFileSync(out, JSON.stringify(generatePersonas(), null, 1) + "\n");
}
