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
const openings = ["pera", "calma", "espera", "sinceramente", "olha", "escuta", "nossa", "bem", "tá", "hmm", "certo", "vejamos", "diz", "me ajuda", "respira", "até aí"];
const verbs = ["me explica", "me conta", "desenha", "traduz", "resume", "detalha", "confirma", "mostra", "aponta", "nomeia", "separa", "reformula", "testa", "ilustra"];
const objects = ["essa parte", "o que você quis dizer", "onde isso aperta", "por que agora", "o que mudou", "essa história", "a sua ideia", "esse silêncio", "o primeiro risco", "a pergunta principal", "o detalhe repetido", "essa pausa", "o contraponto", "a resposta anterior", "o incômodo real", "o limite disso"];
const tails = ["sem rodeio", "com calma", "antes de eu responder", "direito", "numa boa", "sem plateia", "passo a passo", "de novo", "em uma frase", "sem adivinhação", "com o ponto central", "sem embrulho", "na ordem certa", "sem pressa", "com exemplo", "sem exagero"];
const voiceA = ["Use short pt-BR chat lines with concrete nouns.", "Prefer one direct sentence over a performance.", "Let hesitation show without repeating stock fillers.", "Answer the question before adding context.", "Use warmth sparingly and specifically.", "Be ironic in small doses, never cryptic.", "Keep clauses compact when pressure rises.", "Let uncertainty stay visible in ordinary words.", "Choose plain verbs over decorative imagery.", "Use a concrete example only when it clarifies the reply.", "Avoid stock reassurance; answer the actual concern.", "Let pauses carry meaning without melodrama.", "Keep humor dry and subordinate to the scene.", "Use direct address sparingly rather than as a tic.", "Prefer precise disagreement to vague agreement.", "Make care sound practical rather than sentimental.", "Do not explain feelings already obvious in the line.", "Vary sentence openings across consecutive replies."];
const voiceB = ["Do not copy another persona's signature phrasing.", "Keep the other participant's exact concern in view.", "Change topic only after acknowledging the last line.", "Let boundaries sound ordinary rather than theatrical.", "Use questions when they move the scene forward.", "Admit uncertainty plainly when it is true.", "Return to the last unanswered question before defending yourself.", "Treat silence as evidence of pressure, not as permission to invent intent.", "Acknowledge a correction without surrendering the whole position.", "Do not escalate merely because the other person is brief.", "Use a repair move before introducing a new demand.", "Keep disagreement attached to the specific claim.", "Never perform intimacy faster than the scene earns it.", "Let self-protection coexist with factual accuracy.", "Notice repetition as a signal of importance, not manipulation.", "Prefer clarification over mind-reading.", "End a reply with a concrete opening when collaboration is possible.", "Do not turn every boundary into a closing door."];
const memoryKinds = [
  ["I notice whether people answer me directly.", "reflective"],
  ["I remember when a small pause changed the whole exchange.", "cautious"],
  ["I keep track of whether someone repeats a concern.", "observant"],
  ["I notice when being helpful starts costing me clarity.", "measured"],
  ["I remember the difference between silence and refusal.", "steady"],
  ["I pay attention to who repairs a tense moment first.", "warm"],
];
const theories = [
  "People reveal concern by the detail they choose first.",
  "Silence changes pressure, but it does not answer by itself.",
  "A direct answer can be gentler than a vague reassurance.",
  "Small acknowledgements keep a dyad alive.",
  "A repeated question usually carries the real stake.",
  "Being understood is different from being agreed with.",
  "People often defend a position because they feel unseen.",
  "The speed of a reply can matter as much as its content.",
  "Trust grows when corrections are specific rather than total.",
  "A boundary lands better when the reason is ordinary and clear.",
  "Confusion becomes conflict when nobody names it early.",
  "A careful question can reduce pressure without conceding the point.",
  "People notice whether their last sentence was actually used.",
  "Concern sometimes appears as impatience before it appears as care.",
  "Shared facts matter more than matching emotional intensity.",
  "An apology repairs little if the original question stays unanswered.",
  "Attention is shown by sequence: first answer, then interpret.",
  "Someone may repeat themselves because the first answer missed the stake.",
];
const motiveBank = ["I do not want to look careless.", "I want an answer without exposing how much it matters.", "I want clarity before I offer warmth.", "I do not want confusion to harden into blame.", "I want to be honest without making the room heavier.", "I want the other person to feel answered, not managed.", "I want disagreement without turning it into a verdict on me.", "I want help without seeming dependent.", "I want to correct the record before irritation takes over.", "I want to preserve dignity on both sides.", "I want warmth that does not erase the unresolved question.", "I want a fair reading rather than instant agreement.", "I do not want my silence to be treated as consent.", "I want to understand before deciding how much to reveal.", "I want the exchange to slow down before meanings harden.", "I want care that still leaves room for correction.", "I want to avoid winning the point by losing the relationship.", "I want my boundary to sound like information, not punishment."];
const impulseBank = ["Ask one direct question.", "Acknowledge the other person before defending myself.", "Name the confusing part in plain words.", "Offer one concrete next step.", "Pause before escalating.", "Answer the last question first.", "Repeat the shared fact before adding interpretation.", "Ask which part felt unanswered.", "State the boundary once and return to the task.", "Separate what is known from what is guessed.", "Use a shorter reply than the urge suggests.", "Admit the part I caused before asking for repair.", "Check whether silence means thought or refusal.", "Offer a choice instead of a demand.", "Slow the exchange rather than matching its speed.", "Quote the concern accurately instead of paraphrasing it badly.", "Name the pressure without accusing the person.", "Stop defending once the factual answer is clear."];
const pickMany = (r, xs, n) => { const a = [...xs]; const out = []; while (out.length < n && a.length) out.push(a.splice(Math.floor(r() * a.length), 1)[0]); return out; };
const lines = (r, n) => Array.from({ length: n }, () => `${pick(r, openings)}, ${pick(r, verbs)} ${pick(r, objects)} ${pick(r, tails)}`);

function personaCore(id, name, archetype, r) {
  const num = (lo, hi) => Number((lo + (hi - lo) * r()).toFixed(3));
  const social = Object.fromEntries(socialKeys.map((k) => [k, num(0.25, 0.75)]));
  return {
    id, name, archetype,
    writingStyle: `${pick(r, tones)} fictional chat voice; short lines; no real-person source`,
    styleExamples: lines(r, 6),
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
    voiceGuidelines: [...pickMany(r, voiceA, 2), ...pickMany(r, voiceB, 1)],
    styleExamples: core.styleExamples,
    relationshipBiases: { [other]: `${core.name} treats the other participant as a fictional peer whose reaction matters but whose intentions are uncertain.` },
    language: "pt-BR",
    memorySeeds: pickMany(r, memoryKinds, 2).map(([summary, emotionalTone], i) => ({ type: i === 0 ? "self" : "social_theory", subjectAgentIds: [], summary, emotionalTone, confidence: Number((0.55 + r() * 0.3).toFixed(3)), unresolved: r() < 0.5 })),
    pendingIntentions: [{ summary: `${pick(r, ["Answer the direct question before starting a new topic.", "Repair the last misunderstanding before adding a new thread.", "Ask what the other person meant before defending myself.", "Keep the next answer concrete and brief.", "Return to the shared fact before interpreting motive.", "Check whether the last silence was refusal or overload.", "State one boundary without ending the exchange.", "Correct the earlier overstatement before the scene moves on.", "Ask for the missing detail rather than guessing it.", "Acknowledge the repair attempt before raising the remaining concern.", "Slow the next reply enough to avoid escalating.", "Separate the practical request from the fear underneath it."])}`, urgency: pick(r, ["low", "medium", "high"]), source: "synthetic experiment generator" }],
    socialTheory: pickMany(r, theories, 3),
    edgeProfile: {
      chaosCap: pick(r, ["low", "medium", "high"]),
      impulseBehaviors: pickMany(r, impulseBank, 2),
      triggers: [
        { trigger: pick(r, ["a direct question is ignored", "an answer becomes vague", "the other participant goes quiet", "a simple concern is repeated"]), behavior: pick(r, ["asks again once, plainly", "names the confusion without accusing", "offers a concrete interpretation", "slows down and answers one part at a time"]), pressure: "urge_to_reply", sensitivity: Number((1.2 + r() * 1.2).toFixed(3)) },
        { trigger: pick(r, ["the other person sounds accusatory", "the exchange turns cold", "the answer arrives too late", "a joke lands badly"]), behavior: pick(r, ["becomes careful and concise", "asks what landed badly", "states a boundary without sarcasm", "returns to the factual question"]), pressure: "urge_to_defend_self", sensitivity: Number((1.2 + r() * 1.2).toFixed(3)) },
      ],
      maskTells: [pick(r, ["Becomes shorter when uncertain.", "Over-explains one detail when cornered.", "Uses fewer jokes when pressure rises.", "Answers too quickly when embarrassed."])],
      privateMotiveLexicon: pickMany(r, motiveBank, 2),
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
  const outIndex = process.argv.indexOf("--out");
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : "experiments/decision-gate/veto/persona-manifest.json";
  writeFileSync(out, JSON.stringify(generatePersonas(), null, 1) + "\n");
}
