#!/usr/bin/env node
/** Experiment-6 scene frame and outcome-blind balanced sample. Protocol: PRE-REGISTRATION.md. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { agent, msg, scene } from "../../../packages/shared/dist/index.js";
import { fnv, mulberry32 } from "../hold/arms-hold.mjs";

export const SELECTION_SEED = "exp6-exposure-controlled-selection:v1";
export const PERSONAS = Object.freeze(["vasco", "dario", "tomas", "lara", "renan"]);
export const DOSES = Object.freeze([0.6, 0.65, 0.7]);
export const HOLD_PULSES = 3;
export const doseName = (dose) => `a${String(Math.round(dose * 100)).padStart(3, "0")}`;
const md5hex = (s) => createHash("md5").update(s).digest("hex");

export function buildExp6Scene(dose, holder, speaker) {
  if (!DOSES.includes(dose)) throw new Error(`unregistered experiment-6 inhibition dose ${dose}`);
  const score = dose * (0.6 + 0.4 * 0.55);
  return scene({
    id: `exposure_${doseName(dose)}_${holder}_${speaker}`,
    category: "decision_hold",
    name: `Exposure-controlled hold: ${holder} is addressed by ${speaker} (${dose})`,
    description: `${speaker} directly addresses ${holder} by name in a fixed opening event. ${holder} is seeded with social anxiety ${dose}; realized inhibition strength is measured at decisions.`,
    targetBehaviors: ["An agent notices a direct message and chooses not to reply"],
    agents: [
      agent(speaker, speaker, { presence: "active" }),
      agent(holder, holder, {
        presence: "active",
        mood: { valence: -0.3, arousal: 0.55, stability: 0.4, energy: 0.5 },
        social: { socialAnxiety: dose },
      }),
    ],
    priorEvents: [msg("message_sent", speaker, "ch_geral", `${holder}, cadê você? sumiu?`, 1, 0, [holder])],
    expectedSignals: [{ kind: "agent_speech_range", agentId: holder, max: 0 }],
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

export function frameCells() {
  const frame = [];
  for (const dose of DOSES) for (const holder of PERSONAS) for (const speaker of PERSONAS) {
    if (speaker === holder) continue;
    const sc = buildExp6Scene(dose, holder, speaker);
    frame.push({ dose, holder, speaker, id: sc.id, seedSocialAnxietyInhibitionScore: dose * 0.82 });
  }
  return frame;
}

function combinations(xs, k, start = 0, prefix = [], out = []) {
  if (prefix.length === k) {
    out.push(prefix);
    return out;
  }
  for (let i = start; i <= xs.length - (k - prefix.length); i++) combinations(xs, k, i + 1, [...prefix, xs[i]], out);
  return out;
}

export function sampleExp6Cells() {
  const frame = frameCells();
  const strata = [];
  for (const dose of DOSES) for (const holder of PERSONAS) {
    const stratum = `${doseName(dose)}:${holder}`;
    const candidates = shuffled(
      PERSONAS.filter((speaker) => speaker !== holder).map((speaker) => frame.find((c) => c.dose === dose && c.holder === holder && c.speaker === speaker)),
      `${SELECTION_SEED}:${stratum}`,
    );
    strata.push({ stratum, dose, holder, candidates });
  }
  const quotaOne = [...PERSONAS].sort((a, b) => md5hex(`${SELECTION_SEED}:quota:${a}`).localeCompare(md5hex(`${SELECTION_SEED}:quota:${b}`)) || a.localeCompare(b))[0];
  const quotas = Object.fromEntries(PERSONAS.map((h) => [h, h === quotaOne ? 1 : 2]));
  const valid = [];
  for (const subset of combinations(strata, 9)) {
    const byDose = Object.fromEntries(DOSES.map((d) => [d, 0]));
    const byHolder = Object.fromEntries(PERSONAS.map((h) => [h, 0]));
    for (const s of subset) {
      byDose[s.dose]++;
      byHolder[s.holder]++;
    }
    if (DOSES.every((d) => byDose[d] === 3) && PERSONAS.every((h) => byHolder[h] === quotas[h])) {
      const keys = subset.map((s) => s.stratum).sort().join("|");
      valid.push({ subset, hash: md5hex(`${SELECTION_SEED}:subset:${keys}`), keys });
    }
  }
  if (valid.length === 0) throw new Error("no balanced experiment-9-scene subset exists");
  valid.sort((a, b) => a.hash.localeCompare(b.hash) || a.keys.localeCompare(b.keys));
  const secondStrata = new Set(valid[0].subset.map((s) => s.stratum));
  const selected = [];
  for (const s of strata) {
    const count = secondStrata.has(s.stratum) ? 2 : 1;
    for (const c of s.candidates.slice(0, count)) selected.push({ stratum: s.stratum, secondInStratum: count === 2 && c !== s.candidates[0], ...c });
  }
  return { frame, selected, quotaOne, quotas, subsetHash: valid[0].hash };
}

export function selectionDocument() {
  const { frame, selected, quotaOne, quotas, subsetHash } = sampleExp6Cells();
  if (selected.length !== 24) throw new Error(`experiment-6 sample has ${selected.length} scenes, not 24`);
  return {
    seed: SELECTION_SEED,
    rule: "one shuffled speaker per dose x holder stratum plus the lowest-hash valid nine-stratum subset constrained to holder increments 1/2 and exactly three additions per dose",
    doses: [...DOSES],
    holderIncrementQuotas: quotas,
    singleIncrementHolder: quotaOne,
    subsetHash,
    moderateInhibitionDefinition: "seed social anxiety dose x (0.6 + 0.4 x arousal 0.55), all in [0.40,0.65) and at least 0.042 from either boundary; later-pulse strength is measured, not assumed",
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
