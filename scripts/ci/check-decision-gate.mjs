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
 *  - the engine fails any hold scene in any replicate, or
 *  - any decision mutant passes every scene in every replicate (the gate cannot see that mutant).
 *
 * The mutants replace or remove the decision and leave the rest of the step alone
 * (experiments/decision-gate/hold/arms-hold.mjs): always-act, coin-act, never-act, zero-pulse,
 * inhibitions-off, decision-blind, noop-branch-acts, any-hold-acts, inverted.
 *
 * What this is: a regression pin on the decision stage. The scenes were selected to be sensitive
 * under this mock (experiments/decision-gate/hold/select-holds.mjs), so a green run is not a
 * finding about the engine and says nothing about whether a held turn is good behavior.
 *
 * Usage (after `pnpm -r build`): node scripts/ci/check-decision-gate.mjs [--reps 0-2] [--json out.json]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

/** rows: [{ arm, scene, rep, holdPass }] -> per-arm counts and the gate's verdict */
export function decisionGateVerdict(rows, mutants) {
  const by = new Map();
  for (const r of rows) {
    const a = by.get(r.arm) ?? { runs: 0, passed: 0, failedScenes: new Set() };
    a.runs++;
    a.passed += r.holdPass;
    if (!r.holdPass) a.failedScenes.add(r.scene);
    by.set(r.arm, a);
  }
  const problems = [];
  const engine = by.get("engine-blind");
  if (!engine || engine.runs === 0) problems.push("no engine-blind run");
  else if (engine.passed < engine.runs) problems.push(`the engine fails ${engine.runs - engine.passed} of ${engine.runs} hold runs: ${[...engine.failedScenes].join(", ")}`);
  const survivors = [];
  for (const m of mutants) {
    const a = by.get(m);
    if (!a || a.runs === 0) problems.push(`no run for mutant ${m}`);
    else if (a.passed === a.runs) survivors.push(m);
  }
  if (survivors.length > 0) problems.push(`decision mutant(s) pass every hold run: ${survivors.join(", ")}`);
  const arms = Object.fromEntries([...by].map(([k, a]) => [k, { runs: a.runs, passed: a.passed, scenesFailing: a.failedScenes.size }]));
  return { ok: problems.length === 0, problems, survivors, arms };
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
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const { HOLD_ARMS, GATE_MUTANTS, hashedSeed, holdRow } = await load("experiments/decision-gate/hold/arms-hold.mjs");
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
        rows.push({ arm: armName, scene: scenario.id, rep, holdPass: row.holdPass, holderSpeech: row.holderSpeech, speakerSpeech: row.speakerSpeech, failed: row.failed });
      }
    }
  }
  const verdict = decisionGateVerdict(rows, GATE_MUTANTS);
  const scenes = shared.DECISION_HOLD_SCENARIOS.length;
  console.log(`decision gate: ${scenes} hold scenes x ${reps.length} replicates, provider blind to inhibition`);
  for (const [name, a] of Object.entries(verdict.arms)) {
    const role = name === "engine-blind" ? "must pass all" : "must fail some";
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
  console.log("decision gate OK: the engine passes every hold run and every decision mutant fails at least one.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
