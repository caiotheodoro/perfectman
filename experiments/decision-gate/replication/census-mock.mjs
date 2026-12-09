#!/usr/bin/env node
/** Mock consult census for experiment 5. Writes consult counts only; never a contrast or outcome analysis. */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashedSeed } from "./arms-replication.mjs";
import { REGISTERED_FRAME } from "./registered-inputs.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

export async function mockConsultCensus({ onProgress } = {}) {
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const rows = [];
  for (const [i, cell] of REGISTERED_FRAME.cells.entries()) {
    const scenario = { ...shared.buildHoldScene(cell.recipe, cell.holder, cell.speaker), seed: hashedSeed(cell.id, 0) };
    const artifact = await ScenarioRunner.run(scenario, {
      llmMode: "mock",
      personas: { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS },
    });
    rows.push({
      id: cell.id,
      recipe: cell.recipe,
      holder: cell.holder,
      speaker: cell.speaker,
      holderCalls: artifact.llmCalls.get(cell.holder) ?? 0,
      speakerCalls: artifact.llmCalls.get(cell.speaker) ?? 0,
    });
    onProgress?.(i + 1, REGISTERED_FRAME.cells.length);
  }
  return {
    version: "replication-mock-consult-census-v1",
    purpose: "engine consult-count distribution for pre-freeze power only; not an outcome analysis",
    outcomeDataRead: false,
    cells: rows,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const doc = await mockConsultCensus({ onProgress: (done, total) => console.error(`${done}/${total} census cells`) });
  const out = join(dirname(fileURLToPath(import.meta.url)), "pilot/mock-consults.json");
  writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`);
  console.log(`wrote ${out}`);
}
