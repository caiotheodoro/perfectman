#!/usr/bin/env node
/**
 * The only sanctioned programmatic reader of experiment-5 pilot rows/calls.
 * It emits operational metadata only and never emits prompts, completions,
 * speech text, motives, event-type distributions, outcomes, or contrasts.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateLiveEvidence } from "../../measurement-runtime/envelope.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import {
  PILOT_ARTIFACT_CLASS,
  PILOT_HARD_HOST_CPU_CAP_SECONDS,
  PILOT_OUTCOME_FIELDS,
  PILOT_ROWS_PER_MODEL,
  PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS,
  PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
  PILOT_PROHIBITED_OUTPUT_NAMES,
  parseJsonlOperational,
  providerCompletionParseFailures,
} from "./pilot-operational.mjs";

function readJson(path, problems, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    problems.push(`${label}: unreadable JSON artifact`);
    return null;
  }
}

const emptyArm = () => ({
  rows: 0,
  acceptedProviderCalls: 0,
  serverCpuSeconds: 0,
  harnessCpuSeconds: 0,
  wallSeconds: 0,
  promptTokens: 0,
  completionTokens: 0,
  committedSpeechEvents: 0,
  contentlessCommittedSpeechEvents: 0,
});

export function summarizePilotOperational({ modelKey, envelope, rows, calls, sessions, parseProblems = [] }) {
  const problems = [...parseProblems];
  for (const [index, row] of rows.entries()) {
    for (const field of PILOT_OUTCOME_FIELDS) {
      if (Object.hasOwn(row, field)) problems.push(`rows[${index}] carries prohibited outcome field ${field}`);
    }
    if (row?.artifactClass !== PILOT_ARTIFACT_CLASS) problems.push(`rows[${index}] is not marked as operational pilot setup evidence`);
    if (row?.analysisPermitted !== false || row?.outcomeFieldsPersisted !== false) problems.push(`rows[${index}] lacks explicit no-analysis/outcome-minimization markers`);
    const committedSpeechEvents = row?.operational?.committedSpeechEvents;
    const contentlessCommittedSpeechEvents = row?.operational?.contentlessCommittedSpeechEvents;
    if (!Number.isInteger(committedSpeechEvents) || committedSpeechEvents < 0 || !Number.isInteger(contentlessCommittedSpeechEvents) || contentlessCommittedSpeechEvents < 0 || contentlessCommittedSpeechEvents > committedSpeechEvents) {
      problems.push(`rows[${index}] lacks exact nonnegative committed-speech operational counts`);
    }
  }
  const bindingProblems = rows.length > 0 ? validateLiveEvidence({ envelope, rows, calls, sessions }) : ["pilot rows are empty"];
  problems.push(...bindingProblems.map((problem) => `binding: ${problem}`));

  const rowById = new Map(rows.map((row) => [row?.measurement?.rowId, row]));
  const byArm = {};
  for (const arm of REGISTERED_PLAN.arms) byArm[arm] = emptyArm();
  let malformedRows = 0;
  for (const row of rows) {
    const arm = byArm[row?.arm];
    if (!arm) {
      malformedRows++;
      continue;
    }
    arm.rows++;
    arm.acceptedProviderCalls += Number.isInteger(row.acceptedProviderCallCount) ? row.acceptedProviderCallCount : 0;
    arm.harnessCpuSeconds += Number.isFinite(row.harnessCpuSeconds) ? row.harnessCpuSeconds : 0;
    arm.committedSpeechEvents += Number.isInteger(row?.operational?.committedSpeechEvents) ? row.operational.committedSpeechEvents : 0;
    arm.contentlessCommittedSpeechEvents += Number.isInteger(row?.operational?.contentlessCommittedSpeechEvents) ? row.operational.contentlessCommittedSpeechEvents : 0;
    const start = Date.parse(row.startedAt ?? "");
    const end = Date.parse(row.finishedAt ?? "");
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) arm.wallSeconds += (end - start) / 1000;
  }
  if (malformedRows > 0) problems.push(`${malformedRows} row(s) have an unknown arm`);

  let transportOrModelCallFailures = 0;
  let timeoutCount = 0;
  let completionParseFailures = 0;
  for (const call of calls) {
    const row = rowById.get(call?.rowId);
    const arm = row && byArm[row.arm] ? byArm[row.arm] : null;
    if (arm) {
      arm.serverCpuSeconds += Number.isFinite(call?.cpu_s) ? call.cpu_s : 0;
      arm.promptTokens += Number.isInteger(call?.usage?.prompt_tokens) ? call.usage.prompt_tokens : 0;
      arm.completionTokens += Number.isInteger(call?.usage?.completion_tokens) ? call.usage.completion_tokens : 0;
    }
    if (typeof call?.error === "string") {
      transportOrModelCallFailures++;
      if (/timed? ?out|timeout/i.test(call.error)) timeoutCount++;
    } else if (arm && typeof call?.completion === "string") {
      completionParseFailures += providerCompletionParseFailures([call.completion]);
    }
  }

  const acceptedProviderCalls = Object.values(byArm).reduce((sum, arm) => sum + arm.acceptedProviderCalls, 0);
  const serverCpuSeconds = Object.values(byArm).reduce((sum, arm) => sum + arm.serverCpuSeconds, 0);
  const harnessCpuSeconds = Object.values(byArm).reduce((sum, arm) => sum + arm.harnessCpuSeconds, 0);
  const wallSeconds = Object.values(byArm).reduce((sum, arm) => sum + arm.wallSeconds, 0);
  const committedSpeechEvents = Object.values(byArm).reduce((sum, arm) => sum + arm.committedSpeechEvents, 0);
  const contentlessCommittedSpeechEvents = Object.values(byArm).reduce((sum, arm) => sum + arm.contentlessCommittedSpeechEvents, 0);
  const completedRows = rows.length;
  const valid = problems.length === 0 && completedRows === PILOT_ROWS_PER_MODEL;

  const perArmCostInputs = Object.fromEntries(Object.entries(byArm).map(([arm, value]) => [arm, {
    rows: value.rows,
    acceptedProviderCalls: value.acceptedProviderCalls,
    serverCpuSeconds: value.serverCpuSeconds,
    harnessCpuSeconds: value.harnessCpuSeconds,
    promptTokens: value.promptTokens,
    completionTokens: value.completionTokens,
  }]));

  return {
    schemaVersion: 1,
    artifactClass: PILOT_ARTIFACT_CLASS,
    generatedBy: "summarize-pilot-operational.mjs",
    outcomeDataRead: false,
    analysisPermitted: false,
    model: { key: modelKey, rowsPlanned: PILOT_ROWS_PER_MODEL, rowsCompleted: completedRows },
    valid,
    bindingValidation: { status: bindingProblems.length === 0 ? "pass" : "fail", problemCount: bindingProblems.length, problems: bindingProblems.slice(0, 30) },
    operationalValidation: { status: problems.length === 0 ? "pass" : "fail", problemCount: problems.length, problems: problems.slice(0, 30) },
    rows: { planned: PILOT_ROWS_PER_MODEL, completed: completedRows, incomplete: completedRows !== PILOT_ROWS_PER_MODEL },
    acceptedProviderCalls: {
      total: acceptedProviderCalls,
      structuralCapPerModel: PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
      byArm: Object.fromEntries(Object.entries(byArm).map(([arm, value]) => [arm, value.acceptedProviderCalls])),
    },
    cost: {
      serverCpuSeconds,
      harnessCpuSeconds,
      wallSeconds,
      promptTokens: Object.values(byArm).reduce((sum, arm) => sum + arm.promptTokens, 0),
      completionTokens: Object.values(byArm).reduce((sum, arm) => sum + arm.completionTokens, 0),
      byArm: Object.fromEntries(Object.entries(byArm).map(([arm, value]) => [arm, {
        serverCpuSeconds: value.serverCpuSeconds,
        harnessCpuSeconds: value.harnessCpuSeconds,
        wallSeconds: value.wallSeconds,
        promptTokens: value.promptTokens,
        completionTokens: value.completionTokens,
      }])),
    },
    contentlessSpeechOperational: {
      committedSpeechEvents,
      contentlessCommittedSpeechEvents,
      rate: committedSpeechEvents === 0 ? null : contentlessCommittedSpeechEvents / committedSpeechEvents,
      byArm: Object.fromEntries(Object.entries(byArm).map(([arm, value]) => [arm, {
        committedSpeechEvents: value.committedSpeechEvents,
        contentlessCommittedSpeechEvents: value.contentlessCommittedSpeechEvents,
        rate: value.committedSpeechEvents === 0 ? null : value.contentlessCommittedSpeechEvents / value.committedSpeechEvents,
      }])),
      definition: "engine-committed message_sent or reply_sent events created during measured pulses, excluding scenario-seed prior events, whose committed event payload has an absent or zero-length content member divided by all such measured-pulse events of those two types; raw provider completions and uncommitted parse attempts are outside this measurement; no text is retained or emitted",
    },
    setupFailures: {
      provenanceBlockedCount: rows.reduce((sum, row) => sum + (Number.isInteger(row?.provenanceBlockedCount) ? row.provenanceBlockedCount : 0), 0),
      malformedRowCount: malformedRows,
      transportOrModelCallFailureCount: transportOrModelCallFailures,
      timeoutCount,
      completionParseFailureCount: completionParseFailures,
      parseProblemCount: parseProblems.length,
    },
    costExtrapolationInputs: {
      confirmatoryFrameCells: REGISTERED_FRAME.frameCells,
      registeredReplicates: REGISTERED_PLAN.replicates,
      pilotReplicate: 0,
      perArmCostInputs,
      scientificPilotCpuBudgetSecondsPerModel: PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS,
      hardPilotHostCpuCapSecondsPerModel: PILOT_HARD_HOST_CPU_CAP_SECONDS,
      confirmatoryFormula: "for each model, scale each valid pilot per-arm CPU cost by 59 cells and the registered replicate-count ratio, sum across arms, and set the scientific budget to exactly twice that estimate; row-start threshold is max(0, budget - 5400) unless stronger enforcement is registered",
    },
    prohibitedOutputsAbsent: [...PILOT_PROHIBITED_OUTPUT_NAMES],
  };
}

function parseCli(argv) {
  const models = [];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") {
      const [key, dir] = String(argv[++i] ?? "").split("=");
      if (!key || !dir) throw new Error("--model must be key=directory");
      models.push({ key, dir: resolve(dir) });
    } else if (argv[i] === "--out") out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (models.length === 0 || !out) throw new Error("usage: summarize-pilot-operational.mjs --model qwen15=<pilot-live-qwen15-dir> [--model llama1b=<dir>] --out operational-summary.json");
  return { models, out };
}

async function main(argv) {
  const { models, out } = parseCli(argv);
  const summaries = {};
  for (const { key, dir } of models) {
    const parseProblems = [];
    const rows = parseJsonlOperational(join(dir, "rows.jsonl"), `${key}/rows`, parseProblems);
    const calls = parseJsonlOperational(join(dir, `calls-${key}.jsonl`), `${key}/calls`, parseProblems);
    const sessions = parseJsonlOperational(join(dir, `sessions-${key}.jsonl`), `${key}/sessions`, parseProblems);
    const envelope = existsSync(join(dir, "live-envelope.json")) ? readJson(join(dir, "live-envelope.json"), parseProblems, `${key}/envelope`) : null;
    summaries[key] = summarizePilotOperational({ modelKey: key, envelope, rows, calls, sessions, parseProblems });
  }
  const document = {
    schemaVersion: 1,
    artifactClass: PILOT_ARTIFACT_CLASS,
    outcomeDataRead: false,
    analysisPermitted: false,
    models: summaries,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(document, null, 1) + "\n");
  const invalid = Object.values(summaries).filter((summary) => !summary.valid).length;
  console.error(`operational pilot summary written: ${models.length - invalid}/${models.length} model artifact sets structurally valid`);
  if (invalid > 0) process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`operational summary error class: ${error instanceof Error ? error.constructor.name : "UnknownError"}`);
    process.exit(2);
  });
}
