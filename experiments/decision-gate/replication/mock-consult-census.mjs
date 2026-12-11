#!/usr/bin/env node
/**
 * Experiment-5 mock consult census. This is prefreeze plumbing only: it runs
 * the engine arm under the mock provider solely to count decision consults per
 * census cell. It deliberately drops every speech/pass/fallback outcome field.
 */
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDirectExecution } from "./direct-entry.mjs";
import { hashedSeed, holdRow } from "../hold/arms-hold.mjs";
import { frameDocument } from "./select-cells.mjs";
import { REPLICATION_ARMS } from "./arms-replication.mjs";
import { writeExclusiveControlledFile } from "./evidence-kernel.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

function summarizeK(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, x) => a + (x - mean) ** 2, 0) / values.length;
  const distribution = {};
  for (const k of values) distribution[String(k)] = (distribution[String(k)] ?? 0) + 1;
  return { mean, variance, distribution };
}

export async function mockConsultCensus(frame = frameDocument()) {
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personas = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const cells = [];
  for (const cell of frame.cells) {
    const base = shared.buildHoldScene(cell.recipe, cell.holder, cell.speaker);
    const seeded = { ...base, seed: hashedSeed(base.id, 0) };
    const [scenario, opts] = REPLICATION_ARMS.engine(seeded);
    const pulses = Math.min(opts.pulseLimit ?? base.pulseCount, base.pulseCount);
    const artifact = await ScenarioRunner.run(scenario, {
      llmMode: "mock",
      ...opts,
      pulseLimit: pulses,
      personas,
    });
    const row = holdRow(scenario, shared.holdRoles(base), artifact, pulses);
    cells.push({
      id: cell.id,
      recipe: cell.recipe,
      holder: cell.holder,
      speaker: cell.speaker,
      replicate: 0,
      holderCalls: row.holderCalls,
      speakerCalls: row.speakerCalls,
    });
  }
  return {
    schemaVersion: 1,
    artifactStatus: "prefreeze-mock-consult-count-plumbing-non-evidence",
    provider: "mock",
    arm: "engine",
    replicate: 0,
    frameSha256: frame.frameSha256,
    frameCells: frame.frameCells,
    cells,
    holderK: summarizeK(cells.map((c) => c.holderCalls)),
    speakerK: summarizeK(cells.map((c) => c.speakerCalls)),
    outcomeDataRead: false,
    consultCountsOnly: true,
    measurementClaims: [],
    note: "Prefreeze plumbing read only for holder/speaker consult counts. Mock speech, pass/fail, contrasts, behavior, validity and outcomes were deliberately not retained and must never be read as evidence.",
  };
}

if (isDirectExecution(import.meta.url)) {
  const outIndex = process.argv.indexOf("--out");
  const out = resolve(outIndex >= 0 ? process.argv[outIndex + 1] : join(ROOT, "experiments/decision-gate/replication/pilot/mock-consults.json"));
  const doc = await mockConsultCensus();
  writeExclusiveControlledFile(dirname(out), basename(out), JSON.stringify(doc, null, 1) + "\n");
  console.error(`mock consult census written for ${doc.cells.length} cells; consult-count plumbing only`);
}
