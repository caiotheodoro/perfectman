#!/usr/bin/env node
/**
 * Decision gate: do the behavior tests read the engine's decision, or only the events a provider emits?
 *
 * The 42 registry scenes run on a mock provider that repeats the decision rule (it answers no_op
 * when a no_op-favoring inhibition outranks the top pressure), so an engine whose decision stage is
 * broken can still pass them. This gate runs the eight decision-hold scenes
 * (packages/shared/src/scenarios/decision-holds.ts) with a provider that is handed no inhibitions.
 * The holder can then stay silent only because the engine did not give it a turn.
 *
 * Fails (exit 1) when:
 *  - the live decision-hold registry, mutant list, emitted rows, row order or row mode differ exactly
 *    from the frozen governed exclusion in scripts/ci/behavior-registry.json, or
 *  - the engine fails any hold run in any replicate, or
 *  - any decision mutant survives the kill rule below, or runs an incomplete grid.
 *
 * The mutant kill rule, exact (since the 2026-12 decision entry "decision-gate mutant kill rule
 * made strict"; before it, a mutant failing a single run anywhere counted as killed, so a mutant
 * passing nearly every run still returned ok):
 *  - coverage: the mutant must have exactly the engine's (scene, replicate) grid, no missing or
 *    extra rows;
 *  - K1, scene majority: the mutant fails at least one replicate in at least floor(S/2)+1 of the
 *    S scenes of the grid, so detection is not concentrated in a minority of scenes;
 *  - K2, run majority: the mutant fails more runs than it passes, so detection is the mutant's
 *    dominant behavior on this grid rather than the exception.
 * A mutant failing either majority is a survivor and the gate is red, because the gate mostly
 * cannot see that corruption. Strict majority is the smallest margin at which the detection is
 * the rule rather than the exception; it is a structural threshold, not a fitted one. The kill
 * rate of every mutant is printed and written to the JSON either way, so a mutant that slips
 * toward the floor is visible before it crosses.
 *
 * The mutants replace or remove the decision and leave the rest of the step alone
 * (experiments/decision-gate/hold/arms-hold.mjs): always-act, coin-act, never-act, zero-pulse,
 * inhibitions-off, decision-blind, noop-branch-acts, any-hold-acts, inverted.
 *
 * What this is: a regression pin on the decision stage. The scenes were selected to be sensitive
 * under this mock (experiments/decision-gate/hold/select-holds.mjs), so a green run is not a
 * finding about the engine and says nothing about whether a held turn is good behavior. The kill
 * rule says the pin is sensitive to those corruptions as they behave today; it does not say every
 * decision corruption would be caught.
 *
 * Usage (after `pnpm -r build`): node scripts/ci/check-decision-gate.mjs [--reps 0-2] [--json out.json]
 * Any `--reps` value other than the frozen 0-2 grid fails closed rather than narrowing coverage.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkDecisionHoldRegistry, checkDecisionRowCoverage, readBehaviorRegistry } from "./behavior-registry-coverage.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

/**
 * rows: [{ arm, scene, rep, holdPass }] -> per-arm counts and the gate's verdict.
 * The kill rule is documented in this file's header: exact (scene, rep) coverage, then a mutant
 * is killed only when it fails at least one replicate in a strict majority of the grid's scenes
 * (K1) and fails more runs than it passes overall (K2). `survivors` lists every mutant failing
 * either majority; `kills` gives each mutant's counts and which rule it met or missed.
 */
export function decisionGateVerdict(rows, mutants) {
  const by = new Map();
  for (const r of rows) {
    const a = by.get(r.arm) ?? { runs: 0, passed: 0, failedScenes: new Set(), keys: [] };
    a.runs++;
    a.passed += r.holdPass;
    if (!r.holdPass) a.failedScenes.add(r.scene);
    a.keys.push(`${r.scene}|${r.rep}`);
    by.set(r.arm, a);
  }
  const problems = [];
  const engine = by.get("engine-blind");
  if (!engine || engine.runs === 0) problems.push("no engine-blind run");
  else if (engine.passed < engine.runs) problems.push(`the engine fails ${engine.runs - engine.passed} of ${engine.runs} hold runs: ${[...engine.failedScenes].join(", ")}`);
  const gridScenes = new Set(rows.filter((r) => r.arm === "engine-blind").map((r) => r.scene));
  const sceneMajority = Math.floor(gridScenes.size / 2) + 1;
  const engineKeys = engine ? [...engine.keys].sort() : [];
  const survivors = [];
  const kills = {};
  for (const m of mutants) {
    const a = by.get(m);
    if (!a || a.runs === 0) {
      problems.push(`no run for mutant ${m}`);
      survivors.push(m);
      kills[m] = { runs: 0, passed: 0, scenesKilled: 0, sceneMajority, k1: false, k2: false, coverage: false, killed: false };
      continue;
    }
    const mutantKeys = [...a.keys].sort();
    const coverage = engineKeys.length > 0 && mutantKeys.length === engineKeys.length && mutantKeys.every((k, i) => k === engineKeys[i]);
    const k1 = a.failedScenes.size >= sceneMajority;
    const k2 = a.runs - a.passed > a.passed;
    const killed = coverage && k1 && k2;
    kills[m] = { runs: a.runs, passed: a.passed, scenesKilled: a.failedScenes.size, sceneMajority, k1, k2, coverage, killed };
    if (!killed) {
      survivors.push(m);
      const why = [];
      if (!coverage) why.push("its (scene, replicate) grid differs from the engine's");
      if (!k1) why.push(`it fails a run in only ${a.failedScenes.size} of ${gridScenes.size} scenes (strict majority is ${sceneMajority})`);
      if (!k2) why.push(`it fails ${a.runs - a.passed} of ${a.runs} runs, not more than it passes`);
      problems.push(`decision mutant ${m} survives: ${why.join("; ")}`);
    }
  }
  const arms = Object.fromEntries(
    [...by].map(([k, a]) => [k, { runs: a.runs, passed: a.passed, scenesFailing: a.failedScenes.size, ...(kills[k] ? { killed: kills[k].killed, k1: kills[k].k1, k2: kills[k].k2 } : {}) }]),
  );
  return { ok: problems.length === 0, problems, survivors, kills, arms };
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (k) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : undefined);
  const m = /^(\d+)-(\d+)$/.exec(flag("--reps") ?? "0-2");
  if (!m) {
    console.error("usage: node scripts/ci/check-decision-gate.mjs [--reps 0-2] [--json out.json]");
    process.exit(2);
  }
  const reps = Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i);
  let registry;
  try {
    registry = readBehaviorRegistry();
  } catch (err) {
    console.error(`decision gate FAILED: ${err.message}`);
    process.exit(1);
  }
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const { HOLD_ARMS, GATE_MUTANTS, hashedSeed, holdRow } = await load("experiments/decision-gate/hold/arms-hold.mjs");
  const registryProblems = checkDecisionHoldRegistry(shared.DECISION_HOLD_SCENARIOS, shared.DECISION_HOLD_CELLS, GATE_MUTANTS, registry);
  if (registryProblems.length > 0) {
    console.error("decision gate FAILED: frozen decision-hold registry mismatch:");
    for (const p of registryProblems) console.error(`  - ${p}`);
    process.exit(1);
  }
  const rows = [];
  for (const armName of ["engine-blind", ...GATE_MUTANTS]) {
    // Every mutant runs with the blind provider, so the mock cannot stand in for the decision.
    const build = armName === "always-act" ? HOLD_ARMS["always-act-blind"] : armName === "coin-act" ? HOLD_ARMS["coin-act-blind"] : HOLD_ARMS[armName];
    for (const scenario of shared.DECISION_HOLD_SCENARIOS) {
      const roles = shared.holdRoles(scenario);
      for (const rep of reps) {
        const [sc, opts] = build({ ...scenario, seed: hashedSeed(scenario.id, rep) });
        const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
        const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses });
        const row = holdRow(sc, roles, artifact, pulses);
        rows.push({ arm: armName, scene: scenario.id, rep, mode: "mock", holdPass: row.holdPass, holderSpeech: row.holderSpeech, speakerSpeech: row.speakerSpeech, failed: row.failed });
      }
    }
  }
  const verdict = decisionGateVerdict(rows, GATE_MUTANTS);
  const rowCoverage = checkDecisionRowCoverage(rows, reps, registry);
  if (rowCoverage.problems.length > 0) {
    verdict.problems.push(...rowCoverage.problems.map((p) => `frozen decision-gate row coverage mismatch: ${p}`));
    verdict.ok = false;
  }
  const scenes = shared.DECISION_HOLD_SCENARIOS.length;
  console.log(`decision gate: ${scenes} hold scenes x ${reps.length} replicates, provider blind to inhibition`);
  const majority = Math.floor(scenes / 2) + 1;
  for (const [name, a] of Object.entries(verdict.arms)) {
    const role =
      name === "engine-blind"
        ? "must pass all"
        : `killed: must fail a run in >=${majority}/${scenes} scenes and fail more runs than it passes — ${a.killed ? "killed" : "SURVIVES"}`;
    console.log(`  ${name.padEnd(18)} ${String(a.passed).padStart(2)}/${a.runs} runs pass, ${a.scenesFailing}/${scenes} scenes fail   (${role})`);
  }
  if (flag("--json")) {
    mkdirSync(dirname(flag("--json")), { recursive: true });
    writeFileSync(flag("--json"), JSON.stringify({ reps, scenes, ...verdict, rows }, null, 1) + "\n");
  }
  if (!verdict.ok) {
    console.error("decision gate FAILED:");
    for (const p of verdict.problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log("decision gate OK: the engine passes every hold run and every decision mutant is killed (fails a run in a strict majority of scenes and fails more runs than it passes).");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
