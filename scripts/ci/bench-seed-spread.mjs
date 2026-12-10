#!/usr/bin/env node
/**
 * How much of the behavior tests' pass rate is the dice?
 *
 * The bench runs each scenario once, at the seed the scenario declares. This script reruns the
 * registry at that seed plus 0..N-1 and counts, for every expected signal, how many of the runs
 * fail. A signal that fails at some offsets and passes at others has a threshold inside the
 * spread of the dice: its single-seed result in the gate says little either way.
 *
 * The scenario seed feeds both the engine's RNG and the mock provider's, so this is the spread of
 * the whole deterministic stack and not of the engine alone. It is a measurement, not a gate: it
 * always exits 0 unless a run throws.
 *
 * Usage (after `pnpm -r build`):
 *   node scripts/ci/bench-seed-spread.mjs [--offsets 20] [--scenarios id1,id2] [--json out.json]
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

const argv = process.argv.slice(2);
const arg = (flag) => {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
};

/** Wilson score interval for a binomial failure rate, 95% (z = 1.959963984540054). */
function wilson95(failed, runs) {
  const z = 1.959963984540054;
  const p = failed / runs;
  const denominator = 1 + (z * z) / runs;
  const center = (p + (z * z) / (2 * runs)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * runs)) / runs)) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

const offsets = Number(arg("--offsets") ?? 20);
if (!Number.isInteger(offsets) || offsets < 1) {
  console.error(`--offsets must be a positive integer, got ${arg("--offsets")}`);
  process.exit(2);
}
const only = arg("--scenarios")?.split(",").filter(Boolean);

const { SCENARIO_REGISTRY, expandVariants, getScenario } = await load("packages/shared/dist/index.js");
const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");

const unknown = (only ?? []).filter((id) => !getScenario(id));
if (unknown.length > 0) {
  console.error(`Unknown scenario id(s): ${unknown.join(", ")}`);
  process.exit(2);
}
const bases = only ? SCENARIO_REGISTRY.filter((s) => only.includes(s.id)) : [...SCENARIO_REGISTRY];
const runs = expandVariants(bases, 7);

/** key: `${baseId} ${signal}` -> { scene, signal, runs, failed, failedAt: ["v2+3", ...] } */
const bySignal = new Map();
const perOffset = [];
for (let k = 0; k < offsets; k++) {
  let passed = 0;
  let total = 0;
  for (const scenario of runs) {
    const artifact = await ScenarioRunner.run({ ...scenario, seed: scenario.seed + k }, { llmMode: "mock" });
    const [scene, variant] = scenario.id.split("__");
    for (const r of artifact.signalResults) {
      if (r.skipped) continue;
      total++;
      if (r.passed) passed++;
      const key = `${scene} ${r.signal}`;
      const row = bySignal.get(key) ?? { scene, signal: r.signal, runs: 0, failed: 0, failedAt: [] };
      row.runs++;
      if (!r.passed) {
        row.failed++;
        row.failedAt.push(`${variant}+${k}`);
      }
      bySignal.set(key, row);
    }
  }
  perOffset.push({ offset: k, passed, total });
  console.error(`offset +${k}: ${passed}/${total}`);
}

const rows = [...bySignal.values()].map((r) => ({ ...r, failureRate: r.failed / r.runs, wilson95: wilson95(r.failed, r.runs) })).sort((a, b) => a.scene.localeCompare(b.scene) || a.signal.localeCompare(b.signal));
const always = rows.filter((r) => r.failed === r.runs);
const sometimes = rows.filter((r) => r.failed > 0 && r.failed < r.runs).sort((a, b) => b.failed / b.runs - a.failed / a.runs);
const clean = perOffset.filter((o) => o.passed === o.total).length;
const aggregate = {
  sceneLevelSignals: rows.length,
  neverFail: rows.length - always.length - sometimes.length,
  failAtEverySeed: always.length,
  failAtSomeSeeds: sometimes.length,
  passedMin: Math.min(...perOffset.map((o) => o.passed)),
  passedMax: Math.max(...perOffset.map((o) => o.passed)),
  signalsPerOffset: perOffset[0].total,
};

console.log(`seed spread: ${bases.length} scenes, ${runs.length} runs, ${offsets} seed offsets, ${rows.length} scene-level signals`);
console.log(`  offsets where every signal passes: ${clean} of ${offsets}`);
console.log(`  signals passed per offset: min ${Math.min(...perOffset.map((o) => o.passed))}, max ${Math.max(...perOffset.map((o) => o.passed))}, of ${perOffset[0].total}`);
console.log(`  signals that never fail: ${rows.length - always.length - sometimes.length}`);
console.log(`  signals that fail at every seed (${always.length}):`);
for (const r of always) console.log(`    ${r.scene} ${r.signal}  ${r.failed}/${r.runs}`);
console.log(`  signals that fail at some seeds and pass at others (${sometimes.length}):`);
for (const r of sometimes) console.log(`    ${r.scene} ${r.signal}  ${r.failed}/${r.runs}`);

const out = arg("--json");
if (out) {
  writeFileSync(out, `${JSON.stringify({ version: "bench-seed-spread-v2", confidenceLevelPercent: 95, scenes: bases.length, runs: runs.length, offsets, perOffset, aggregate, signals: rows, always, sometimes }, null, 2)}\n`);
}
