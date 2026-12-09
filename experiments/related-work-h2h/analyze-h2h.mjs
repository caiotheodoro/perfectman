#!/usr/bin/env node
/** Prefreeze h2h analysis harness. Incomplete or absent live rows are reported unavailable, never inferred. */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { holm } from "../decision-gate/analyze.mjs";
import { contrast, parseRowsJsonl } from "../decision-gate/replication/analyze-replication.mjs";
import { REGISTERED_FRAME } from "../decision-gate/replication/registered-inputs.mjs";

export function readPlan(text) {
  const plan = JSON.parse(text);
  if (plan.status !== "draft-prefreeze-not-registered" && plan.status !== "frozen") throw new Error(`unexpected h2h plan status ${plan.status}`);
  return plan;
}

export function designComplete(rows, frame, plan) {
  const have = new Set(rows.map((r) => `${r.scene}|${r.arm}|${r.rep}`));
  const missing = [];
  for (const cell of frame.cells) {
    for (const [arm, reps] of Object.entries(plan.replicates)) {
      for (const rep of reps) if (!have.has(`${cell.id}|${arm}|${rep}`)) missing.push(`${cell.id}|${arm}|${rep}`);
    }
  }
  return { complete: missing.length === 0, missing, planned: frame.cells.length * Object.values(plan.replicates).reduce((a, reps) => a + reps.length, 0), present: have.size };
}

export function analyzeH2h(rows, { frame = REGISTERED_FRAME, plan }) {
  if (!plan) throw new Error("analyzeH2h needs plan");
  const design = designComplete(rows, frame, plan);
  if (!design.complete) return { status: "registered-live-result-unavailable", design };
  const scenes = new Set(frame.cells.map((c) => c.id));
  const arms = new Set(Object.keys(plan.replicates));
  const problems = rows.flatMap((r, i) => [
    ...(scenes.has(r.scene) ? [] : [`row ${i + 1} outside frame`]),
    ...(arms.has(r.arm) ? [] : [`row ${i + 1} unregistered arm`]),
  ]);
  if (problems.length) return { status: "invalid-rows", problems };
  const families = {};
  for (const [name, list] of Object.entries(plan.families)) {
    const cs = list.map((c) => contrast(rows, c));
    holm(cs.map((c) => c.p)).forEach((ph, i) => Object.assign(cs[i], { pHolm: ph, separated: ph < 0.05 && (cs[i].ci95[0] > 0 || cs[i].ci95[1] < 0) }));
    families[name] = cs;
  }
  const engine = rows.filter((r) => r.arm === "engine");
  const validity = { engineHoldPass: engine.filter((r) => r.holdPass === 1).length, engineRuns: engine.length };
  validity.barMet = validity.engineHoldPass * 2 > validity.engineRuns;
  return { status: "complete", families, validity, design };
}

export function readRows(path) {
  return parseRowsJsonl(readFileSync(path, "utf8"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const rowsPath = process.argv[process.argv.indexOf("--rows") + 1];
  const planPath = process.argv[process.argv.indexOf("--plan") + 1];
  const outPath = process.argv[process.argv.indexOf("--out") + 1];
  if (!rowsPath || !planPath || !outPath) {
    console.error("usage: analyze-h2h.mjs --rows rows-model.jsonl --plan plan-h2h.json --out analysis-model.json");
    process.exit(2);
  }
  const plan = readPlan(readFileSync(planPath, "utf8"));
  writeFileSync(outPath, `${JSON.stringify(analyzeH2h(readRows(rowsPath), { plan }), null, 1)}\n`);
}
