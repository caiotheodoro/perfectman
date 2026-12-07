#!/usr/bin/env node
/** Resumable instrumented runner for experiment 6. Protocol: PRE-REGISTRATION.md. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve, relative, basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXP6_ARMS, CUTOFF_ISO, REGISTERED_MODEL_ID, REGISTERED_MODEL_REVISION, REGISTERED_MODEL_SHA256, REGISTERED_MODEL_BYTES, WIRE_CALL_CAP_PER_ROW, exp6ArmOrder, exp6Row, exp6Seed, makeExp6Arm } from "./arms-v2.mjs";
import { buildExp6Scene } from "./scenes-v2.mjs";
import { recordingProvider, summarizeCalls } from "./measurement-v2.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
export const LIVE_SAMPLING = { temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 };
const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
  const need = (k) => {
    if (!o[k]) throw new Error(`missing ${k}`);
    return o[k];
  };
  const range = (s) => {
    const m = /^(\d+)-(\d+)$/.exec(s);
    if (m) return Array.from({ length: Number(m[2]) - Number(m[1]) + 1 }, (_, i) => Number(m[1]) + i);
    return s.split(",").map(Number);
  };
  const mode = need("--mode");
  if (mode !== "mock" && mode !== "live") throw new Error("--mode is mock or live");
  const arms = need("--arms").split(",");
  for (const a of arms) if (!EXP6_ARMS.includes(a)) throw new Error(`unknown arm ${a}`);
  const out = {
    mode,
    arms,
    reps: range(need("--reps")),
    out: resolve(need("--out")),
    rawDir: resolve(need("--raw-dir")),
    selection: resolve(need("--selection")),
    assignment: o["--assignment"] ? resolve(o["--assignment"]) : null,
    baseUrl: o["--base-url"],
    model: o["--model"],
    modelFile: o["--model-file"] ? resolve(o["--model-file"]) : null,
  };
  if (mode === "live") {
    if (!out.baseUrl || !out.model || !out.modelFile) throw new Error("live requires --base-url, --model and --model-file");
    if (out.model !== REGISTERED_MODEL_ID) throw new Error(`live model must be exactly ${REGISTERED_MODEL_ID}`);
    const url = new URL(out.baseUrl);
    if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname)) throw new Error("live base-url must be loopback");
  }
  return out;
}

function assertLiveModelFile(path) {
  const bytes = readFileSync(path);
  if (bytes.length !== REGISTERED_MODEL_BYTES) throw new Error(`registered model file has ${bytes.length} bytes, expected ${REGISTERED_MODEL_BYTES}`);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== REGISTERED_MODEL_SHA256) throw new Error(`registered model sha256 mismatch: ${hash}`);
  return { sha256: hash, bytes: bytes.length, path };
}

async function assertServedModel(baseUrl, file) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(new URL("/props", baseUrl), { signal: controller.signal });
    if (!res.ok) throw new Error(`/props returned HTTP ${res.status}`);
    const props = await res.json();
    const served = String(props.model_path ?? props.modelPath ?? props.model ?? "");
    if (basename(served) !== basename(file.path) && !served.includes(file.path)) throw new Error(`served model path ${served || "(absent)"} does not name the pinned GGUF file`);
    return { propsModelPath: served || null, validatedAgainstFile: file.path };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const selection = JSON.parse(readFileSync(args.selection, "utf8"));
  const assignment = args.assignment ? JSON.parse(readFileSync(args.assignment, "utf8")) : null;
  if (args.arms.includes("sequence-random-writer-knockout") && !assignment) {
    console.error("sequence-random-writer-knockout requires --assignment");
    process.exit(2);
  }
  const sceneIds = selection.selectedScenes.map((s) => s.id);
  const scenes = selection.selectedScenes.map((s) => ({ meta: s, scenario: buildExp6Scene(s.dose, s.holder, s.speaker) }));
  let modelProof = null;
  if (args.mode === "live") {
    const file = assertLiveModelFile(args.modelFile);
    modelProof = { ...file, revision: REGISTERED_MODEL_REVISION, served: await assertServedModel(args.baseUrl, file) };
  }

  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const shared = await load("packages/shared/dist/index.js");
  const server = await load("packages/server/dist/index.js");
  const mockModule = args.mode === "mock" ? await load("packages/eval/dist/bench/persona-aware-mock.js") : null;
  const packs = new Map();
  for (const p of shared.ALL_PERSONAS) {
    const pack = shared.getPersonaPackById(p.id);
    if (pack) packs.set(p.id, pack);
  }

  mkdirSync(dirname(args.out), { recursive: true });
  mkdirSync(args.rawDir, { recursive: true });
  const done = new Set();
  if (existsSync(args.out)) {
    for (const line of readFileSync(args.out, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      done.add(`${r.arm}|${r.id}|${r.rep}|${r.model ?? "mock"}`);
    }
  }
  const cutoffMs = Date.parse(CUTOFF_ISO);

  for (const rep of args.reps) for (const { meta, scenario } of scenes) {
    const fullOrder = exp6ArmOrder(sceneIds, scenario.id, rep);
    const order = fullOrder.filter((a) => args.arms.includes(a));
    for (const armName of order) {
      const key = `${armName}|${scenario.id}|${rep}|${args.mode === "live" ? args.model : "mock"}`;
      if (done.has(key)) continue;
      if (args.mode === "live" && Date.now() >= cutoffMs) {
        console.error(`stopped before ${key}: registered cutoff ${CUTOFF_ISO} reached`);
        return;
      }
      const seed = exp6Seed(scenario.id, rep);
      const roles = { holder: meta.holder, speaker: meta.speaker };
      const decisionTrace = [];
      const armFactory = makeExp6Arm(armName, { sceneId: scenario.id, rep, holder: meta.holder, speaker: meta.speaker, recorder: decisionTrace, assignment });
      const [sc, opts] = armFactory({ ...scenario, seed });
      const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
      const rowKey = `${armName}|${scenario.id}|${rep}`;
      const sink = { records: [] };
      const capState = { tripped: false };
      const measurementMeta = { ...roles, arm: armName, scene: scenario.id, rep, rowKey, cap: WIRE_CALL_CAP_PER_ROW };
      const instrumentedFactory = (innerFactory) => (llmConfig, agentId) => recordingProvider(innerFactory(llmConfig, agentId), measurementMeta, sink, capState);
      let providerFactory;
      if (args.mode === "live") {
        providerFactory = instrumentedFactory(() => new server.OpenAiCompatibleProvider({
          providerType: "openai-compatible",
          modelName: args.model,
          baseUrl: args.baseUrl,
          maxInputTokens: 4096,
          maxOutputTokens: LIVE_SAMPLING.maxOutputTokens,
          temperature: LIVE_SAMPLING.temperature,
          timeoutMs: LIVE_SAMPLING.timeoutMs,
          retryCount: 0,
          responseFormatJson: true,
          extraBody: { seed, top_p: LIVE_SAMPLING.top_p },
        }));
      } else {
        providerFactory = instrumentedFactory(mockModule.personaAwareProviderFactory(packs, seed));
      }
      const cpu0 = process.cpuUsage();
      const startedAt = new Date().toISOString();
      const artifact = await ScenarioRunner.run(sc, {
        llmMode: args.mode === "live" ? "local" : "mock",
        ...opts,
        pulseLimit: pulses,
        providerFactory,
        seed: sc.seed,
      });
      const cpu = process.cpuUsage(cpu0);
      const finishedAt = new Date().toISOString();
      const safe = `${armName}-${scenario.id}-rep${rep}`.replaceAll(/[^A-Za-z0-9_.-]/g, "_");
      const eventsName = `${safe}-events.json`;
      const callsName = `${safe}-calls.json`;
      const eventsPath = join(args.rawDir, eventsName);
      const callsPath = join(args.rawDir, callsName);
      const rawEventsDoc = { rowKey, arm: armName, scene: scenario.id, rep, mode: args.mode, events: artifact.events };
      const callsDoc = { rowKey, arm: armName, scene: scenario.id, rep, mode: args.mode, calls: sink.records };
      writeFileSync(eventsPath, JSON.stringify(rawEventsDoc, null, 1) + "\n");
      writeFileSync(callsPath, JSON.stringify(callsDoc, null, 1) + "\n");
      const relEvents = relative(dirname(args.out), eventsPath).replaceAll("\\", "/");
      const relCalls = relative(dirname(args.out), callsPath).replaceAll("\\", "/");
      const measurement = {
        ...summarizeCalls(sink.records, capState.tripped),
        rawEventsPath: relEvents,
        rawEventsSha256: sha256File(eventsPath),
        callLogPath: relCalls,
        callLogSha256: sha256File(callsPath),
      };
      const row = {
        arm: armName,
        id: scenario.id,
        scene: scenario.id,
        rep,
        seed,
        mode: args.mode,
        ...(args.mode === "live" ? { model: args.model, modelRevision: REGISTERED_MODEL_REVISION, modelFileSha256: REGISTERED_MODEL_SHA256, modelFileBytes: REGISTERED_MODEL_BYTES, baseUrl: args.baseUrl, servedModelPath: modelProof.served.propsModelPath } : {}),
        pulses,
        armPosition: fullOrder.indexOf(armName),
        armOrder: fullOrder,
        startedAt,
        finishedAt,
        ...exp6Row(sc, roles, artifact, pulses, decisionTrace, measurement),
        harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
      };
      appendFileSync(args.out, JSON.stringify(row) + "\n");
      done.add(key);
      console.error(`${armName} ${scenario.id} rep ${rep}: silent ${row.holderSilent}, holder ${row.holderSpeech}/${row.holderCalls}, calls ${row.providerWireCalls}, leaks ${row.knockoutPromptLeakCount}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
