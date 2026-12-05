#!/usr/bin/env node
/**
 * Stratified random scene sample for experiment 4. This script reads only scene identifiers and the
 * fixed persona names. It never runs a scenario and never reads a mock or live outcome.
 *
 * Frame: the 60 cells recipe x holder x speaker of buildHoldScene, minus the timing-pilot cell
 * hold_anxiety_renan_lara. The 15 strata are recipe x holder. In each stratum the four possible
 * speakers are shuffled with a seed derived from the stratum; the first speaker whose cell is not
 * the pilot cell is taken. The stratum seed is a function of the public selection seed below, fixed
 * before any outcome run of experiment 4.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { HOLD_RECIPES, buildHoldScene } from "../../../packages/shared/dist/index.js";
import { fnv, mulberry32 } from "../hold/arms-hold.mjs";

export const SELECTION_SEED = "sampled-hold-selection:v1";
export const PILOT_CELL = "hold_anxiety_renan_lara";
export const PERSONAS = ["vasco", "dario", "tomas", "lara", "renan"];

function shuffled(xs, seed) {
  const rnd = mulberry32(fnv(seed));
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function sampleCells() {
  const frame = [];
  for (const recipe of Object.keys(HOLD_RECIPES)) {
    for (const holder of PERSONAS) {
      for (const speaker of PERSONAS) {
        if (speaker === holder) continue;
        const id = buildHoldScene(recipe, holder, speaker).id;
        if (id !== PILOT_CELL) frame.push({ recipe, holder, speaker, id });
      }
    }
  }
  const selected = [];
  for (const recipe of Object.keys(HOLD_RECIPES)) {
    for (const holder of PERSONAS) {
      const candidates = shuffled(
        PERSONAS.filter((speaker) => speaker !== holder).map((speaker) => {
          const id = buildHoldScene(recipe, holder, speaker).id;
          return { recipe, holder, speaker, id };
        }),
        `${SELECTION_SEED}:${recipe}:${holder}`,
      ).filter((c) => c.id !== PILOT_CELL);
      if (candidates.length < 3 || candidates.length > 4) throw new Error(`stratum ${recipe}/${holder} has ${candidates.length} candidates after the pilot exclusion, expected 3 or 4`);
      selected.push({ stratum: `${recipe}:${holder}`, ...candidates[0] });
    }
  }
  return { frame, selected };
}

export function selectionDocument() {
  const { frame, selected } = sampleCells();
  const frameSha256 = createHash("sha256").update(JSON.stringify(frame)).digest("hex");
  return {
    seed: SELECTION_SEED,
    rule: "one speaker uniformly at random within each recipe x holder stratum; the timing-pilot cell is excluded before sampling",
    pilotCellExcluded: PILOT_CELL,
    frameCells: frame.length,
    frameSha256,
    selectedScenes: selected,
    outcomeDataRead: false,
  };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const doc = selectionDocument();
  const text = JSON.stringify(doc, null, 1) + "\n";
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}
