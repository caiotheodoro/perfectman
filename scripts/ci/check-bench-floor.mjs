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
 *  - the two reports do not cover the same runs, or
 *  - any base scene passes every one of its signals at zero pulses (its checks cannot tell the engine
 *    from no engine), unless it is listed in --allow-null.
 *
 * It also prints the pass rate of both arms twice: over all signals, and over the signals that can fail
 * under the mock. `no_llm_failures` and `forbidden_phrase_absent` pass in every mock arm, zero pulses
 * included; they matter for real-model runs and are not removed, only reported apart.
 *
 * Usage: node scripts/ci/check-bench-floor.mjs [--allow-null id1,id2] [--json <out.json>] <engine-report.json> <zero-pulse-report.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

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

export function checkFloor(engine, floor, allowNull = []) {
  const problems = [];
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
      allowNull,
    },
  };
}

function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const valueIdx = new Set(["--allow-null", "--json"].filter((f) => argv.includes(f)).map((f) => argv.indexOf(f) + 1));
  const positional = argv.filter((a, i) => !a.startsWith("--") && !valueIdx.has(i));
  if (positional.length !== 2) {
    console.error("usage: node scripts/ci/check-bench-floor.mjs [--allow-null id1,id2] [--json <out.json>] <engine-report.json> <zero-pulse-report.json>");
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
  const { problems, summary } = checkFloor(read(positional[0]), read(positional[1]), allowNull);
  const pct = (r) => `${(r.rate * 100).toFixed(1)}% (${r.passed}/${r.total})`;
  console.log(`bench floor: ${summary.scenes} scenes, ${summary.runs} runs`);
  console.log(`  all signals            engine ${pct(summary.engine.all)}   zero pulses ${pct(summary.zeroPulse.all)}`);
  console.log(`  without mock-invariant engine ${pct(summary.engine.discriminating)}   zero pulses ${pct(summary.zeroPulse.discriminating)}   [excludes ${MOCK_INVARIANT_KINDS.join(", ")}]`);
  if (valueOf("--json")) writeFileSync(valueOf("--json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  if (problems.length > 0) {
    console.error(`\nBENCH FLOOR FAILED:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log("BENCH FLOOR PASSED");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
