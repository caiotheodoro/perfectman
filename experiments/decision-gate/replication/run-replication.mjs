#!/usr/bin/env node
/**
 * Outcome-blind resumable runner skeleton for experiment 5. This file is
 * implemented prefreeze but is not executed here. It writes rows only; it never
 * prints outcome fields and never invokes analysis.
 *
 * Usage after the maintainer-controlled freeze, and only then:
 *   node experiments/decision-gate/replication/run-replication.mjs --mode live \
 *     --base-url http://127.0.0.1:18821/v1 --model <model> --out rows-<model>.jsonl \
 *     --calls calls-<model>.jsonl --cpu-budget <row-start-threshold-seconds> \
 *     --envelope envelope.json --server-instance-id <id> --journal rows-<model>.journal.jsonl \
 *     --sessions sessions-<model>.jsonl --open-row-url http://127.0.0.1:<port>/measurement/rows/open \
 *     --close-row-url http://127.0.0.1:<port>/measurement/rows/close \
 *     --external-freeze-proof <schema-explicit-custody-proof-input.json>
 * `--cpu-budget` is a row-start scientific threshold, not a hard host cap. The
 * hard host cap belongs to the server process wrapper; hitting either boundary
 * invalidates rather than truncates evidence.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDirectExecution } from "./direct-entry.mjs";
import { hashedSeed, holdRow } from "../hold/arms-hold.mjs";
import { REPLICATION_ARMS, replicationOrder, yokedRandom } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { appendRowJournal, reconcileMeasurementJournal } from "./row-journal.mjs";
import { closeMeasurementRow, finalizeMeasurementBinding, measurementRequestFields, measurementRowId, measurementRowIdentity, openMeasurementRow } from "../../measurement-runtime/envelope.mjs";
import { countAcceptedCalls } from "./pilot-operational.mjs";
import { classifyPath, readControlledUtf8 } from "./evidence-kernel.mjs";
import { verifyExactLocalFreezeClosure } from "./check-replication.mjs";
import { readExternalFreezeProofInput } from "./external-freeze-proof.mjs";
import { parseStrictJson, parseStrictJsonl } from "../../measurement-runtime/strict-json.mjs";

/** Exact experiment-4 live sampling values, copied as constants so importing this skeleton never executes the frozen experiment-4 runner module. */
export const LIVE_SAMPLING = Object.freeze({ temperature: 0.7, top_p: 0.95, maxOutputTokens: 400, timeoutMs: 900_000 });
export const MAX_CALLS_PER_ROW = 6;
export const MAX_IN_ROW_OVERRUN_SECONDS = MAX_CALLS_PER_ROW * (LIVE_SAMPLING.timeoutMs / 1000);

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
function readControlledUtf8Path(path, { absentAsNull = false } = {}) {
  if (!path) return absentAsNull ? null : "";
  const type = classifyPath(path);
  if (type === "absent" && absentAsNull) return null;
  if (type !== "regular-file") throw new Error(`boundary violation: controlled measurement input is ${type}: ${path}`);
  return readControlledUtf8(dirname(path), basename(path), { rejectHardLinks: true });
}

function jsonlLines(text) {
  const problems = [];
  const records = parseStrictJsonl(text, "confirmatory JSONL input", problems);
  if (problems.length > 0) throw new Error("confirmatory JSONL input is malformed or contains duplicate object keys");
  return records;
}


export function armsForRep(plan, rep) {
  return plan.arms.filter((arm) => plan.replicates[arm]?.includes(rep));
}

export function modelCpuSecondsSoFar(callsLogPath) {
  const text = readControlledUtf8Path(callsLogPath, { absentAsNull: true });
  if (text === null) return 0;
  let total = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const call = parseStrictJson(line, { label: "call log record" });
    total += Number(call.cpu_s ?? 0);
  }
  return total;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i]] = argv[++i];
  const need = (k) => {
    if (!o[k]) throw new Error(`missing ${k}`);
    return o[k];
  };
  const mode = need("--mode");
  if (mode !== "mock" && mode !== "live") throw new Error("--mode is mock or live");
  if (mode === "live") {
    for (const key of ["--base-url", "--model", "--envelope", "--server-instance-id", "--journal", "--open-row-url", "--close-row-url", "--calls", "--sessions", "--external-freeze-proof"]) need(key);
  }
  return {
    mode,
    out: resolve(need("--out")),
    baseUrl: o["--base-url"],
    model: o["--model"],
    calls: o["--calls"] ? resolve(o["--calls"]) : null,
    cpuBudget: o["--cpu-budget"] === undefined ? null : Number(o["--cpu-budget"]),
    envelopePath: o["--envelope"] ? resolve(o["--envelope"]) : null,
    serverInstanceId: o["--server-instance-id"],
    journal: o["--journal"] ? resolve(o["--journal"]) : null,
    sessions: o["--sessions"] ? resolve(o["--sessions"]) : null,
    openRowUrl: o["--open-row-url"],
    closeRowUrl: o["--close-row-url"],
    externalFreezeProofPath: o["--external-freeze-proof"] ? resolve(o["--external-freeze-proof"]) : null,
    scenes: o["--scenes"] ? o["--scenes"].split(",").filter(Boolean) : REGISTERED_FRAME.cells.map((c) => c.id),
  };
}

function readRows(path) {
  const text = readControlledUtf8Path(path, { absentAsNull: true });
  return text === null ? [] : jsonlLines(text);
}

export function plannedRowTotal(plan = REGISTERED_PLAN, frame = REGISTERED_FRAME) {
  return frame.cells.length * plan.arms.reduce((sum, arm) => sum + plan.replicates[arm].length, 0);
}

/**
 * Explicit pre-execution boundary for live confirmatory mode. Both gates must
 * pass before output-directory creation, dynamic runtime loading, row opening,
 * provider construction, or row start. The proof input is schema/custody only:
 * it is not self-asserted evidence that the external tag/comment facts exist.
 */
export function validateLivePreExecutionBoundary({ replicationDir = HERE, repoRoot = ROOT, externalFreezeProofPath = null } = {}) {
  const local = verifyExactLocalFreezeClosure({ replicationDir, repoRoot, protocolFile: "PRE-REGISTRATION.md", manifestFile: "FROZEN.sha256" });
  if (!local.ok) throw new Error(`confirmatory runner refuses live start: local final freeze closure verification failed with ${local.problems.length} structural problem(s)`);
  if (!externalFreezeProofPath) throw new Error("confirmatory runner refuses live start without --external-freeze-proof naming a schema-explicit custody/proof input artifact");
  readExternalFreezeProofInput(externalFreezeProofPath);
  return true;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (!Number.isFinite(args.cpuBudget) || args.cpuBudget < 0) throw new Error("--cpu-budget is required and must be a non-negative finite row-start threshold in CPU seconds; completed-call CPU may overrun it within a row");
  let envelope = null;
  let experimentId = null;
  if (args.mode === "live") {
    validateLivePreExecutionBoundary({ replicationDir: HERE, repoRoot: ROOT, externalFreezeProofPath: args.externalFreezeProofPath });
    envelope = parseStrictJson(readControlledUtf8Path(args.envelopePath), { label: "measurement envelope" });
    experimentId = envelope.experimentId;
    if (typeof experimentId !== "string" || experimentId.length === 0) throw new Error("measurement envelope lacks experimentId");
    if (experimentId === "exp5-replication-prefreeze-operational-pilot-v1") throw new Error("pilot experiment identity is prohibited in the confirmatory runner");
    const server = envelope.servers?.find((candidate) => candidate.serverInstanceId === args.serverInstanceId);
    if (!server) throw new Error("serverInstanceId is absent from the measurement envelope");
    if (server.modelArtifact?.servedModelId !== args.model) throw new Error("--model must exactly equal the envelope server servedModelId");
    const reconciliation = reconcileMeasurementJournal({ journalPath: args.journal, rowsPath: args.out, callsPath: args.calls, sessionsPath: args.sessions });
    if (!reconciliation.valid) throw new Error(`measurement row/journal reconciliation failed closed: ${reconciliation.problems.join("; ")}`);
  }
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const personaRegistry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const frameIds = new Set(REGISTERED_FRAME.cells.map((c) => c.id));
  const unknown = args.scenes.filter((id) => !frameIds.has(id));
  if (unknown.length > 0) throw new Error(`unknown replication scene id(s): ${unknown.join(", ")}`);
  const scenarios = REGISTERED_FRAME.cells.filter((cell) => args.scenes.includes(cell.id)).map((cell) => shared.buildHoldScene(cell.recipe, cell.holder, cell.speaker));

  let providerFactory;
  let activeIdentity = null;
  if (args.mode === "live") {
    const { OpenAiCompatibleProvider } = await load("packages/server/dist/index.js");
    providerFactory = (seed) => () => new OpenAiCompatibleProvider({
      providerType: "openai-compatible",
      modelName: args.model,
      baseUrl: args.baseUrl,
      maxInputTokens: 4096,
      maxOutputTokens: LIVE_SAMPLING.maxOutputTokens,
      temperature: LIVE_SAMPLING.temperature,
      timeoutMs: LIVE_SAMPLING.timeoutMs,
      retryCount: 0,
      responseFormatJson: true,
      extraBody: { seed, top_p: LIVE_SAMPLING.top_p, ...(activeIdentity ? { measurement: measurementRequestFields(activeIdentity) } : {}) },
    });
  }

  mkdirSync(dirname(args.out), { recursive: true });
  const rowsSoFar = readRows(args.out);
  const modelKey = args.mode === "live" ? args.model : "mock";
  const done = new Set(rowsSoFar.map((r) => `${r.arm}|${r.scene}|${r.rep}|${r.model ?? "mock"}`));
  const planned = plannedRowTotal();
  const maxRep = Math.max(...Object.values(REGISTERED_PLAN.replicates).flat());

  for (const scenario of scenarios) {
    const roles = shared.holdRoles(scenario);
    for (let rep = 0; rep <= maxRep; rep++) {
      const activeArms = armsForRep(REGISTERED_PLAN, rep);
      if (activeArms.length === 0) continue;
      const order = replicationOrder(activeArms, scenario.id, rep);
      for (const [position, armName] of order.entries()) {
        const key = `${armName}|${scenario.id}|${rep}|${modelKey}`;
        if (done.has(key)) continue;
        if (rowsSoFar.length >= planned) throw new Error("structural row cap reached; starting another row is impossible for this model design");
        const callsText = readControlledUtf8Path(args.calls, { absentAsNull: true });
        const acceptedCallCount = callsText === null ? 0 : callsText.split("\n").filter((line) => line.trim()).length;
        if (acceptedCallCount > planned * MAX_CALLS_PER_ROW) throw new Error("structural provider-call cap exceeded; the attempt is invalid and must stop");
        if (modelCpuSecondsSoFar(args.calls) >= args.cpuBudget) {
          console.error(`stopped before starting a new row: row-start compute threshold reached; ${done.size}/${planned} rows written`);
          return;
        }
        const seed = hashedSeed(scenario.id, rep);
        const seeded = { ...scenario, seed };
        let armFn = REPLICATION_ARMS[armName];
        if (armName === "yoked-random") {
          const engineRow = rowsSoFar.find((r) => r.arm === "engine" && r.scene === scenario.id && r.rep === rep && (r.model ?? "mock") === modelKey);
          if (!engineRow) throw new Error(`cannot start yoked-random for ${scenario.id} rep ${rep}: its paired engine row is not written`);
          armFn = yokedRandom(
            { [roles.holder]: engineRow.holderCalls, [roles.speaker]: engineRow.speakerCalls },
            { sceneId: scenario.id, rep, model: modelKey, pulses: shared.HOLD_PULSES },
          );
        }
        if (!armFn) throw new Error(`unknown replication arm ${armName}`);
        const [sc, opts] = armFn(seeded);
        const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
        let rowId = null;
        let identity = null;
        if (args.mode === "live") {
          rowId = measurementRowId({ experimentId, arm: armName, sceneId: scenario.id, replicate: rep, modelId: args.model, seed });
          identity = measurementRowIdentity({ envelope, serverInstanceId: args.serverInstanceId, rowId });
          await openMeasurementRow(args.openRowUrl, identity);
          appendRowJournal(args.journal, { kind: "exp5-confirmatory-journal-v1", rowId, arm: armName, scene: scenario.id, rep, model: args.model, state: "opened" });
          activeIdentity = identity;
        }
        const cpu0 = process.cpuUsage();
        const startedAt = new Date().toISOString();
        let artifact;
        try {
          artifact = await ScenarioRunner.run(sc, {
          llmMode: args.mode === "live" ? "local" : "mock",
          ...opts,
          pulseLimit: pulses,
          personas: personaRegistry,
            ...(providerFactory ? { providerFactory: providerFactory(sc.seed), seed: sc.seed } : {}),
          });
        } catch (error) {
          if (args.mode === "live" && rowId) appendRowJournal(args.journal, { kind: "exp5-confirmatory-journal-v1", rowId, arm: armName, scene: scenario.id, rep, model: args.model, state: "failed", errorClass: error?.constructor?.name ?? "Error" });
          throw error;
        } finally {
          activeIdentity = null;
        }
        const cpu = process.cpuUsage(cpu0);
        const finishedAt = new Date().toISOString();
        if ((artifact.providerCalls ?? 0) > MAX_CALLS_PER_ROW) throw new Error(`provider wire-call count exceeded the structural per-row cap of ${MAX_CALLS_PER_ROW}; row is invalid and is not committed`);
        if ((artifact.providerCalls ?? 0) + acceptedCallCount > planned * MAX_CALLS_PER_ROW) throw new Error("structural provider-call cap would be exceeded; row is invalid and is not committed");
        let finalBinding = null;
        if (args.mode === "live") {
          const acceptedCalls = countAcceptedCalls(args.calls, rowId);
          if (acceptedCalls !== (artifact.providerCalls ?? 0)) throw new Error(`accepted server-call count ${acceptedCalls} does not equal provider wire-call count ${artifact.providerCalls ?? 0}; row is invalid`);
          finalBinding = finalizeMeasurementBinding(identity, acceptedCalls);
          appendRowJournal(args.journal, { kind: "exp5-confirmatory-journal-v1", rowId, arm: armName, scene: scenario.id, rep, model: args.model, state: "scenario-complete", acceptedProviderCallCount: acceptedCalls, providerWireCallCount: artifact.providerCalls });
          await closeMeasurementRow(args.closeRowUrl, finalBinding, acceptedCalls);
          appendRowJournal(args.journal, { kind: "exp5-confirmatory-journal-v1", rowId, arm: armName, scene: scenario.id, rep, model: args.model, state: "close-accepted", acceptedProviderCallCount: acceptedCalls });
        }
        const row = {
          arm: armName,
          id: scenario.id,
          scene: scenario.id,
          rep,
          seed,
          mode: args.mode,
          ...(args.mode === "live" ? { experimentId, model: args.model, rowId, measurement: finalBinding } : {}),
          pulses,
          armPosition: position,
          armOrder: order,
          startedAt,
          finishedAt,
          ...holdRow(sc, roles, artifact, pulses),
          harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
        };
        appendFileSync(args.out, JSON.stringify(row) + "\n");
        if (args.mode === "live") appendRowJournal(args.journal, { kind: "exp5-confirmatory-journal-v1", rowId, arm: armName, scene: scenario.id, rep, model: args.model, state: "row-committed", acceptedProviderCallCount: finalBinding.expectedCallCount });
        rowsSoFar.push(row);
        done.add(key);
        console.error(`${done.size}/${planned} rows written`);
      }
    }
  }
  console.error(`${done.size}/${planned} rows written`);
}

if (isDirectExecution(import.meta.url)) {
  main().catch((err) => {
    // Output blindness applies to failures too: transport/provider error text can
    // contain request or completion material. The class is sufficient to stop.
    console.error(`confirmatory runner error class: ${err instanceof Error ? err.constructor.name : "UnknownError"}`);
    process.exit(1);
  });
}
