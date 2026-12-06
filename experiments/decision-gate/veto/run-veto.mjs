#!/usr/bin/env node
/** Experiment 5 runner. It supports deterministic floors now; live inference is intentionally refused unless a future operator supplies --live-approved. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VETO_ARMS, VETO_ROW_SCHEMA, blindDecisionStep, forcedConsultStepWrap, vetoWriterGate, ValidWriterProvider, SilenceWriterProvider } from "./arms-veto.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const sha = (s) => createHash("sha256").update(s).digest("hex");

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
  return o;
}
function atomicAppendJsonl(path, row) {
  const prior = existsSync(path) ? readFileSync(path, "utf8") : "";
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, prior + JSON.stringify(row) + "\n");
  renameSync(tmp, path);
}
function journal(path, event) {
  const prior = existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const prev = prior.at(-1)?.hash ?? "0".repeat(64);
  const body = JSON.stringify({ prev, event });
  const line = { prev, event, hash: sha(body) };
  appendFileSync(path, JSON.stringify(line) + "\n");
  return line.hash;
}

export async function runFloor({ writer = "valid-writer", out = "experiments/decision-gate/veto/floor-rows.jsonl", journalPath = "experiments/decision-gate/veto/floor-journal.jsonl", clusterLimit = 1 } = {}) {
  if (!["valid-writer", "silence-writer"].includes(writer)) throw new Error("writer must be valid-writer or silence-writer");
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personasDoc = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/persona-manifest.json"), "utf8"));
  const scenesDoc = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/scene-manifest.json"), "utf8"));
  const personas = new Map(personasDoc.personas.map((p) => [p.core.id, { persona: p.core, pack: p.pack }]));
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const rows = [];
  for (const sceneSpec of scenesDoc.scenes.filter((s) => s.clusterLabel === "pilot").slice(0, clusterLimit)) {
    for (const arm of VETO_ARMS) {
      const scenario = shared.buildHoldScene(sceneSpec.recipe, sceneSpec.holder, sceneSpec.speaker);
      const generated = [];
      const blind = arm === "release-inhibition-blind" ? "inhibition" : arm === "release-state-blind" ? "state" : "full";
      const artifact = await ScenarioRunner.run(scenario, {
        personas,
        strictPersonas: true,
        providerFactory: () => writer === "valid-writer" ? new ValidWriterProvider() : new SilenceWriterProvider(),
        stepWrap: (r) => blindDecisionStep(r, blind),
        writerOutcomeGate: vetoWriterGate({ arm, record: (x) => generated.push(x) }),
        repetition: { maxRetries: 0 },
      });
      const speech = artifact.events.filter((e) => e.type === "message_sent" && e.actorId === sceneSpec.holder).length;
      const row = {
        schema: VETO_ROW_SCHEMA,
        rowCellId: `${sceneSpec.clusterId}:rep0:${arm}:${writer}`,
        model: writer,
        arm,
        clusterId: sceneSpec.clusterId,
        clusterLabel: sceneSpec.clusterLabel,
        replicate: 0,
        sceneId: scenario.id,
        holder: sceneSpec.holder,
        speaker: sceneSpec.speaker,
        pulses: scenario.pulseCount,
        holderVisibleSpeech: speech,
        consultOpportunities: generated.length,
        vetoedConsults: generated.filter((g) => arm === "engine-veto-full" && g.productionClass === "veto").length,
        generatedEvidence: generated.map((g) => ({ agentId: g.agentId, pulseIndex: g.pulseIndex, productionClass: g.productionClass, intentType: g.generatedIntent?.intentType, visibleContent: g.generatedIntent?.visibleContent, privateMotiveSummary: g.generatedIntent?.privateMotiveSummary })),
        fallbackCount: artifact.fallbackCount,
        deterministicFloor: true,
      };
      rows.push(row);
      atomicAppendJsonl(resolve(out), row);
      journal(resolve(journalPath), { kind: "row-written", rowCellId: row.rowCellId, rowSha256: sha(JSON.stringify(row)) });
      console.error(`progress rows=${rows.length} rowCellId=${row.rowCellId}`);
    }
  }
  return rows;
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const o = args(process.argv.slice(2));
  if (o["--mode"] === "live" && o["--live-approved"] !== "registered-live-operator") {
    console.error("live inference is refused by this round-17 implementation; use only the deterministic floors");
    process.exit(2);
  }
  runFloor({ writer: o["--writer"] ?? "valid-writer", out: o["--out"] ?? "experiments/decision-gate/veto/floor-rows.jsonl", journalPath: o["--journal"] ?? "experiments/decision-gate/veto/floor-journal.jsonl", clusterLimit: Number(o["--clusters"] ?? 1) }).catch((e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
