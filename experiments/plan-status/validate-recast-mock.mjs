#!/usr/bin/env node
/** Mock-only validation of the clean-room recasts. This is prefreeze stimulus checking, not model evidence. */
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const OUT = join(ROOT, "experiments/plan-status/results/mock-validation.json");

function signals(artifact) {
  return artifact.signalResults.map((s, i) => ({ index: i, signal: s.signal, passed: s.passed, skipped: s.skipped ?? false }));
}

export async function validateMock(root = ROOT) {
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const originals = shared.SCENARIO_REGISTRY;
  const registry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const rows = [];
  for (const recast of shared.PLAN_STATUS_SCENES) {
    const sourceId = recast.id.replace(/__cleanroom$/, "");
    const original = originals.find((s) => s.id === sourceId);
    if (!original) throw new Error(`missing original scene ${sourceId}`);
    const before = await ScenarioRunner.run(original, { llmMode: "mock" });
    const after = await ScenarioRunner.run(recast, { llmMode: "mock", personas: registry });
    rows.push({
      sourceId,
      recastId: recast.id,
      pulseCount: recast.pulseCount,
      originalSignals: signals(before),
      recastSignals: signals(after),
      signalPassEquality: signals(before).map((s, i) => ({ index: i, same: s.passed === signals(after)[i]?.passed })),
      changedPassingSignals: signals(before).filter((s, i) => s.passed !== signals(after)[i]?.passed).length,
    });
  }
  return {
    schemaVersion: 1,
    status: "mock-only-prefreeze-validation",
    languageModelRowsRead: false,
    note: "A mismatch does not invalidate the original scene; it marks a changed clean-room stimulus that must be fixed or declared before freezing.",
    rows,
  };
}

export function renderCheck(doc) {
  const problems = [];
  for (const row of doc.rows ?? []) {
    for (const s of row.signalPassEquality ?? []) {
      if (!s.same) problems.push(`${row.sourceId} signal ${s.index} changed pass state under the clean-room recast`);
    }
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--check")) {
    if (!existsSync(OUT)) {
      console.error("experiments/plan-status/results/mock-validation.json is missing");
      process.exit(1);
    }
    const problems = renderCheck(JSON.parse(readFileSync(OUT, "utf8")));
    if (problems.length) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log("plan-status clean-room recasts preserve mock pass/fail states");
  } else {
    const doc = await validateMock();
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(doc, null, 1)}\n`);
    const problems = renderCheck(doc);
    console.log(`${OUT} written; ${doc.rows.length} scene pairs compared; ${problems.length} changed pass states`);
    if (problems.length) process.exitCode = 1;
  }
}
