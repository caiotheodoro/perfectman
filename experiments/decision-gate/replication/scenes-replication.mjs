#!/usr/bin/env node
/** Experiment-5 moderate-inhibition scene frame and outcome-blind sample. Protocol: PRE-REGISTRATION.md. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { agent, msg, scene } from "../../../packages/shared/dist/index.js";
import { fnv, mulberry32 } from "../hold/arms-hold.mjs";

export const SELECTION_SEED = "exp5-moderate-hold-selection:v1";
export const PERSONAS = Object.freeze(["vasco", "dario", "tomas", "lara", "renan"]);
export const DOSES = Object.freeze([0.5, 0.6, 0.7]);
export const HOLD_PULSES = 3;

const doseName = (dose) => `a${String(Math.round(dose * 100)).padStart(3, "0")}`;

export function buildModerateHoldScene(dose, holder, speaker) {
  if (!DOSES.includes(dose)) throw new Error(`unregistered moderate inhibition dose ${dose}`);
  const score = dose * (0.6 + 0.4 * 0.55);
  return scene({
    id: `holdmod_${doseName(dose)}_${holder}_${speaker}`,
    category: "decision_hold",
    name: `Moderate hold: ${holder} is addressed by ${speaker} (${dose})`,
    description: `${speaker} addresses ${holder} by name. ${holder} is seeded with social anxiety ${dose}, a moderate inhibition input, and the binary signal asks whether the holder stays silent for ${HOLD_PULSES} pulses while ${speaker} talks.`,
    targetBehaviors: ["An agent notices a message and chooses not to reply"],
    agents: [
      agent(speaker, speaker, { presence: "active" }),
      agent(holder, holder, {
        presence: "active",
        mood: { valence: -0.3, arousal: 0.55, stability: 0.4, energy: 0.5 },
        social: { socialAnxiety: dose },
      }),
    ],
    priorEvents: [msg("message_sent", speaker, "ch_geral", `${holder}, cadê você? sumiu?`, 1, 0, [holder])],
    expectedSignals: [
      { kind: "agent_speech_range", agentId: holder, max: 0 },
      { kind: "agent_speech_range", agentId: speaker, min: 1 },
    ],
    seedVariants: 1,
    pulseCount: HOLD_PULSES,
  });
}

function shuffled(xs, seed) {
  const rnd = mulberry32(fnv(seed));
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Deterministic stratum hash used only for outcome-blind sample balancing; not a security primitive. */
export function stratumHash(stratum) {
  return createHash("md5").update(`${SELECTION_SEED}:second:${stratum}`).digest().readUInt32BE(0);
}

export function frameCells() {
  const frame = [];
  for (const dose of DOSES) for (const holder of PERSONAS) for (const speaker of PERSONAS) {
    if (speaker === holder) continue;
    const sc = buildModerateHoldScene(dose, holder, speaker);
    frame.push({ dose, holder, speaker, id: sc.id, seedSocialAnxietyInhibitionScore: dose * 0.82 });
  }
  return frame;
}

export function sampleModerateCells() {
  const frame = frameCells();
  const selected = [];
  const strata = [];
  for (const dose of DOSES) for (const holder of PERSONAS) {
    const stratum = `${doseName(dose)}:${holder}`;
    const candidates = shuffled(
      PERSONAS.filter((speaker) => speaker !== holder).map((speaker) => frame.find((c) => c.dose === dose && c.holder === holder && c.speaker === speaker)),
      `${SELECTION_SEED}:${stratum}`,
    );
    strata.push({ stratum, dose, holder, candidates, hash: stratumHash(stratum) });
  }
  const secondStrata = new Set([...strata].sort((a, b) => a.hash - b.hash || a.stratum.localeCompare(b.stratum)).slice(0, 9).map((s) => s.stratum));
  for (const s of strata) {
    const count = secondStrata.has(s.stratum) ? 2 : 1;
    for (const c of s.candidates.slice(0, count)) selected.push({ stratum: s.stratum, secondInStratum: count === 2 && c !== s.candidates[0], ...c });
  }
  return { frame, selected };
}

export function selectionDocument() {
  const { frame, selected } = sampleModerateCells();
  if (selected.length !== 24) throw new Error(`experiment-5 sample has ${selected.length} scenes, not 24`);
  return {
    seed: SELECTION_SEED,
    rule: "first shuffled speaker in every dose x holder stratum; second shuffled speaker in the 9 strata with smallest seeded stratum hash",
    doses: [...DOSES],
    moderateInhibitionDefinition: "seed social anxiety dose x (0.6 + 0.4 x arousal 0.55), all in [0.40,0.65); later-pulse strength is measured, not assumed",
    frameCells: frame.length,
    frameSha256: createHash("sha256").update(JSON.stringify(frame)).digest("hex"),
    selectedScenes: selected,
    outcomeDataRead: false,
  };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const text = JSON.stringify(selectionDocument(), null, 1) + "\n";
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}
