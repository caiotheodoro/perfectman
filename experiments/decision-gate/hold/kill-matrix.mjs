#!/usr/bin/env node
/**
 * Which decision mutants does each gate reject? A measurement on the mock; no model is called.
 *
 * Three gates are asked about the same mutants (arms-hold.mjs DECISION_VARIANTS):
 *
 *   registry  the 42 registry scenes at their declared seeds with the mock that reads inhibition,
 *             which is what `pnpm bench` runs. scripts/ci/check-bench-gate.mjs is red when a signal
 *             fails outside the known-failures ledger or a ledger entry stops failing. The engine's
 *             own failed signals are the ledger, so the gate rejects a mutant when some run has a
 *             failed signal the engine run does not (`newFailures`) or lacks one it has (`stale`).
 *   hold-sighted  the eight hold scenes with the same mock that reads inhibition. The engine itself
 *             fails some of these runs, so a mutant is rejected here when its run-by-run pass
 *             pattern differs from the engine's.
 *   hold-blind    the eight hold scenes with the provider handed no inhibitions
 *             (scripts/ci/check-decision-gate.mjs).
 *
 * Usage (after `pnpm -r build`): node experiments/decision-gate/hold/kill-matrix.mjs --out results/kill-matrix.json
 */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DECISION_VARIANTS, GATE_MUTANTS, arm, hashedSeed, holdRow } from "./arms-hold.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const shared = await load("packages/shared/dist/index.js");
const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
const REPS = [0, 1, 2];
const cpu0 = process.cpuUsage();

const registryRuns = shared.SCENARIO_REGISTRY.flatMap((b) => shared.expandVariants([b], 7));
async function registryFailed(variant) {
  const out = new Map();
  let signalsPassed = 0;
  let signalsTotal = 0;
  for (const s of registryRuns) {
    const [sc, opts] = arm(variant, { blind: false })(s);
    const pulses = Math.min(opts.pulseLimit ?? s.pulseCount, s.pulseCount);
    const a = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses });
    out.set(s.id, new Set(a.signalResults.filter((r) => !r.skipped && !r.passed).map((r) => r.signal)));
    signalsPassed += a.passedSignals;
    signalsTotal += a.totalSignals;
  }
  return { failed: out, signalsPassed, signalsTotal };
}
async function holdRuns(variant, blind) {
  let passed = 0;
  let runs = 0;
  let holderSpeech = 0;
  const passVector = [];
  const scenesFailing = new Set();
  for (const scenario of shared.DECISION_HOLD_SCENARIOS) {
    const roles = shared.holdRoles(scenario);
    for (const rep of REPS) {
      const [sc, opts] = arm(variant, { blind })({ ...scenario, seed: hashedSeed(scenario.id, rep) });
      const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
      const row = holdRow(sc, roles, await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses }), pulses);
      runs++;
      passed += row.holdPass;
      passVector.push(row.holdPass);
      holderSpeech += row.holderSpeech;
      if (!row.holdPass) scenesFailing.add(scenario.id);
    }
  }
  return { runs, passed, scenesFailing: scenesFailing.size, holderSpeech, passVector: passVector.join("") };
}

const base = await registryFailed("engine");
const sightedEngine = await holdRuns("engine", false);
const matrix = [];
for (const variant of ["engine", ...GATE_MUTANTS]) {
  const reg = variant === "engine" ? base : await registryFailed(variant);
  let newFailures = 0;
  let stale = 0;
  let runsChanged = 0;
  for (const [id, set] of reg.failed) {
    const ref = base.failed.get(id);
    const added = [...set].filter((x) => !ref.has(x)).length;
    const gone = [...ref].filter((x) => !set.has(x)).length;
    newFailures += added;
    stale += gone;
    if (added + gone > 0) runsChanged++;
  }
  const row = {
    variant,
    about: DECISION_VARIANTS[variant].about,
    registry: { runs: reg.failed.size, signalsPassed: reg.signalsPassed, signalsTotal: reg.signalsTotal, runsChanged, newFailures, stale, rejects: newFailures + stale > 0, rejectsOnPassRateAlone: reg.signalsPassed < base.signalsPassed },
    holdSighted: await holdRuns(variant, false),
    holdBlind: await holdRuns(variant, true),
  };
  // With the mock that reads inhibition the engine itself fails some hold runs (the mock silences the
  // speaker too), so "rejects" there means the run-by-run pass pattern differs from the engine's.
  row.holdSighted.rejects = row.holdSighted.passVector !== sightedEngine.passVector;
  row.holdBlind.rejects = row.holdBlind.passed < row.holdBlind.runs;
  matrix.push(row);
  console.log(`${variant.padEnd(18)} registry ${row.registry.signalsPassed}/${row.registry.signalsTotal} changed ${runsChanged} (+${newFailures}/-${stale}) ${row.registry.rejects ? "REJECT" : "accept"} | hold sighted ${row.holdSighted.passed}/${row.holdSighted.runs} ${row.holdSighted.rejects ? "REJECT" : "accept"} | hold blind ${row.holdBlind.passed}/${row.holdBlind.runs} ${row.holdBlind.rejects ? "REJECT" : "accept"}`);
}
const cpu = process.cpuUsage(cpu0);
const out = { replicates: REPS, registryRuns: registryRuns.length, holdScenes: shared.DECISION_HOLD_SCENARIOS.length, harnessCpuSeconds: (cpu.user + cpu.system) / 1e6, matrix };
const flag = process.argv.indexOf("--out");
if (flag >= 0) writeFileSync(resolve(process.argv[flag + 1]), JSON.stringify(out, null, 1) + "\n");
