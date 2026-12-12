#!/usr/bin/env node
/**
 * Mechanism-off arm for the behavior tests.
 *
 * The zero-pulse floor shows the signals need the engine to have run. This script asks the next
 * question: do they notice when a stage of the engine is missing? It compares a full run with a run
 * made with `--mechanism-off <stage>`, run by run, on the set of failed signals. That set is what the
 * gate reads, so a stage whose removal changes no set is a stage the gate cannot see.
 *
 * Fails (exit 1) when:
 *  - the mechanism-off report was not produced with `--mechanism-off`, or either report has a pulse limit, or
 *  - either report does not exactly cover the frozen behavior registry in canonical order and mock mode, or
 *  - the two reports do not cover the same runs, or
 *  - a run failed a signal and its report does not say which, or
 *  - no run differs in any recorded field (the stage was not switched off), or
 *  - no run's failed signals differ, unless the blind-spots ledger lists the stage, or
 *  - the ledger lists the stage and some scene now fails more with it off in every one of its
 *    variants (a stale entry).
 *
 * Probe rows are recorded rather than gated, but their ordinary-pass / indeterminate / ordinary-non-pass states
 * are tallied and compared row by row so a future indeterminate row is not indistinguishable from a boolean failure.
 *
 * Why the stale rule is per scene and not per run. A listed stage used to be called stale as soon
 * as one run's failed signals differed. Changing nothing but the seed does that too: a few scenes
 * have a threshold inside the spread of the dice (docs/bench/behavior-floor.md, "The dice"), so
 * any change that re-rolls a trajectory flips a run or two in either direction. A scene written to
 * expose the stage fails more without it in every variant. That is what the rule now asks for.
 * Smaller changes are printed on every run and do not fail. The rule for a stage that is not
 * listed is unchanged: one run is enough to pass.
 *
 * Exits 2 on a ledger entry with no reason.
 *
 * --blind-spots: the ledger of known blind spots (default: bench-known-blind-spots.json beside this
 * script). A listed stage is printed as a limitation on every run.
 *
 * Usage: node scripts/ci/check-bench-mechanism.mjs [--blind-spots <ledger.json>] [--registry <registry.json>] [--json <out.json>] <engine-report.json> <mechanism-off-report.json>
 *
 * --registry supplies an exact registry mirror for focused tests or deliberately narrowed local slices;
 * the committed default is the full frozen registry and coverage is never count-only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_BLIND_SPOTS, failedSignalSet } from "./check-bench-floor.mjs";
import { checkBehaviorCoverage, readBehaviorRegistry } from "./behavior-registry-coverage.mjs";

const sceneOf = (runId) => runId.split("__")[0];

/**
 * Scenes where every variant fails a strict superset of the engine's failed signals with the stage
 * off. `pairs` is [runId, engineFailed[], offFailed[]] for every comparable run.
 */
export function scenesFailingMoreInEveryVariant(pairs) {
  const byScene = new Map();
  for (const [id, a, b] of pairs) {
    const more = b.length > a.length && a.every((s) => b.includes(s));
    byScene.set(sceneOf(id), (byScene.get(sceneOf(id)) ?? true) && more);
  }
  return [...byScene].filter(([, all]) => all).map(([scene]) => scene).sort();
}

/** mechanism key -> reason. Throws on an entry with no mechanism or no reason. */
export function readBlindSpotMechanisms(ledger) {
  const out = new Map();
  for (const entry of ledger?.insensitiveToMechanismOff ?? []) {
    if (typeof entry.mechanism !== "string" || entry.mechanism === "" || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      throw new Error(`blind-spots ledger entry needs a mechanism and a reason: ${JSON.stringify(entry)}`);
    }
    out.set(entry.mechanism, entry.reason);
  }
  return out;
}

/** Count ordinary passes, ordinary non-passes, and explicit indeterminate probe rows separately. */
export function probeTriStateTally(report) {
  const rows = report.perScenario ?? [];
  const total = rows.reduce((a, r) => a + (r.probeTotal ?? 0), 0);
  const passed = rows.reduce((a, r) => a + (r.probePasses ?? 0), 0);
  const indeterminate = report.probesIndeterminate ?? rows.reduce((a, r) => a + (r.probeIndeterminate ?? 0), 0);
  const ordinaryNonPasses = Math.max(total - passed - indeterminate, 0);
  return {
    total,
    passed,
    indeterminate,
    indeterminatePct: total > 0 ? indeterminate / total : 0,
    ordinaryNonPasses,
    ordinaryNonPassPct: total > 0 ? ordinaryNonPasses / total : 0,
    passRate: report.probePassRate ?? 0,
    passRateCountsIndeterminateAsNonPass: true,
  };
}

const probeOutcomeKey = (run) =>
  [
    run.probePasses ?? 0,
    run.probeIndeterminate ?? 0,
    run.probeTotal ?? 0,
    // Counts alone cannot see a same-count permutation of probe identities or pass/indeterminate states.
    JSON.stringify(run.probeStates ?? null),
  ].join("/");

const VALID_PROBE_VERDICTS = new Set(["pass", "fail", "indeterminate"]);
const probeStateCompare = (a, b) => a.probe.localeCompare(b.probe) || a.verdict.localeCompare(b.verdict);

/** Stable per-probe rows are mandatory evidence. A report without them must fail closed, not degrade to counts. */
export function probeStatesShapeProblems(report, label = "report") {
  const problems = [];
  for (const run of report.perScenario ?? []) {
    const id = run.id ?? "<missing id>";
    if (!Array.isArray(run.probeStates)) {
      problems.push(`${label} run ${id} has missing or non-array probeStates`);
      continue;
    }
    const seen = new Set();
    let malformed = false;
    for (const [index, state] of run.probeStates.entries()) {
      if (state === null || typeof state !== "object" || Array.isArray(state) || typeof state.probe !== "string" || state.probe === "" || !VALID_PROBE_VERDICTS.has(state.verdict)) {
        problems.push(`${label} run ${id} has malformed probeStates[${index}]`);
        malformed = true;
        break;
      }
      if (seen.has(state.probe)) {
        problems.push(`${label} run ${id} has duplicate probeStates identity ${state.probe}`);
        malformed = true;
        break;
      }
      seen.add(state.probe);
    }
    if (malformed) continue;
    const sorted = [...run.probeStates].sort(probeStateCompare);
    if (JSON.stringify(sorted) !== JSON.stringify(run.probeStates)) problems.push(`${label} run ${id} probeStates are not in canonical sorted order`);
    if (run.probeStates.length !== (run.probeTotal ?? 0)) problems.push(`${label} run ${id} probeStates length ${run.probeStates.length} does not equal probeTotal ${run.probeTotal ?? 0}`);
    const passes = run.probeStates.filter((state) => state.verdict === "pass").length;
    const indeterminate = run.probeStates.filter((state) => state.verdict === "indeterminate").length;
    if (passes !== (run.probePasses ?? 0)) problems.push(`${label} run ${id} probeStates pass count ${passes} does not equal probePasses ${run.probePasses ?? 0}`);
    if (indeterminate !== (run.probeIndeterminate ?? 0)) problems.push(`${label} run ${id} probeStates indeterminate count ${indeterminate} does not equal probeIndeterminate ${run.probeIndeterminate ?? 0}`);
  }
  return problems;
}

export function checkMechanism(engine, off, knownInsensitive = new Map(), registry = null) {
  const problems = [];
  problems.push(...probeStatesShapeProblems(engine, "engine report"));
  problems.push(...probeStatesShapeProblems(off, "mechanism-off report"));
  if (registry) {
    const engineCoverage = checkBehaviorCoverage(engine, registry).problems;
    const offCoverage = checkBehaviorCoverage(off, registry).problems;
    if (engineCoverage.length > 0) problems.push(`engine report behavior registry coverage is not exact: ${engineCoverage.join("; ")}`);
    if (offCoverage.length > 0) problems.push(`mechanism-off report behavior registry coverage is not exact: ${offCoverage.join("; ")}`);
  }
  const stages = Array.isArray(off.mechanismOff) ? [...off.mechanismOff].sort() : [];
  const mechanism = stages.join(",");
  if (stages.length === 0) problems.push("the mechanism-off report has no mechanismOff; it must be run with --mechanism-off <stage>");
  if (engine.mechanismOff !== undefined) problems.push(`the engine report was run with --mechanism-off ${JSON.stringify(engine.mechanismOff)}; it must be a full run`);
  if (engine.pulseLimit !== undefined || off.pulseLimit !== undefined) problems.push("both reports must be full runs, with no --pulse-limit");
  const engineIds = (engine.perScenario ?? []).map((s) => s.id).sort();
  const offIds = (off.perScenario ?? []).map((s) => s.id).sort();
  if (engineIds.length === 0) problems.push("the engine report has no runs");
  if (JSON.stringify(engineIds) !== JSON.stringify(offIds)) problems.push(`the reports cover different runs (${engineIds.length} against ${offIds.length})`);

  const offRuns = new Map((off.perScenario ?? []).map((s) => [s.id, s]));
  const runsChanged = [];
  const signalSetsChanged = [];
  const probeOutcomeRowsChanged = [];
  const unnamed = [];
  const pairs = [];
  for (const e of engine.perScenario ?? []) {
    const o = offRuns.get(e.id);
    if (!o) continue;
    if (JSON.stringify(e) !== JSON.stringify(o)) runsChanged.push(e.id);
    if (probeOutcomeKey(e) !== probeOutcomeKey(o)) probeOutcomeRowsChanged.push(e.id);
    const a = failedSignalSet(e), b = failedSignalSet(o);
    if (a === null || b === null) unnamed.push(e.id);
    else {
      if (a !== b) signalSetsChanged.push(e.id);
      pairs.push([e.id, JSON.parse(a), JSON.parse(b)]);
    }
  }
  const scenesFailingMore = scenesFailingMoreInEveryVariant(pairs);
  if (unnamed.length > 0) problems.push(`${unnamed.length} run(s) failed a signal without naming it, so the two arms cannot be compared: ${unnamed.join(", ")}`);

  const comparable = problems.length === 0;
  const declared = knownInsensitive.has(mechanism);
  if (comparable && runsChanged.length === 0) {
    problems.push(`switching off ${mechanism} changed nothing the report records in any run, so the stage was not switched off or does nothing in these scenes`);
  } else if (comparable && signalSetsChanged.length === 0 && !declared) {
    problems.push(`switching off ${mechanism} changes ${runsChanged.length} run(s) and no run's failed signals, so the gate cannot tell the engine from an engine without it`);
  } else if (comparable && scenesFailingMore.length > 0 && declared) {
    problems.push(`the blind-spots ledger entry for ${mechanism} is stale: every variant of ${scenesFailingMore.join(", ")} now fails more signals with it off. Remove the entry.`);
  }
  const stale = comparable && declared && scenesFailingMore.length > 0;
  return {
    problems,
    summary: {
      mechanism,
      runs: engineIds.length,
      runsChanged: runsChanged.length,
      signalSetsChanged,
      scenesFailingMore,
      probeOutcomeRowsChanged,
      probeTriState: { engine: probeTriStateTally(engine), mechanismOff: probeTriStateTally(off) },
      probePassRate: { engine: engine.probePassRate, mechanismOff: off.probePassRate },
      signalPassRate: { engine: engine.signalPassRate, mechanismOff: off.signalPassRate },
      knownInsensitive: declared && !stale ? knownInsensitive.get(mechanism) : undefined,
    },
  };
}

function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const valueIdx = new Set(["--blind-spots", "--json", "--registry"].filter((f) => argv.includes(f)).map((f) => argv.indexOf(f) + 1));
  const positional = argv.filter((a, i) => !a.startsWith("--") && !valueIdx.has(i));
  if (positional.length !== 2) {
    console.error("usage: node scripts/ci/check-bench-mechanism.mjs [--blind-spots <ledger.json>] [--registry <registry.json>] [--json <out.json>] <engine-report.json> <mechanism-off-report.json>");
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
  const ledgerPath = valueOf("--blind-spots") ?? DEFAULT_BLIND_SPOTS;
  let knownInsensitive;
  try {
    knownInsensitive = readBlindSpotMechanisms(JSON.parse(readFileSync(ledgerPath, "utf8")));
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
  const { problems, summary } = checkMechanism(read(positional[0]), read(positional[1]), knownInsensitive, registry);
  const pct = (r) => `${((r ?? 0) * 100).toFixed(1)}%`;
  console.log(`bench mechanism-off: ${summary.mechanism || "(none)"}, ${summary.runs} runs`);
  console.log(`  runs changed in a recorded field: ${summary.runsChanged} of ${summary.runs}`);
  console.log(`  runs whose failed signals changed: ${summary.signalSetsChanged.length} of ${summary.runs}`);
  console.log(`  scenes that fail more in every variant: ${summary.scenesFailingMore.length}${summary.scenesFailingMore.length > 0 ? ` (${summary.scenesFailingMore.join(", ")})` : ""}`);
  console.log(`  signal pass  engine ${pct(summary.signalPassRate.engine)}   ${summary.mechanism} off ${pct(summary.signalPassRate.mechanismOff)}`);
  console.log(`  probe pass   engine ${pct(summary.probePassRate.engine)}   ${summary.mechanism} off ${pct(summary.probePassRate.mechanismOff)}   [probes are recorded, not gated; pass rates count indeterminate as non-pass]`);
  console.log(`  probe states engine pass/indeterminate/ordinary-non-pass ${summary.probeTriState.engine.passed}/${summary.probeTriState.engine.indeterminate}/${summary.probeTriState.engine.ordinaryNonPasses} of ${summary.probeTriState.engine.total}   off ${summary.probeTriState.mechanismOff.passed}/${summary.probeTriState.mechanismOff.indeterminate}/${summary.probeTriState.mechanismOff.ordinaryNonPasses} of ${summary.probeTriState.mechanismOff.total}; rows changed: ${summary.probeOutcomeRowsChanged.length}`);
  if (valueOf("--json")) writeFileSync(valueOf("--json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  if (problems.length > 0) {
    console.error(`\nBENCH MECHANISM-OFF FAILED:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  if (summary.knownInsensitive) {
    console.log(`KNOWN LIMITATION, allowed by the blind-spots ledger: the gate does not respond to ${summary.mechanism} being off.\n  ${summary.knownInsensitive}`);
    if (summary.signalSetsChanged.length > 0) {
      console.log(`NOTE: ${summary.signalSetsChanged.length} run(s) fail different signals with ${summary.mechanism} off (${summary.signalSetsChanged.join(", ")}), and no scene fails more in every variant. A change of seed alone does this, so the ledger entry stands.`);
    }
  }
  console.log("BENCH MECHANISM-OFF PASSED");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
