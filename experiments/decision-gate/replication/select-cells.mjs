#!/usr/bin/env node
/**
 * Experiment-5 replication frame builder (prefreeze plumbing, not evidence).
 *
 * This script reads only recipe names and the clean-room persona ids. It never
 * runs a scenario and never reads a mock, pilot, or live outcome. The pilot
 * cell is drawn by the fixed public seed below and excluded from the census
 * frame before any outcome-producing run exists.
 */
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import { HOLD_RECIPES, REPLICATION_PERSONA_IDS, buildHoldScene } from "../../../packages/shared/dist/index.js";
import { isDirectExecution } from "./direct-entry.mjs";
import { fnv, mulberry32 } from "../hold/arms-hold.mjs";
import { writeExclusiveControlledFile } from "./evidence-kernel.mjs";

export const PILOT_SEED = "replication-pilot:v1";

export function frameDocument(personas = REPLICATION_PERSONA_IDS) {
  const cells = [];
  for (const recipe of Object.keys(HOLD_RECIPES)) {
    for (const holder of personas) {
      for (const speaker of personas) {
        if (speaker === holder) continue;
        cells.push({ recipe, holder, speaker, id: buildHoldScene(recipe, holder, speaker).id });
      }
    }
  }
  if (cells.length !== 60) throw new Error(`replication source frame has ${cells.length} cells, expected 60`);
  const rnd = mulberry32(fnv(PILOT_SEED));
  const pilot = cells[Math.floor(rnd() * cells.length)]?.id;
  if (!pilot) throw new Error("replication pilot draw produced no cell");
  const frame = cells.filter((cell) => cell.id !== pilot);
  if (frame.length !== 59) throw new Error(`replication census frame has ${frame.length} cells, expected 59`);
  const frameSha256 = createHash("sha256").update(JSON.stringify(frame)).digest("hex");
  return {
    schemaVersion: 1,
    artifactStatus: "prefreeze-frame-plumbing-non-evidence",
    pilotSeed: PILOT_SEED,
    sourceCells: cells.length,
    pilotCellExcluded: pilot,
    frameCells: frame.length,
    frameSha256,
    personas: [...personas],
    cells: frame,
    outcomeDataRead: false,
    note: "Census input only. This artifact contains no scene outcome, no mock outcome, no pilot outcome, and no measurement evidence.",
  };
}

if (isDirectExecution(import.meta.url)) {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const doc = frameDocument();
  const text = JSON.stringify(doc, null, 1) + "\n";
  if (out) writeExclusiveControlledFile(dirname(out), basename(out), text);
  else process.stdout.write(text);
}
