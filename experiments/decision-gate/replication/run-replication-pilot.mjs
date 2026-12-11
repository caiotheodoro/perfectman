#!/usr/bin/env node
/**
 * Prefreeze operational pilot runner for experiment 5.
 *
 * This runner is measurement machinery only. It runs exactly the excluded
 * pilot cell, all seven registered arms, replicate 0, for one model invocation.
 * It writes outcome-minimized rows and a state journal; it never imports or
 * invokes an analyzer and prints only counts plus setup error classes.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDirectExecution } from "./direct-entry.mjs";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { REPLICATION_ARMS, replicationOrder, yokedRandom } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import {
  closeMeasurementRow,
  finalizeMeasurementBinding,
  measurementRequestFields,
  measurementRowId,
  measurementRowIdentity,
  openMeasurementRow,
} from "../../measurement-runtime/envelope.mjs";
import { withServers } from "../../../scripts/repro/live.mjs";
import { preflightSharedHost } from "../../../scripts/repro/preflight-shared-host.mjs";
import {
  PILOT_ARTIFACT_CLASS,
  PILOT_EXPERIMENT_ID,
  PILOT_HARD_HOST_CPU_CAP_SECONDS,
  PILOT_MODEL_ORDER,
  PILOT_REPLICATE,
  PILOT_ROWS_PER_MODEL,
  PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS,
  PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
  PILOT_PER_CALL_TIMEOUT_MS,
  MEASUREMENT_HOST_SHAPE,
  PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
  PILOT_STRUCTURAL_ROW_CAP_PER_MODEL,
  appendPilotJournal,
  assertNoPilotOutcomeFields,
  assertPilotDesign,
  countAcceptedCalls,
  contentlessSpeechCountsFromCommittedEvents,
  pilotCellFromFrame,
  provenanceBlockedHits,
  reconcilePilotExecution,
  serverCpuSecondsSoFar,
} from "./pilot-operational.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) throw new Error(`unexpected positional argument ${argv[i]}`);
    o[argv[i]] = argv[++i];
  }
  const need = (key) => {
    if (!o[key]) throw new Error(`missing ${key}`);
    return o[key];
  };
  const modelKey = need("--model-key");
  if (!PILOT_MODEL_ORDER.includes(modelKey)) throw new Error(`--model-key must be one of ${PILOT_MODEL_ORDER.join(", ")}; run one model per invocation in that order`);
  return {
    python: need("--python"),
    scratch: resolve(need("--scratch")),
    modelKey,
    scientificCpuBudget: Number(o["--scientific-cpu-budget"] ?? PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS),
    hardHostCpuCap: Number(o["--hard-host-cpu-cap"] ?? PILOT_HARD_HOST_CPU_CAP_SECONDS),
    basePort: Number(o["--port"] ?? 18821),
  };
}

function printUsage(message) {
  console.error(message);
  console.error("usage: run-replication-pilot.mjs --python <python> --scratch <out-dir> --model-key <qwen15|llama1b> [--scientific-cpu-budget 3600] [--hard-host-cpu-cap 7200] [--port 18821]");
}

function pilotPaths(scratch, modelKey) {
  const out = join(scratch, `pilot-live-${modelKey}`);
  return {
    out,
    rows: join(out, "rows.jsonl"),
    journal: join(out, "row-journal.jsonl"),
    calls: join(out, `calls-${modelKey}.jsonl`),
    sessions: join(out, `sessions-${modelKey}.jsonl`),
    serverLog: join(out, `server-${modelKey}.log`),
    preflight: join(out, "shared-host-preflight.json"),
    runtime: join(out, "runtime.txt"),
    envelope: join(out, "live-envelope.json"),
  };
}

function measurementConfig(modelKey, scientificCpuBudget = PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS, hardHostCpuCap = PILOT_HARD_HOST_CPU_CAP_SECONDS) {
  return {
    artifactClass: PILOT_ARTIFACT_CLASS,
    design: {
      experimentId: PILOT_EXPERIMENT_ID,
      pilotCell: REGISTERED_FRAME.pilotCellExcluded,
      arms: REGISTERED_PLAN.arms,
      replicate: PILOT_REPLICATE,
      rowsPerModel: PILOT_ROWS_PER_MODEL,
      models: PILOT_MODEL_ORDER,
      oneModelAtATime: true,
      confirmatoryFrameExcluded: true,
    },
    caps: {
      structuralRowsPerModel: PILOT_STRUCTURAL_ROW_CAP_PER_MODEL,
      structuralAcceptedProviderCallsPerModel: PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
      scientificCpuBudgetSecondsPerModel: scientificCpuBudget,
      hardHostCpuCapSecondsPerModel: hardHostCpuCap,
      perCallTimeoutMs: PILOT_PER_CALL_TIMEOUT_MS,
      maxInRowOverrunSecondsAtOneThread: PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
    },
    host: { ...MEASUREMENT_HOST_SHAPE },
    modelKey,
    outcomeDataRead: false,
    analysis: "prohibited",
  };
}

function minimizedPilotRow({
  armName,
  scenario,
  rep,
  seed,
  modelId,
  pulses,
  position,
  order,
  startedAt,
  finishedAt,
  roles,
  consultCounts,
  providerWireCallCount,
  acceptedProviderCallCount,
  harnessCpuSeconds,
  committedSpeechOperational,
  binding,
}) {
  const row = {
    schemaVersion: 1,
    artifactClass: PILOT_ARTIFACT_CLASS,
    experimentId: PILOT_EXPERIMENT_ID,
    arm: armName,
    id: scenario.id,
    scene: scenario.id,
    rep,
    seed,
    mode: "live",
    model: modelId,
    pulses,
    armPosition: position,
    armOrder: order,
    startedAt,
    finishedAt,
    holder: roles.holder,
    speaker: roles.speaker,
    holderCalls: consultCounts.holder,
    speakerCalls: consultCounts.speaker,
    providerWireCallCount,
    acceptedProviderCallCount,
    harnessCpuSeconds,
    operational: {
      committedSpeechEvents: committedSpeechOperational.committedSpeechEvents,
      contentlessCommittedSpeechEvents: committedSpeechOperational.contentlessSpeech,
    },
    provenanceBlockedCount: 0,
    measurement: binding,
    outcomeFieldsPersisted: false,
    analysisPermitted: false,
  };
  assertNoPilotOutcomeFields(row);
  return row;
}

async function invalidateOpenRow({ paths, journalBase, closeRowUrl, binding, acceptedCalls, reason }) {
  appendPilotJournal(paths.journal, { ...journalBase, state: "invalidated", reason });
  try {
    if (binding) await closeMeasurementRow(closeRowUrl, binding, acceptedCalls);
  } catch {
    // The invalidation is already terminal. No outcome or server detail is printed.
  }
  throw new Error(`pilot setup invalid: ${reason}`);
}

async function runPilotBody(urls, context, args, paths) {
  const url = urls[args.modelKey];
  if (!url) throw new Error(`measurement server for ${args.modelKey} was not started`);
  const shared = await load("packages/shared/dist/index.js");
  const { ScenarioRunner } = await load("packages/eval/dist/run/scenario-runner.js");
  const { OpenAiCompatibleProvider } = await load("packages/server/dist/index.js");
  const personaRegistry = { configs: shared.REPLICATION_PERSONAS, packs: shared.REPLICATION_PERSONA_PACKS };
  const pilot = pilotCellFromFrame(REGISTERED_FRAME, shared.buildHoldScene);
  const arms = [...REGISTERED_PLAN.arms];
  assertPilotDesign({ arms, replicate: PILOT_REPLICATE, rowsPlanned: PILOT_ROWS_PER_MODEL });

  const reconciliation = reconcilePilotExecution({ journalPath: paths.journal, rowsPath: paths.rows, sessionsPath: paths.sessions, callsPath: paths.calls });
  if (!reconciliation.ok) throw new Error(`pilot resume reconciliation failed closed with ${reconciliation.problems.length} structural problem(s)`);
  const committed = new Set(reconciliation.committedRowIds);
  const rowsSoFar = reconciliation.rows;
  const order = replicationOrder(arms, pilot.id, PILOT_REPLICATE);
  if (order.length !== PILOT_ROWS_PER_MODEL) throw new Error("pilot deterministic arm order does not contain exactly seven rows");

  let completed = rowsSoFar.length;
  for (const [position, armName] of order.entries()) {
    const seed = hashedSeed(pilot.id, PILOT_REPLICATE);
    const rowKey = { experimentId: PILOT_EXPERIMENT_ID, arm: armName, sceneId: pilot.id, replicate: PILOT_REPLICATE, modelId: url.modelId, seed };
    const rowId = measurementRowId(rowKey);
    if (committed.has(rowId)) continue;
    if (rowsSoFar.length >= PILOT_STRUCTURAL_ROW_CAP_PER_MODEL) throw new Error("pilot structural row cap would be exceeded");
    const cpuSoFar = serverCpuSecondsSoFar(paths.calls);
    if (cpuSoFar >= args.scientificCpuBudget) {
      console.error(`pilot incomplete: scientific CPU budget reached before a new row; ${completed}/${PILOT_ROWS_PER_MODEL} rows committed`);
      return { complete: false, rowsCommitted: completed };
    }

    const identity = measurementRowIdentity({ envelope: context.envelope, serverInstanceId: url.serverInstanceId, rowId });
    const journalBase = { rowId, arm: armName, scene: pilot.id, rep: PILOT_REPLICATE, model: url.modelId };
    await openMeasurementRow(url.openRowUrl, identity);
    appendPilotJournal(paths.journal, { ...journalBase, state: "opened" });

    let artifact = null;
    let scenarioError = null;
    const cpu0 = process.cpuUsage();
    const startedAt = new Date().toISOString();
    try {
      let armFn = REPLICATION_ARMS[armName];
      const seeded = { ...pilot.scenario, seed };
      const roles = shared.holdRoles(seeded);
      if (armName === "yoked-random") {
        const engineRow = rowsSoFar.find((row) => row.arm === "engine" && row.scene === pilot.id && row.rep === PILOT_REPLICATE && row.model === url.modelId);
        if (!engineRow) throw new Error("paired pilot engine row is not committed");
        armFn = yokedRandom(
          { [roles.holder]: engineRow.holderCalls, [roles.speaker]: engineRow.speakerCalls },
          { sceneId: pilot.id, rep: PILOT_REPLICATE, model: url.modelId, pulses: shared.HOLD_PULSES },
        );
      }
      if (!armFn) throw new Error(`unknown replication arm ${armName}`);
      const [sc, opts] = armFn(seeded);
      const pulses = Math.min(opts.pulseLimit ?? sc.pulseCount, sc.pulseCount);
      const providerFactory = () => new OpenAiCompatibleProvider({
        providerType: "openai-compatible",
        modelName: url.modelId,
        baseUrl: url.baseUrl,
        maxInputTokens: 4096,
        maxOutputTokens: 400,
        temperature: 0.7,
        timeoutMs: PILOT_PER_CALL_TIMEOUT_MS,
        retryCount: 0,
        responseFormatJson: true,
        extraBody: { seed, top_p: 0.95, measurement: measurementRequestFields(identity) },
      });
      artifact = await ScenarioRunner.run(sc, {
        llmMode: "local",
        ...opts,
        pulseLimit: pulses,
        personas: personaRegistry,
        providerFactory,
        seed,
      });
      artifact.__pilotPulses = pulses;
      artifact.__pilotRoles = roles;
    } catch (caught) {
      scenarioError = caught;
    }
    const cpu = process.cpuUsage(cpu0);
    const finishedAt = new Date().toISOString();

    let acceptedCalls = 0;
    try {
      acceptedCalls = countAcceptedCalls(paths.calls, rowId);
    } catch (caught) {
      scenarioError ??= caught;
    }
    const providerWireCallCount = artifact?.providerCalls ?? 0;
    const finalBinding = finalizeMeasurementBinding(identity, acceptedCalls);

    if (scenarioError) {
      await invalidateOpenRow({ paths, journalBase, closeRowUrl: url.closeRowUrl, binding: finalBinding, acceptedCalls, reason: "scenario-or-transport-error" });
    }
    if (providerWireCallCount !== acceptedCalls) {
      await invalidateOpenRow({ paths, journalBase, closeRowUrl: url.closeRowUrl, binding: finalBinding, acceptedCalls, reason: "harness-wire-count-differs-from-server-accepted-count" });
    }
    const acceptedBeforeThisRow = rowsSoFar.reduce((sum, candidate) => sum + (candidate.acceptedProviderCallCount ?? 0), 0);
    if (acceptedBeforeThisRow + acceptedCalls > PILOT_STRUCTURAL_CALL_CAP_PER_MODEL) {
      await invalidateOpenRow({ paths, journalBase, closeRowUrl: url.closeRowUrl, binding: finalBinding, acceptedCalls, reason: "structural-call-cap-exceeded" });
    }

    const blocked = provenanceBlockedHits(artifact);
    appendPilotJournal(paths.journal, { ...journalBase, state: "scenario-complete", acceptedProviderCallCount: acceptedCalls, providerWireCallCount });
    if (blocked.length > 0) {
      await invalidateOpenRow({ paths, journalBase, closeRowUrl: url.closeRowUrl, binding: finalBinding, acceptedCalls, reason: "persona-provenance-blocked" });
    }

    await closeMeasurementRow(url.closeRowUrl, finalBinding, acceptedCalls);
    appendPilotJournal(paths.journal, { ...journalBase, state: "close-accepted", acceptedProviderCallCount: acceptedCalls });

    const roles = artifact.__pilotRoles;
    const llmCalls = Object.fromEntries(artifact.llmCalls);
    const committedSpeechOperational = contentlessSpeechCountsFromCommittedEvents(artifact.events);
    const row = minimizedPilotRow({
      armName,
      scenario: pilot.scenario,
      rep: PILOT_REPLICATE,
      seed,
      modelId: url.modelId,
      pulses: artifact.__pilotPulses,
      position,
      order,
      startedAt,
      finishedAt,
      roles,
      consultCounts: { holder: llmCalls[roles.holder] ?? 0, speaker: llmCalls[roles.speaker] ?? 0 },
      providerWireCallCount,
      acceptedProviderCallCount: acceptedCalls,
      harnessCpuSeconds: (cpu.user + cpu.system) / 1e6,
      committedSpeechOperational,
      binding: finalBinding,
    });
    appendFileSync(paths.rows, JSON.stringify(row) + "\n");
    rowsSoFar.push(row);
    appendPilotJournal(paths.journal, { ...journalBase, state: "row-committed", acceptedProviderCallCount: acceptedCalls });
    completed++;
    console.error(`${completed}/${PILOT_ROWS_PER_MODEL} pilot rows committed`);
  }
  return { complete: completed === PILOT_ROWS_PER_MODEL, rowsCommitted: completed };
}

/** Fixed model order is construction, not documentation: a later model cannot start until every earlier model has exactly committed its pilot rows. */
function enforcePilotModelOrder(args) {
  const index = PILOT_MODEL_ORDER.indexOf(args.modelKey);
  for (const prior of PILOT_MODEL_ORDER.slice(0, index)) {
    const priorPaths = pilotPaths(args.scratch, prior);
    const reconciliation = reconcilePilotExecution({ journalPath: priorPaths.journal, rowsPath: priorPaths.rows, sessionsPath: priorPaths.sessions, callsPath: priorPaths.calls });
    if (!reconciliation.ok || reconciliation.rows.length !== PILOT_ROWS_PER_MODEL) {
      throw new Error(`fixed pilot model order violation: ${prior} does not have exactly ${PILOT_ROWS_PER_MODEL} reconciled committed rows`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!Number.isFinite(args.scientificCpuBudget) || args.scientificCpuBudget < 0) throw new Error("--scientific-cpu-budget must be a non-negative finite number");
  if (!Number.isFinite(args.hardHostCpuCap) || args.hardHostCpuCap < 1) throw new Error("--hard-host-cpu-cap must be a positive finite number");
  enforcePilotModelOrder(args);
  const paths = pilotPaths(args.scratch, args.modelKey);
  mkdirSync(paths.out, { recursive: true });
  const preflight = await preflightSharedHost({ python: args.python, ports: [args.basePort, 18881], scratch: paths.out });
  writeFileSync(paths.preflight, JSON.stringify(preflight, null, 1) + "\n");
  if (!preflight.ok) throw new Error("shared-host preflight failed");
  const result = await withServers({
    python: args.python,
    out: paths.out,
    models: [args.modelKey],
    basePort: args.basePort,
    hardCpuSeconds: args.hardHostCpuCap,
    measurement: {
      experimentId: PILOT_EXPERIMENT_ID,
      config: measurementConfig(args.modelKey, args.scientificCpuBudget, args.hardHostCpuCap),
      inputs: [
        { path: "experiments/decision-gate/replication/plan-replication.json", role: "pilot-design" },
        { path: "experiments/decision-gate/replication/results/frame.json", role: "pilot-frame-exclusion" },
        { path: "provenance/persona-scenario-manifest.json", role: "persona-provenance-registration" },
      ],
    },
  }, (urls, context) => runPilotBody(urls, context, args, paths));
  console.error(`pilot ${result.complete ? "complete" : "incomplete"}: ${result.rowsCommitted}/${PILOT_ROWS_PER_MODEL} rows committed`);
}

if (isDirectExecution(import.meta.url)) {
  let args;
  try {
    args = process.argv.slice(2);
    if (args.includes("--help")) {
      printUsage("prefreeze operational pilot runner");
      process.exit(0);
    }
    await main();
  } catch (error) {
    // Deliberate output blindness: no provider payload, completion, motive, or
    // server error detail is printed. The class is enough to stop the lane.
    console.error(`pilot setup error class: ${error instanceof Error ? error.constructor.name : "UnknownError"}`);
    process.exit(1);
  }
}
