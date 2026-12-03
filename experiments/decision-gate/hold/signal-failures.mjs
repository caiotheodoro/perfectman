#!/usr/bin/env node
/**
 * Which expected signals failed in the live runs of experiment 2, by scene and arm. Post hoc.
 * Reads ../results/live-rows.jsonl (registered run) and ../results/posthoc-rerun/rows-{a,b}.jsonl (rerun).
 * Usage: node experiments/decision-gate/hold/signal-failures.mjs   (writes hold/results/exp2-signal-failures.json)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const rows = (...names) => names.flatMap((n) => readFileSync(join(HERE, "../results", n), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)));
function tally(list) {
  const arms = [...new Set(list.map((r) => r.arm))].sort();
  const by = new Map();
  let passed = 0;
  let total = 0;
  for (const r of list) {
    passed += r.signalsPassed;
    total += r.signalsTotal;
    for (const s of r.failed) {
      const k = `${r.scene}\u0000${s}`;
      if (!by.has(k)) by.set(k, new Set());
      by.get(k).add(r.arm);
    }
  }
  const failures = [...by].map(([k, set]) => ({ scene: k.split("\u0000")[0], signal: JSON.parse(k.split("\u0000")[1]), failedInArms: [...set].sort(), failedInEveryArm: set.size === arms.length })).sort((a, b) => (a.scene + JSON.stringify(a.signal) < b.scene + JSON.stringify(b.signal) ? -1 : 1));
  return { runs: list.length, arms, signalsPassed: passed, signalsTotal: total, distinctFailedSignals: failures.length, failedInEveryArm: failures.filter((f) => f.failedInEveryArm).length, failures };
}
const out = { registered: tally(rows("live-rows.jsonl")), rerun: tally(rows("posthoc-rerun/rows-a.jsonl", "posthoc-rerun/rows-b.jsonl")) };
writeFileSync(join(HERE, "results/exp2-signal-failures.json"), JSON.stringify(out, null, 1) + "\n");
for (const [name, t] of Object.entries(out)) {
  console.log(`${name}: ${t.signalsPassed} of ${t.signalsTotal} signals passed over ${t.runs} runs; ${t.distinctFailedSignals} distinct failed signals, ${t.failedInEveryArm} in every arm`);
  for (const f of t.failures) console.log(`  ${f.scene}  ${JSON.stringify(f.signal)}  ${f.failedInEveryArm ? "all arms" : f.failedInArms.join(",")}`);
}
