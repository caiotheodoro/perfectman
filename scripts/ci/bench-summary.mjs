#!/usr/bin/env node
/** Clock-free summary of the bench reports. Usage: bench-summary.mjs [--check] (reads out/*.json) */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkFloor, readBlindSpotScenes } from "./check-bench-floor.mjs";
import { checkMechanism, readBlindSpotMechanisms } from "./check-bench-mechanism.mjs";

const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const baseScene = (id) => id.replace(/__v\d+$/, "");
const MOCK_INVARIANT_KINDS = ["no_llm_failures", "forbidden_phrase_absent"];

function variantlessTally(report) {
  const runs = report.perScenario;
  const perScene = [];
  const byScene = new Map();
  for (const run of runs) {
    const scene = baseScene(run.id);
    if (!byScene.has(scene)) {
      byScene.set(scene, { scene, runs: 0, signalsPassed: 0, signalsTotal: 0 });
      perScene.push(byScene.get(scene));
    }
    const s = byScene.get(scene);
    s.runs++;
    s.signalsPassed += run.signalsPassed;
    s.signalsTotal += run.signalsTotal;
  }
  const invariant = MOCK_INVARIANT_KINDS.map((kind) => report.signalsByKind?.[kind] ?? { passed: 0, total: 0 });
  const invariantPassed = invariant.reduce((a, k) => a + k.passed, 0);
  const invariantTotal = invariant.reduce((a, k) => a + k.total, 0);
  const signalsPassed = runs.reduce((a, r) => a + r.signalsPassed, 0);
  const signalsTotal = runs.reduce((a, r) => a + r.signalsTotal, 0);
  const substantivePassed = signalsPassed - invariantPassed;
  const substantiveTotal = signalsTotal - invariantTotal;
  const probeTotal = runs.reduce((a, r) => a + (r.probeTotal ?? 0), 0);
  const probePassed = runs.reduce((a, r) => a + (r.probePasses ?? 0), 0);
  const probeIndeterminate = report.probesIndeterminate ?? runs.reduce((a, r) => a + (r.probeIndeterminate ?? 0), 0);
  const probeOrdinaryNonPasses = Math.max(probeTotal - probePassed - probeIndeterminate, 0);
  return {
    scenes: perScene.length,
    runs: runs.length,
    signalsPassed,
    signalsTotal,
    signalPassRate: signalsPassed / signalsTotal,
    mockInvariantKinds: {
      kinds: MOCK_INVARIANT_KINDS,
      signalsPassed: invariantPassed,
      signalsTotal: invariantTotal,
    },
    withoutMockInvariantKinds: {
      kinds: MOCK_INVARIANT_KINDS,
      signalsPassed: substantivePassed,
      signalsTotal: substantiveTotal,
      signalPassRate: substantivePassed / substantiveTotal,
    },
    probes: {
      // `passRate` keeps the behavior-report denominator for backwards compatibility. The explicit counts/rates
      // below prevent an indeterminate row from becoming indistinguishable from an ordinary boolean non-pass.
      passRate: report.probePassRate,
      passRateCountsIndeterminateAsNonPass: true,
      total: probeTotal,
      passed: probePassed,
      indeterminate: probeIndeterminate,
      indeterminatePct: probeTotal > 0 ? probeIndeterminate / probeTotal : 0,
      ordinaryNonPasses: probeOrdinaryNonPasses,
      ordinaryNonPassPct: probeTotal > 0 ? probeOrdinaryNonPasses / probeTotal : 0,
      byProbe: Object.fromEntries(Object.entries(report.probeAverages ?? {}).map(([probe, x]) => [probe, {
        passedPct: x.passedPct,
        indeterminatePct: x.indeterminatePct ?? 0,
      }])),
    },
    perScene,
  };
}

function decisionGateSummary(report) {
  const rows = report.rows ?? [];
  return {
    scenes: report.scenes?.length ?? new Set(rows.map((r) => r.scene)).size,
    replicates: report.reps?.length ?? new Set(rows.map((r) => r.rep)).size,
    runs: rows.length,
    ok: report.ok,
    survivors: report.survivors ?? [],
    arms: Object.fromEntries(Object.entries(report.arms ?? {}).map(([arm, x]) => [arm, {
      runs: x.runs,
      passed: x.passed,
      scenesFailing: x.scenesFailing,
      ...(x.killed === undefined ? {} : { killed: x.killed }),
    }])),
  };
}

export function summary(dir = "out") {
  const registry = read("scripts/ci/behavior-registry.json");
  const active = registry.scenarios.filter((s) => s.status === "active");
  const known = read("scripts/ci/bench-known-failures.json").knownFailures;
  const blind = read("scripts/ci/bench-known-blind-spots.json");
  const engineReport = read(`${dir}/behavior.json`);
  const zeroReport = read(`${dir}/behavior-zero-pulse.json`);
  const offReport = read(`${dir}/behavior-inhibitions-off.json`);
  const floorCheck = checkFloor(engineReport, zeroReport, [], readBlindSpotScenes(blind));
  const mechanismCheck = checkMechanism(engineReport, offReport, readBlindSpotMechanisms(blind));
  const out = {
    version: "bench-summary-v1",
    registry: {
      source: registry.source,
      scenes: active.length,
      runs: active.reduce((a, s) => a + s.runs.length, 0),
      runIds: active.flatMap((s) => s.runs.map((r) => r.id)),
    },
    engine: variantlessTally(engineReport),
    zeroPulse: variantlessTally(zeroReport),
    inhibitionsOff: variantlessTally(offReport),
    floorComparison: {
      scenes: floorCheck.summary.scenes,
      runs: floorCheck.summary.runs,
      scenesToldApart: floorCheck.summary.scenes - floorCheck.summary.scenesIndistinctFromZeroPulses.length,
      runsToldApart: floorCheck.summary.runs - floorCheck.summary.runsIndistinctFromZeroPulses.length,
      scenesIndistinctFromZeroPulses: floorCheck.summary.scenesIndistinctFromZeroPulses.length,
      runsIndistinctFromZeroPulses: floorCheck.summary.runsIndistinctFromZeroPulses.length,
    },
    mechanismComparison: {
      mechanism: mechanismCheck.summary.mechanism,
      runs: mechanismCheck.summary.runs,
      runsChanged: mechanismCheck.summary.runsChanged,
      signalSetsChanged: mechanismCheck.summary.signalSetsChanged.length,
      scenesFailingMoreInEveryVariant: mechanismCheck.summary.scenesFailingMore.length,
      probeOutcomeRowsChanged: mechanismCheck.summary.probeOutcomeRowsChanged.length,
      probeTriState: mechanismCheck.summary.probeTriState,
    },
    knownFailures: {
      entries: known.length,
      runs: known.reduce((a, k) => a + k.runs.length, 0),
      signals: known.map((k) => ({ scenario: k.scenario, runs: k.runs.length, signal: `${k.signal.kind}${k.signal.eventType ? `: ${k.signal.eventType}` : ""}` })),
    },
    blindSpots: {
      indistinctFromZeroPulses: blind.indistinctFromZeroPulses.map((x) => ({ scenario: x.scenario, reason: x.reason })),
      indistinctFromZeroPulsesCount: blind.indistinctFromZeroPulses.length,
      insensitiveToMechanismOff: blind.insensitiveToMechanismOff.map((x) => ({ mechanism: x.mechanism, reason: x.reason })),
      insensitiveToMechanismOffCount: blind.insensitiveToMechanismOff.length,
    },
  };
  try {
    out.decisionGate = decisionGateSummary(read(`${dir}/decision-gate.json`));
  } catch {
    out.decisionGate = { status: "not present in this bench output directory" };
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const text = JSON.stringify(summary(), null, 1) + "\n";
  if (process.argv.includes("--check")) {
    if (readFileSync("docs/bench/summary.json", "utf8") !== text) {
      console.error("docs/bench/summary.json differs from the bench reports; run bench-summary.mjs");
      process.exit(1);
    }
    console.log("docs/bench/summary.json matches the bench reports");
  } else writeFileSync("docs/bench/summary.json", text);
}
