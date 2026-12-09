#!/usr/bin/env node
/**
 * Zero-pulse floor for the behavior tests.
 *
 * The bench runs every scenario through the engine and checks expected signals. This script asks what
 * the same signals score when the engine never runs: the same scenarios at `--pulse-limit 0`, where the
 * state is the scenario's seed and the only events are the history it seeded.
 *
 * Fails (exit 1) when:
 *  - the floor report was not produced with `--pulse-limit 0`, or
 *  - either report does not exactly cover the frozen behavior registry in canonical order and mock mode, or
 *  - the two reports do not cover the same runs, or
 *  - any base scene passes every one of its signals at zero pulses (its checks cannot tell the engine
 *    from no engine), unless it is listed in --allow-null, or
 *  - any base scene fails exactly the same signals in both arms on every one of its runs (a failure
 *    shared by both arms hides that nothing separates them), unless the blind-spots ledger lists it, or
 *  - the ledger lists a scene that the two arms now tell apart (a stale entry), or
 *  - a run failed a signal and its report does not say which.
 *
 * Exits 2 on a ledger entry with no reason.
 *
 * It also prints the pass rate of both arms twice: over all signals, and over the signals that can fail
 * under the mock. `no_llm_failures` and `forbidden_phrase_absent` pass in every mock arm, zero pulses
 * included; they matter for real-model runs and are not removed, only reported apart.
 *
 * --blind-spots: the ledger of scenes known to be indistinguishable from zero pulses (default:
 * bench-known-blind-spots.json beside this script). An entry is a named, reasoned exception. It is
 * printed on every run and it removes no signal from either arm's pass rate.
 *
 * Usage: node scripts/ci/check-bench-floor.mjs [--allow-null id1,id2] [--blind-spots <ledger.json>] [--registry <registry.json>] [--json <out.json>] <engine-report.json> <zero-pulse-report.json>
 *
 * --registry supplies an exact registry mirror for focused tests or deliberately narrowed local slices;
 * the committed default is the full frozen registry and coverage is never count-only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkBehaviorCoverage, readBehaviorRegistry } from "./behavior-registry-coverage.mjs";

export const DEFAULT_BLIND_SPOTS = join(dirname(fileURLToPath(import.meta.url)), "bench-known-blind-spots.json");

/** Signal kinds the mock cannot fail: it emits no llm_failure and never says a forbidden phrase. */
export const MOCK_INVARIANT_KINDS = ["no_llm_failures", "forbidden_phrase_absent"];

const baseId = (runId) => runId.split("__")[0];

export function passRates(report) {
  let passed = 0, total = 0, dPassed = 0, dTotal = 0;
  for (const [kind, k] of Object.entries(report.signalsByKind ?? {})) {
    passed += k.passed;
    total += k.total;
    if (!MOCK_INVARIANT_KINDS.includes(kind)) {
      dPassed += k.passed;
      dTotal += k.total;
    }
  }
  return {
    all: { passed, total, rate: total > 0 ? passed / total : 0 },
    discriminating: { passed: dPassed, total: dTotal, rate: dTotal > 0 ? dPassed / dTotal : 0 },
  };
}

/** Base scenes whose every run passed every signal. */
export function scenesPassingEverything(report) {
  const byBase = new Map();
  for (const s of report.perScenario ?? []) {
    const ok = !s.failed && s.signalPassRate === 1;
    byBase.set(baseId(s.id), (byBase.get(baseId(s.id)) ?? true) && ok);
  }
  return [...byBase.entries()].filter(([, ok]) => ok).map(([id]) => id).sort();
}

/** Key order must not decide whether two signals are the same one. */
function canonicalSignal(signal) {
  const obj = typeof signal === "string" ? JSON.parse(signal) : signal;
  return JSON.stringify(Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** The failed signals of one run as a sorted, comparable string; null when the run does not name them. */
export function failedSignalSet(run) {
  const named = run.signalsFailed ?? [];
  const missing = (run.signalsTotal ?? 0) - (run.signalsPassed ?? 0);
  if (run.failed || named.length !== missing) return null;
  return JSON.stringify(named.map((f) => canonicalSignal(f.signal)).sort());
}

/**
 * Base scenes whose every run fails exactly the same signals in both arms, the empty set included.
 * Returns `{ scenes, runs, unnamed }`: the scene ids, the run ids with equal sets (in any scene), and
 * the run ids whose failures a report does not name.
 */
export function scenesIndistinctFromFloor(engine, floor) {
  const floorRuns = new Map((floor.perScenario ?? []).map((s) => [s.id, s]));
  const byBase = new Map();
  const runs = [];
  const unnamed = [];
  for (const e of engine.perScenario ?? []) {
    const f = floorRuns.get(e.id);
    if (!f) continue;
    const a = failedSignalSet(e), b = failedSignalSet(f);
    if (a === null || b === null) {
      unnamed.push(e.id);
      byBase.set(baseId(e.id), false);
      continue;
    }
    if (a === b) runs.push(e.id);
    byBase.set(baseId(e.id), (byBase.get(baseId(e.id)) ?? true) && a === b);
  }
  return { scenes: [...byBase.entries()].filter(([, same]) => same).map(([id]) => id).sort(), runs, unnamed };
}

/** scene id -> reason. Throws on an entry with no scenario or no reason. */
export function readBlindSpotScenes(ledger) {
  const out = new Map();
  for (const entry of ledger?.indistinctFromZeroPulses ?? []) {
    if (typeof entry.scenario !== "string" || entry.scenario === "" || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      throw new Error(`blind-spots ledger entry needs a scenario and a reason: ${JSON.stringify(entry)}`);
    }
    out.set(entry.scenario, entry.reason);
  }
  return out;
}

export function checkFloor(engine, floor, allowNull = [], knownIndistinct = new Map(), registry = null) {
  const problems = [];
  if (registry) {
    const engineCoverage = checkBehaviorCoverage(engine, registry).problems;
    const floorCoverage = checkBehaviorCoverage(floor, registry).problems;
    if (engineCoverage.length > 0) problems.push(`engine report behavior registry coverage is not exact: ${engineCoverage.join("; ")}`);
    if (floorCoverage.length > 0) problems.push(`zero-pulse report behavior registry coverage is not exact: ${floorCoverage.join("; ")}`);
  }
  if (floor.pulseLimit !== 0) problems.push(`the floor report has pulseLimit ${JSON.stringify(floor.pulseLimit)}; it must be run with --pulse-limit 0`);
  if (engine.pulseLimit !== undefined) problems.push(`the engine report was run with --pulse-limit ${engine.pulseLimit}; it must be a full run`);
  const engineIds = (engine.perScenario ?? []).map((s) => s.id).sort();
  const floorIds = (floor.perScenario ?? []).map((s) => s.id).sort();
  if (engineIds.length === 0) problems.push("the engine report has no runs");
  if (JSON.stringify(engineIds) !== JSON.stringify(floorIds)) problems.push(`the reports cover different runs (${engineIds.length} against ${floorIds.length})`);
  const scenes = new Set(floorIds.map(baseId));
  const unknownAllow = allowNull.filter((id) => !scenes.has(id));
  if (unknownAllow.length > 0) problems.push(`--allow-null names scene(s) not in the report: ${unknownAllow.join(", ")}`);
  const indistinct = scenesPassingEverything(floor).filter((id) => !allowNull.includes(id));
  if (indistinct.length > 0) {
    problems.push(`${indistinct.length} scene(s) pass every signal with zero pulses run, so their signals do not test the engine: ${indistinct.join(", ")}`);
  }
  const same = scenesIndistinctFromFloor(engine, floor);
  if (same.unnamed.length > 0) {
    problems.push(`${same.unnamed.length} run(s) failed a signal without naming it, so the two arms cannot be compared: ${same.unnamed.join(", ")}`);
  }
  // A scene that passes everything at zero pulses is reported above; --allow-null declares it for both rules.
  const passing = new Set(scenesPassingEverything(floor));
  const equalSets = same.scenes.filter((id) => !allowNull.includes(id) && !passing.has(id));
  const undeclared = equalSets.filter((id) => !knownIndistinct.has(id));
  if (undeclared.length > 0) {
    problems.push(`${undeclared.length} scene(s) fail exactly the same signals with zero pulses run as with the engine, so no signal tells the two apart: ${undeclared.join(", ")}`);
  }
  const stale = [...knownIndistinct.keys()].filter((id) => scenes.has(id) && !same.scenes.includes(id)).sort();
  if (stale.length > 0) {
    problems.push(`${stale.length} blind-spots ledger entr${stale.length === 1 ? "y is" : "ies are"} stale, the arms now differ on: ${stale.join(", ")}. Remove the entry.`);
  }
  const e = passRates(engine), f = passRates(floor);
  return {
    problems,
    summary: {
      scenes: scenes.size,
      runs: floorIds.length,
      engine: e,
      zeroPulse: f,
      margin: { all: e.all.rate - f.all.rate, discriminating: e.discriminating.rate - f.discriminating.rate },
      scenesPassingEverythingAtZeroPulses: scenesPassingEverything(floor),
      scenesIndistinctFromZeroPulses: same.scenes,
      runsIndistinctFromZeroPulses: same.runs,
      knownIndistinct: equalSets.filter((id) => knownIndistinct.has(id)).map((id) => ({ scenario: id, reason: knownIndistinct.get(id) })),
      allowNull,
    },
  };
}

function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const valueIdx = new Set(["--allow-null", "--json", "--blind-spots", "--registry"].filter((f) => argv.includes(f)).map((f) => argv.indexOf(f) + 1));
  const positional = argv.filter((a, i) => !a.startsWith("--") && !valueIdx.has(i));
  if (positional.length !== 2) {
    console.error("usage: node scripts/ci/check-bench-floor.mjs [--allow-null id1,id2] [--blind-spots <ledger.json>] [--registry <registry.json>] [--json <out.json>] <engine-report.json> <zero-pulse-report.json>");
    process.exit(2);
  }
  const read = (p) => {
    try {
      const r = JSON.parse(readFileSync(p, "utf8"));
      if (r.version !== "behavior-report-v1") throw new Error(`unexpected report version: ${r.version}`);
      return r;
    } catch (err) {
      console.error(`cannot read bench report at ${p}: ${err.message}`);
      process.exit(2);
    }
  };
  const allowNull = (valueOf("--allow-null") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ledgerPath = valueOf("--blind-spots") ?? DEFAULT_BLIND_SPOTS;
  let knownIndistinct;
  try {
    knownIndistinct = readBlindSpotScenes(JSON.parse(readFileSync(ledgerPath, "utf8")));
  } catch (err) {
    console.error(`cannot use blind-spots ledger at ${ledgerPath}: ${err.message}`);
    process.exit(2);
  }
  let registry;
  try {
    registry = readBehaviorRegistry(valueOf("--registry"));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const { problems, summary } = checkFloor(read(positional[0]), read(positional[1]), allowNull, knownIndistinct, registry);
  const pct = (r) => `${(r.rate * 100).toFixed(1)}% (${r.passed}/${r.total})`;
  console.log(`bench floor: ${summary.scenes} scenes, ${summary.runs} runs`);
  console.log(`  all signals            engine ${pct(summary.engine.all)}   zero pulses ${pct(summary.zeroPulse.all)}`);
  console.log(`  without mock-invariant engine ${pct(summary.engine.discriminating)}   zero pulses ${pct(summary.zeroPulse.discriminating)}   [excludes ${MOCK_INVARIANT_KINDS.join(", ")}]`);
  console.log(`  scenes the arms tell apart: ${summary.scenes - summary.scenesIndistinctFromZeroPulses.length} of ${summary.scenes}   runs: ${summary.runs - summary.runsIndistinctFromZeroPulses.length} of ${summary.runs}`);
  if (summary.knownIndistinct.length > 0) {
    console.log(`${summary.knownIndistinct.length} scene(s) fail the same signals in both arms, allowed by the blind-spots ledger (no signal of theirs tests the engine):`);
    for (const k of summary.knownIndistinct) console.log(`  ${k.scenario}: ${k.reason}`);
  }
  if (valueOf("--json")) writeFileSync(valueOf("--json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  if (problems.length > 0) {
    console.error(`\nBENCH FLOOR FAILED:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("BENCH FLOOR PASSED");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
