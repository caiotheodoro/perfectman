#!/usr/bin/env node
/** Derives the README's live-signal limitation counts from committed experiment-2 artifacts. No clock fields. */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const readJsonl = (p) => readFileSync(join(ROOT, p), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

export async function liveSignalLimitations() {
  const shared = await import(pathToFileURL(join(ROOT, "packages/shared/dist/index.js")).href);
  const rows = readJsonl("experiments/decision-gate/results/live-rows.jsonl");
  const failures = readJson("experiments/decision-gate/hold/results/exp2-signal-failures.json");
  const mockRows = readJsonl("experiments/decision-gate/hold/results/exp2-mock-4-pulses.jsonl");
  const privateScenes = ["motive_avoidance", "motive_repair"];
  const exclusionScenes = ["v1_exclusion_inferred"];
  const relevant = [...privateScenes, ...exclusionScenes];
  const failedEverywhere = (kindPred) => {
    const inBothRuns = ["registered", "rerun"].every((run) =>
      failures[run].failures.some((f) => relevant.includes(f.scene) && kindPred(f.signal) && f.failedInEveryArm === true),
    );
    const count = relevant.filter((scene) =>
      ["registered", "rerun"].every((run) =>
        failures[run].failures.some((f) => f.scene === scene && kindPred(f.signal) && f.failedInEveryArm === true),
      ),
    ).length;
    return { count, inBothRuns };
  };
  const privateFailures = failedEverywhere((s) => s.kind === "private_channel_created");
  const exclusionFailures = failedEverywhere((s) => s.kind === "emotion_rises" && s.field === "fearOfExclusion");
  const mockRelevantFailures = mockRows.filter((r) => relevant.includes(r.scene) && (r.signalsPassed ?? 0) < (r.signalsTotal ?? 0)).length;
  return {
    version: "live-signal-limitations-v1",
    sourceArtifacts: [
      "experiments/decision-gate/results/live-rows.jsonl",
      "experiments/decision-gate/hold/results/exp2-signal-failures.json",
      "experiments/decision-gate/hold/results/exp2-mock-4-pulses.jsonl",
    ],
    pulsesObservedInLiveRows: rows.every((r) => r.pulses === rows[0].pulses) ? rows[0].pulses : null,
    fullPulseCountOfPrivateChannelScenes: Math.max(...privateScenes.map((id) => shared.getScenario(id).pulseCount)),
    privateChannelScenesExpected: privateScenes.length,
    privateChannelSignalsFailedInEveryArmAndBothRuns: privateFailures.count,
    exclusionScenesExpected: exclusionScenes.length,
    exclusionSignalFailedInEveryArmAndBothRuns: exclusionFailures.count,
    armsPerRun: failures.registered.arms.length,
    liveRunsCompared: 2,
    mockRelevantSignalsFailedAtSamePulseCount: mockRelevantFailures,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const text = JSON.stringify(await liveSignalLimitations(), null, 1) + "\n";
  const out = join(ROOT, "docs/evidence/live-signal-limitations.json");
  if (process.argv.includes("--check")) {
    if (readFileSync(out, "utf8") !== text) {
      console.error("docs/evidence/live-signal-limitations.json is stale; run scripts/ci/live-signal-limitations.mjs");
      process.exit(1);
    }
    console.log("live signal limitations artifact is current");
  } else writeFileSync(out, text);
}
