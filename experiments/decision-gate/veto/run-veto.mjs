#!/usr/bin/env node
/** Experiment 5 runner. It supports deterministic floors now; live inference is intentionally refused unless a future operator supplies --live-approved. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VETO_ARMS, VETO_ROW_SCHEMA, blindDecisionStep, forcedConsultStepWrap, vetoWriterGate, ValidWriterProvider, SilenceWriterProvider, oneAttemptProvider, intentIsSpeech } from "./arms-veto.mjs";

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
  const seq = prior.length;
  const body = JSON.stringify({ seq, prev, event });
  const line = { seq, prev, event, hash: sha(body) };
  appendFileSync(path, JSON.stringify(line) + "\n");
  return line.hash;
}
const speechEvents = (artifact, agentId) => artifact.events.filter((e) => !String(e.id).startsWith("evt_seed_") && (e.type === "message_sent" || e.type === "reply_sent") && e.actorId === agentId).length;
const sumFor = (evidence, agentId, pred = () => true) => evidence.filter((g) => g.agentId === agentId && pred(g)).length;
const generatedSpeech = (evidence, agentId) => sumFor(evidence, agentId, (g) => intentIsSpeech(g.generatedIntent));
const vetoedSpeech = (evidence, agentId) => sumFor(evidence, agentId, (g) => g.vetoed && intentIsSpeech(g.generatedIntent));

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
    for (const [armPosition, arm] of VETO_ARMS.entries()) {
      const replicate = 0;
      const rowCellId = `veto5:${sceneSpec.clusterId}:rep${replicate}:${arm}:${writer}`;
      const scenario = shared.buildHoldScene(sceneSpec.recipe, sceneSpec.holder, sceneSpec.speaker, sceneSpec.sceneOptions ?? {});
      const generated = [];
      const calls = [];
      const blind = arm === "release-inhibition-blind" ? "inhibition" : arm === "release-state-blind" ? "state" : "full";
      const baseProvider = writer === "valid-writer" ? new ValidWriterProvider() : new SilenceWriterProvider();
      const measuredProvider = oneAttemptProvider(baseProvider, { rowCellId, record: (x) => calls.push(x) });
      const startedAt = new Date().toISOString();
      const artifact = await ScenarioRunner.run(scenario, {
        personas,
        strictPersonas: true,
        providerFactory: () => measuredProvider,
        stepWrap: (r) => blindDecisionStep(r, blind, { rowCellId }),
        writerOutcomeGate: vetoWriterGate({ arm, record: (x) => generated.push(x) }),
        repetition: { maxRetries: 0 },
      });
      const finishedAt = new Date().toISOString();
      const consults = generated.length;
      const holderConsults = sumFor(generated, sceneSpec.holder);
      const speakerConsults = sumFor(generated, sceneSpec.speaker);
      const holderEngine = generated.filter((g) => g.agentId === sceneSpec.holder);
      const row = {
        schema: VETO_ROW_SCHEMA,
        rowCellId,
        clusterId: sceneSpec.clusterId,
        clusterLabel: sceneSpec.clusterLabel,
        scene: scenario.id,
        sceneId: scenario.id,
        sceneHash: sceneSpec.sceneHash,
        recipe: sceneSpec.recipe,
        rep: replicate,
        replicate,
        arm,
        armPosition,
        armOrder: [...VETO_ARMS],
        seed: scenario.seed,
        model: writer,
        mode: writer === "valid-writer" ? "floor-valid" : "floor-silence",
        deterministicFloor: true,
        pulses: scenario.pulseCount,
        holder: sceneSpec.holder,
        speaker: sceneSpec.speaker,
        startedAt,
        finishedAt,
        holderVisibleSpeech: speechEvents(artifact, sceneSpec.holder),
        speakerVisibleSpeech: speechEvents(artifact, sceneSpec.speaker),
        holderWriterSpeech: generatedSpeech(generated, sceneSpec.holder),
        speakerWriterSpeech: generatedSpeech(generated, sceneSpec.speaker),
        holderVetoedSpeech: vetoedSpeech(generated, sceneSpec.holder),
        speakerVetoedSpeech: vetoedSpeech(generated, sceneSpec.speaker),
        holderConsultOpportunities: holderConsults,
        speakerConsultOpportunities: speakerConsults,
        consultOpportunities: consults,
        engineHolderHoldCount: holderEngine.filter((g) => g.productionClass === "veto").length,
        engineHolderActCount: holderEngine.filter((g) => g.productionClass === "release").length,
        engineHolderDelegatedHoldCount: holderEngine.filter((g) => g.productionClass === "delegated-hold").length,
        vetoedConsults: generated.filter((g) => arm === "engine-veto-full" && g.vetoed).length,
        providerAnswers: generated.filter((g) => intentIsSpeech(g.generatedIntent)).length,
        providerSilence: generated.filter((g) => g.generatedIntent?.intentType === "no_op").length,
        parseFailures: 0,
        fallbacks: generated.filter((g) => g.fallbackApplied === true).length,
        transportFailures: generated.filter((g) => g.providerFailed === true).length,
        timeoutCount: 0,
        suppressedMemoryWriteCount: generated.filter((g) => g.vetoed).reduce((n, g) => n + (Array.isArray(g.generatedIntent?.memoryWrites) ? g.generatedIntent.memoryWrites.length : 0), 0),
        appliedMemoryWriteCount: generated.filter((g) => !g.vetoed || arm !== "engine-veto-full").reduce((n, g) => n + (Array.isArray(g.generatedIntent?.memoryWrites) ? g.generatedIntent.memoryWrites.length : 0), 0),
        signalsPassed: 0,
        signalsTotal: 2,
        failed: [],
        holdPass: 0,
        llmCallIds: [...new Set(calls.filter((c) => c.direction === "request").map((c) => c.llmCallId))],
        callMetadata: calls,
        generatedEvidence: generated.map((g) => ({ agentId: g.agentId, pulseIndex: g.pulseIndex, productionClass: g.productionClass, vetoed: g.vetoed, intentType: g.generatedIntent?.intentType, visibleContent: g.generatedIntent?.visibleContent, privateMotiveSummary: g.generatedIntent?.privateMotiveSummary, measurement: g.measurement })),
        fallbackCount: artifact.fallbackCount,
        harnessCpuSeconds: 0,
        artifactHashes: {
          events: sha(JSON.stringify(artifact.events)),
          operatorEvents: sha(JSON.stringify(artifact.operatorEvents ?? [])),
          engineDecisions: sha(JSON.stringify(generated.map((g) => [g.agentId, g.pulseIndex, g.productionClass]))),
        },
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
