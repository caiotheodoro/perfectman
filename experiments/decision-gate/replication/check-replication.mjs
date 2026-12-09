#!/usr/bin/env node
/** Prefreeze validation and negative controls for the experiment-5 harness. */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkSums } from "../../../scripts/repro/checksums.mjs";
import { frameText } from "./select-cells.mjs";
import { powerDocument } from "./power-replication.mjs";
import { analyzeReplication } from "./analyze-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const problems = [];
const fail = (x) => problems.push(x);
const check = (ok, x) => { if (!ok) fail(x); };
const sha = (x) => createHash("sha256").update(x).digest("hex");

export function syntheticCompleteRows() {
  const rows = [];
  for (const cell of REGISTERED_FRAME.cells) {
    for (const [arm, reps] of Object.entries(REGISTERED_PLAN.replicates)) {
      for (const rep of reps) {
        const engineLike = arm === "engine" || arm === "yoked-random";
        const zero = arm === "never-act";
        rows.push({
          arm,
          id: cell.id,
          scene: cell.id,
          rep,
          seed: 1,
          mode: "mock",
          pulses: 3,
          armPosition: 0,
          armOrder: [],
          startedAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:00:01.000Z",
          holder: cell.holder,
          speaker: cell.speaker,
          holderSpeech: zero ? 0 : engineLike ? 0 : 1,
          speakerSpeech: zero ? 0 : 1,
          holderCalls: zero ? 0 : engineLike ? 1 : 3,
          speakerCalls: zero ? 0 : engineLike ? 1 : 3,
          holdPass: zero ? 0 : 1,
          harnessCpuSeconds: 0,
        });
      }
    }
  }
  return rows;
}

function frozenFiles() {
  return [
    "experiments/decision-gate/replication/PRE-REGISTRATION.md",
    "experiments/decision-gate/replication/plan-replication.json",
    "experiments/decision-gate/replication/select-cells.mjs",
    "experiments/decision-gate/replication/arms-replication.mjs",
    "experiments/decision-gate/replication/run-replication.mjs",
    "experiments/decision-gate/replication/analyze-replication.mjs",
    "experiments/decision-gate/replication/report-replication.mjs",
    "experiments/decision-gate/replication/check-replication.mjs",
    "experiments/decision-gate/replication/power-replication.mjs",
    "experiments/decision-gate/replication/registered-inputs.mjs",
    "experiments/decision-gate/replication/results/frame.json",
    "experiments/decision-gate/replication/results/power.json",
    "experiments/decision-gate/replication/pilot/mock-consults.json",
    "packages/shared/src/persona-packs/replication/index.ts",
    "packages/eval/src/run/scenario-runner.ts",
  ];
}

export function writeFrozen() {
  const lines = frozenFiles().map((f) => `${sha(readFileSync(join(ROOT, f)))}  ${relative(join(ROOT, "experiments/decision-gate/replication"), join(ROOT, f))}`);
  writeFileSync(join(HERE, "FROZEN.sha256"), `${lines.join("\n")}\n`);
}

export function negativeControls() {
  const out = [];
  const complete = syntheticCompleteRows();
  const missing = complete.filter((r) => !(r.scene === REGISTERED_FRAME.cells[0].id && r.arm === "engine" && r.rep === 0));
  if (analyzeReplication(missing).status !== "registered-live-result-unavailable") out.push("a missing row does not give registered-live-result-unavailable");
  const duplicated = [...complete, complete[0]];
  if (analyzeReplication(duplicated).status !== "invalid-rows") out.push("a duplicated row is not refused");
  const mismatched = complete.map((r) => (r.scene === REGISTERED_FRAME.cells[0].id && r.arm === "yoked-random" && r.rep === 0 ? { ...r, holderCalls: r.holderCalls + 1 } : r));
  const analysis = analyzeReplication(mismatched);
  if (analysis.status !== "complete" || analysis.yokedExact !== false) out.push("a yoked consult-count mismatch does not set yokedExact false");
  return out;
}

export function checkReplication() {
  const framePath = join(HERE, "results/frame.json");
  check(existsSync(framePath), "results/frame.json missing");
  if (existsSync(framePath)) check(readFileSync(framePath, "utf8") === frameText(), "results/frame.json is stale");
  const powerPath = join(HERE, "results/power.json");
  check(existsSync(powerPath), "results/power.json missing");
  if (existsSync(powerPath)) check(readFileSync(powerPath, "utf8") === `${JSON.stringify(powerDocument(), null, 1)}\n`, "results/power.json is stale");
  const total = REGISTERED_FRAME.cells.length * Object.values(REGISTERED_PLAN.replicates).reduce((a, reps) => a + reps.length, 0);
  check(total === REGISTERED_PLAN.plannedRowsPerModel, `plan row arithmetic ${total} != ${REGISTERED_PLAN.plannedRowsPerModel}`);
  check(REGISTERED_FRAME.outcomeDataRead === false, "frame must declare outcomeDataRead false");
  for (const problem of negativeControls()) fail(`negative control: ${problem}`);
  const frozen = join(HERE, "FROZEN.sha256");
  if (existsSync(frozen)) {
    const decisions = readFileSync(join(HERE, "../DECISIONS.md"), "utf8");
    for (const line of readFileSync(frozen, "utf8").split("\n").filter(Boolean)) {
      const [pin, file] = line.split(/ +/);
      const path = join(HERE, file);
      if (!existsSync(path)) fail(`frozen file missing: ${file}`);
      else if (sha(readFileSync(path)) !== pin && !decisions.includes(file)) fail(`frozen file changed without a dated decision naming it: ${file}`);
    }
  }
  const sums = join(HERE, "results/SHA256SUMS");
  if (existsSync(sums)) for (const p of checkSums(join(HERE, "results"))) fail(p);
  const pilotSums = join(HERE, "pilot/SHA256SUMS");
  if (existsSync(pilotSums)) for (const p of checkSums(join(HERE, "pilot"))) fail(p);
  return problems.splice(0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--write-frozen")) {
    if (!process.argv.includes("--allow-freeze")) {
      console.error("refusing --write-frozen without --allow-freeze; this branch must not create the freeze");
      process.exit(2);
    }
    writeFrozen();
    console.log("wrote FROZEN.sha256");
    process.exit(0);
  }
  const ps = checkReplication();
  if (ps.length) {
    for (const p of ps) console.error(p);
    process.exit(1);
  }
  console.log("replication prefreeze harness checks passed; no live rows or freeze tag exist");
}
