#!/usr/bin/env node
/** Write the Node-owned inputs for the external SOTOPIA mask generator. No outcome data is read here. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTERED_FRAME } from "../decision-gate/replication/registered-inputs.mjs";
import { fnv } from "../decision-gate/replication/arms-replication.mjs";
import { HOLD_PULSES } from "../../packages/shared/dist/scenarios/decision-holds.js";

const ROOT = process.cwd();
const requests = REGISTERED_FRAME.cells.map((cell) => ({
  scene: cell.id,
  rep: 0,
  speaker: cell.speaker,
  holder: cell.holder,
  turns: HOLD_PULSES,
  seed: fnv(`h2h-mask:${cell.id}:0`) & 0x7fffffff,
}));
const doc = {
  schemaVersion: 1,
  status: "prefreeze-input",
  note: "Generated from the registered experiment-5 frame. Python must not reimplement project hashing.",
  requests,
};
const out = join(ROOT, "experiments/related-work-h2h/fixtures/mask-requests.json");
const text = `${JSON.stringify(doc, null, 1)}\n`;
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
    console.error(`${out} is stale; run write-mask-requests.mjs`);
    process.exit(1);
  }
  console.log(`${out}: ${requests.length} mask requests current`);
} else {
  writeFileSync(out, text);
  console.log(`${out}: ${requests.length} mask requests written`);
}
