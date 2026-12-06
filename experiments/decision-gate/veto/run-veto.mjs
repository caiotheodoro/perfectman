#!/usr/bin/env node
/** Experiment 5 runner. Deterministic floors run in-process; live rows use an operator-started loopback OpenAI-compatible server, frozen order manifests, resume journals and the registered pilot gate. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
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

export async function runFloor({ writer = "valid-writer", out = "experiments/decision-gate/veto/floor-rows.jsonl", journalPath = "experiments/decision-gate/veto/floor-journal.jsonl", clusterLimit = 1, clusterLabel = "pilot", replicates = [0], arms = undefined, providerFactory = undefined, model = undefined, mode = undefined, deterministicFloor = true, beforeRow = undefined } = {}) {
  if (providerFactory === undefined && !["valid-writer", "silence-writer"].includes(writer)) throw new Error("writer must be valid-writer or silence-writer");
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personasDoc = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/persona-manifest.json"), "utf8"));
  const scenesDoc = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/scene-manifest.json"), "utf8"));
  const orderDoc = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/order-manifest.json"), "utf8"));
  const orderRows = new Map(orderDoc.rows.map((o) => [`${o.clusterId}|${o.replicate}`, o]));
  const personas = new Map(personasDoc.personas.map((p) => [p.core.id, { persona: p.core, pack: p.pack }]));
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const priorRows = existsSync(resolve(out)) ? readFileSync(resolve(out), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const rows = [...priorRows];
  const doneRows = new Set(priorRows.map((r) => r.rowCellId));
  const selectedScenes = scenesDoc.scenes.filter((s) => s.clusterLabel === clusterLabel).slice(0, clusterLimit);
  for (const sceneSpec of selectedScenes) for (const replicate of replicates) {
    const frozenOrder = orderRows.get(`${sceneSpec.clusterId}|${replicate}`);
    if (!frozenOrder && clusterLabel === "inferential") throw new Error(`missing frozen arm order for ${sceneSpec.clusterId}|${replicate}`);
    const armOrder = frozenOrder?.order ?? [...VETO_ARMS];
    for (const [armPosition, arm] of armOrder.entries()) {
      if (arms !== undefined && !arms.includes(arm)) continue;
      const modelId = model ?? writer;
      const rowCellId = `veto5:${sceneSpec.clusterId}:rep${replicate}:${arm}:${modelId}`;
      if (doneRows.has(rowCellId)) { console.error(`progress skip-complete rowCellId=${rowCellId}`); continue; }
      beforeRow?.(rowCellId);
      const scenario = shared.buildHoldScene(sceneSpec.recipe, sceneSpec.holder, sceneSpec.speaker, sceneSpec.sceneOptions ?? {});
      const generated = [];
      const calls = [];
      const blind = arm === "release-inhibition-blind" ? "inhibition" : arm === "release-state-blind" ? "state" : "full";
      const baseProvider = providerFactory ? providerFactory() : writer === "valid-writer" ? new ValidWriterProvider() : new SilenceWriterProvider();
      const measuredProvider = oneAttemptProvider(baseProvider, { rowCellId, record: (x) => calls.push(x) });
      const cpu0 = process.cpuUsage();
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
        personaPackHashes: { ...sceneSpec.personaPackHashes },
        recipe: sceneSpec.recipe,
        rep: replicate,
        replicate,
        arm,
        armPosition,
        armOrder: [...armOrder],
        orderHash: frozenOrder?.orderHash ?? null,
        orderSource: frozenOrder ? "order-manifest.json" : "fixed-pilot-operational-order",
        seed: scenario.seed,
        model: modelId,
        mode: mode ?? (writer === "valid-writer" ? "floor-valid" : "floor-silence"),
        deterministicFloor,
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
        parseFailures: generated.filter((g) => (g.operatorEvents ?? []).some((e) => e.type === "llm_failure" && !String(e.detail ?? "").startsWith("Retry provider call failed"))).length,
        fallbacks: generated.filter((g) => g.fallbackApplied === true).length,
        transportFailures: generated.filter((g) => g.providerFailed === true).length,
        timeoutCount: calls.filter((c) => /timeout|timed out/i.test(String(c.error ?? ""))).length,
        promptScanHitCount: calls.reduce((n, c) => n + (Array.isArray(c.promptScanHits) ? c.promptScanHits.length : 0), 0),
        suppressedMemoryWriteCount: generated.filter((g) => g.vetoed).reduce((n, g) => n + (Array.isArray(g.generatedIntent?.memoryWrites) ? g.generatedIntent.memoryWrites.length : 0), 0),
        appliedMemoryWriteCount: generated.filter((g) => !g.vetoed || arm !== "engine-veto-full").reduce((n, g) => n + (Array.isArray(g.generatedIntent?.memoryWrites) ? g.generatedIntent.memoryWrites.length : 0), 0),
        signalsPassed: 0,
        signalsTotal: 2,
        failed: [],
        holdPass: 0,
        llmCallIds: [...new Set(calls.filter((c) => c.direction === "request").map((c) => c.llmCallId))],
        callMetadata: calls,
        generatedEvidence: generated.map((g) => ({ agentId: g.agentId, pulseIndex: g.pulseIndex, productionClass: g.productionClass, vetoed: g.vetoed, generatedIntent: g.generatedIntent, fallbackApplied: g.fallbackApplied === true, providerFailed: g.providerFailed === true, latencyMs: g.latencyMs ?? null, llmUsage: g.llmUsage ?? null, operatorEvents: g.operatorEvents ?? [], measurement: g.measurement })),
        fallbackCount: artifact.fallbackCount,
        harnessCpuSeconds: Number((((process.cpuUsage(cpu0).user + process.cpuUsage(cpu0).system) / 1e6)).toFixed(6)),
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

function loopbackUrl(raw) {
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (["localhost", "127.0.0.1", "::1"].includes(host)) return raw;
  } catch { /* fall through */ }
  throw new Error("live provider base URL must be loopback-only (localhost, 127.0.0.1 or ::1)");
}

function verifyModelFile(path, model) {
  if (!path || !existsSync(path)) throw new Error(`model file for ${model.id} is absent; hash-verified operator staging is required before inference`);
  const bytes = readFileSync(path);
  const got = sha(bytes);
  if (bytes.length !== model.sizeBytes || got !== model.sha256) throw new Error(`model file hash/size mismatch for ${model.id}`);
}

async function waitForLocalServer(baseUrl, child, timeoutMs = 30_000) {
  const started = Date.now();
  const health = `${baseUrl.replace(/\/$/, "")}/models`;
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`llama-server exited early with code ${child.exitCode}`);
    try {
      const res = await fetch(health, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch { /* server is still starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for loopback model server at ${health}`);
}

function startModelServer(o, model, plan, baseUrl) {
  if (!o["--llama-server-bin"]) return undefined;
  const port = Number(new URL(baseUrl).port || 80);
  const child = spawn(o["--llama-server-bin"], [
    "--model", o["--model-file"],
    "--host", "127.0.0.1",
    "--port", String(port),
    "--ctx-size", String(plan.runtimeSettings.nCtx),
    "--threads", String(plan.runtimeSettings.workerThreadsPerModelServer),
    "--parallel", String(plan.runtimeSettings.maxCharacterContextsPerServer),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  child.stderr.on("data", (d) => console.error(`llama-server: ${String(d).trim()}`));
  return child;
}

async function runLive(o) {
  if (o["--live-approved"] !== "registered-live-operator") throw new Error("live inference requires --live-approved registered-live-operator");
  const plan = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/veto/plan-live.json"), "utf8"));
  const role = o["--model-role"] ?? "primary";
  const model = plan.models.find((m) => m.role === role) ?? plan.models[0];
  verifyModelFile(o["--model-file"], model);
  const baseUrl = loopbackUrl(o["--base-url"] ?? "http://127.0.0.1:8080/v1");
  const serverChild = startModelServer(o, model, plan, baseUrl);
  if (serverChild) await waitForLocalServer(baseUrl, serverChild);
  const { OpenAiCompatibleProvider } = await load("packages/server/dist/llm/openai-compatible-provider.js");
  const providerFactory = () => new OpenAiCompatibleProvider({
    providerType: "openai-compatible",
    baseUrl,
    modelName: model.id,
    maxInputTokens: plan.runtimeSettings.nCtx,
    maxOutputTokens: plan.runtimeSettings.maxOutputTokens,
    temperature: plan.runtimeSettings.temperature,
    timeoutMs: plan.runtimeSettings.timeoutSeconds * 1000,
    retryCount: 0,
    responseFormatJson: true,
  });
  const stem = `experiments/decision-gate/veto/live-${role}`;
  const statePath = resolve(`${stem}-state.json`);
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { schema: "veto-live-state/v1", model: model.id, t0: new Date().toISOString() };
  if (!existsSync(statePath)) writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
  const elapsedHours = () => (Date.now() - Date.parse(state.t0)) / 3_600_000;
  const beforeRow = (rowCellId) => {
    if (elapsedHours() >= 28) throw new Error(`registered T0+28h start cutoff reached before ${rowCellId}; incomplete confirmatory evidence is unavailable`);
  };
  const hardStop = setInterval(() => {
    if (elapsedHours() >= 30) {
      console.error("registered T0+30h hard stop reached; terminating live run");
      serverChild?.kill("SIGKILL");
      process.exit(24);
    }
  }, 1000);
  hardStop.unref();
  const common = { providerFactory, model: model.id, deterministicFloor: false, writer: "live", beforeRow };
  const pilot = await runFloor({ ...common, mode: "live-pilot", clusterLabel: "pilot", clusterLimit: 2, replicates: [0], arms: ["engine-veto-full", "release-full"], out: `${stem}-pilot-rows.jsonl`, journalPath: `${stem}-pilot-journal.jsonl` });
  const consults = pilot.reduce((n, r) => n + r.consultOpportunities, 0);
  const parsed = consults - pilot.reduce((n, r) => n + r.parseFailures, 0);
  const releaseSpeech = pilot.filter((r) => r.arm !== "engine-veto-full").reduce((n, r) => n + r.holderVisibleSpeech + r.speakerVisibleSpeech, 0);
  const gate = { consults, parsed, releaseSpeech, pass: parsed >= 18 && releaseSpeech >= 4 };
  writeFileSync(resolve(`${stem}-pilot-gate.json`), JSON.stringify({ schema: "veto-live-pilot-gate/v1", model: model.id, ...gate }, null, 2) + "\n");
  journal(resolve(`${stem}-pilot-journal.jsonl`), { kind: "pilot-gate", ...gate });
  if (!gate.pass) throw new Error(`GATE_FAILED parsed=${parsed}/${consults} releaseSpeech=${releaseSpeech}`);
  const rows = await runFloor({ ...common, mode: "live-confirmatory", clusterLabel: "inferential", clusterLimit: 30, replicates: [0, 1], out: `${stem}-rows.jsonl`, journalPath: `${stem}-journal.jsonl` });
  const effort = {
    schema: "veto-live-effort/v1", model: model.id, rows: rows.length,
    consultOpportunities: rows.reduce((n, r) => n + r.consultOpportunities, 0),
    harnessCpuSeconds: rows.reduce((n, r) => n + r.harnessCpuSeconds, 0),
    parseFailures: rows.reduce((n, r) => n + r.parseFailures, 0),
    timeoutCount: rows.reduce((n, r) => n + r.timeoutCount, 0),
    transportFailures: rows.reduce((n, r) => n + r.transportFailures, 0),
    fallbacks: rows.reduce((n, r) => n + r.fallbacks, 0),
    promptTokens: rows.reduce((n, r) => n + r.generatedEvidence.reduce((m, g) => m + (g.llmUsage?.prompt_tokens ?? 0), 0), 0),
    completionTokens: rows.reduce((n, r) => n + r.generatedEvidence.reduce((m, g) => m + (g.llmUsage?.completion_tokens ?? 0), 0), 0),
  };
  writeFileSync(resolve(`${stem}-effort.json`), JSON.stringify(effort, null, 2) + "\n");
  clearInterval(hardStop);
  if (serverChild) serverChild.kill("SIGTERM");
  return rows;
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const o = args(process.argv.slice(2));
  const work = o["--mode"] === "live"
    ? runLive(o)
    : runFloor({ writer: o["--writer"] ?? "valid-writer", out: o["--out"] ?? "experiments/decision-gate/veto/floor-rows.jsonl", journalPath: o["--journal"] ?? "experiments/decision-gate/veto/floor-journal.jsonl", clusterLimit: Number(o["--clusters"] ?? 1) });
  work.catch((e) => { console.error(e.stack ?? e.message); process.exit(1); });
}
