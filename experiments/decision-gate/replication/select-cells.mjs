#!/usr/bin/env node
/** Experiment-5 census frame. Reads no outcome data. */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const shared = await import(pathToFileURL(join(ROOT, "packages/shared/dist/index.js")).href);
const { fnv, mulberry32 } = await import(pathToFileURL(join(ROOT, "experiments/decision-gate/hold/arms-hold.mjs")).href);

export const PILOT_SEED = "replication-pilot:v1";

export function frameDocument(personas = shared.REPLICATION_PERSONA_IDS) {
  const cells = [];
  for (const recipe of Object.keys(shared.HOLD_RECIPES)) {
    for (const holder of personas) {
      for (const speaker of personas) {
        if (speaker !== holder) cells.push({ recipe, holder, speaker, id: shared.buildHoldScene(recipe, holder, speaker).id });
      }
    }
  }
  const rnd = mulberry32(fnv(PILOT_SEED));
  const pilot = cells[Math.floor(rnd() * cells.length)].id;
  const frame = cells.filter((c) => c.id !== pilot);
  if (cells.length !== 60 || frame.length !== 59) throw new Error(`replication frame must be 59 after excluding one pilot cell from 60, got ${frame.length}`);
  return { pilotSeed: PILOT_SEED, pilotCellExcluded: pilot, frameCells: frame.length, cells: frame, outcomeDataRead: false };
}

export function frameText() {
  return `${JSON.stringify(frameDocument(), null, 1)}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = join(dirname(fileURLToPath(import.meta.url)), "results/frame.json");
  const text = frameText();
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("results/frame.json is stale; run node experiments/decision-gate/replication/select-cells.mjs");
      process.exit(1);
    }
    console.log("results/frame.json is current");
  } else {
    writeFileSync(out, text);
    console.log(`wrote ${out}`);
  }
}
