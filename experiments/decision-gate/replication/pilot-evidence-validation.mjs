/**
 * Exact closed-schema experiment-5 pilot evidence validation.
 *
 * Machinery only. Passing validation means internal typed consistency of local
 * bytes; it does not prove a sanctioned pilot ran, does not prove provenance,
 * and is not an external freeze boundary. Errors are structural only and never
 * echo raw payloads, completions, speech, motives, or outcome values.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { replicationOrder } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { PILOT_ARTIFACT_CLASS, PILOT_EXPERIMENT_ID, PILOT_JOURNAL_KIND, PILOT_MODEL_ORDER, PILOT_OUTCOME_FIELDS, PILOT_ROWS_PER_MODEL } from "./pilot-operational.mjs";
import { registeredPilotMeasurementConfig } from "./pilot-config.mjs";
import { summarizePilotOperational } from "./pilot-operational-summary-core.mjs";
import { sha256Canonical, validateLiveEvidence } from "../../measurement-runtime/envelope.mjs";
import {
  readControlledUtf8,
  sha256ControlledRegularFile,
  sortUtf8,
  validateExactNamespace,
} from "./evidence-kernel.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(join(HERE, "../../.."));

export const PILOT_MODEL_KEYS = Object.freeze(["qwen15", "llama1b"]);
export const PILOT_MODEL_CHILD_FILES = (model) => Object.freeze([
  "rows.jsonl",
  "row-journal.jsonl",
  `calls-${model}.jsonl`,
  `sessions-${model}.jsonl`,
  `server-${model}.log`,
  "runtime.txt",
  "live-envelope.json",
  "shared-host-preflight.json",
]);
export const PILOT_MODEL_DIRS = Object.freeze(PILOT_MODEL_KEYS.map((model) => `pilot-live-${model}`));
export const PILOT_SEALED_FILES = Object.freeze([
  "mock-consults.json",
  "operational-summary.json",
  "SHA256SUMS",
  ...PILOT_MODEL_KEYS.flatMap((model) => PILOT_MODEL_CHILD_FILES(model).map((name) => `pilot-live-${model}/${name}`)),
]);
export const PILOT_PINNED_FILES = Object.freeze(PILOT_SEALED_FILES.filter((rel) => rel !== "mock-consults.json" && rel !== "SHA256SUMS"));
export const PILOT_SCRATCH_FILES = Object.freeze(PILOT_MODEL_KEYS.flatMap((model) => PILOT_MODEL_CHILD_FILES(model).map((name) => `pilot-live-${model}/${name}`)));

export const PILOT_ROW_KEYS = Object.freeze([
  "schemaVersion",
  "artifactClass",
  "experimentId",
  "arm",
  "id",
  "scene",
  "rep",
  "seed",
  "mode",
  "model",
  "pulses",
  "armPosition",
  "armOrder",
  "startedAt",
  "finishedAt",
  "holder",
  "speaker",
  "holderCalls",
  "speakerCalls",
  "providerWireCallCount",
  "acceptedProviderCallCount",
  "harnessCpuSeconds",
  "operational",
  "provenanceBlockedCount",
  "measurement",
  "outcomeFieldsPersisted",
  "analysisPermitted",
]);
export const PILOT_OPERATIONAL_KEYS = Object.freeze(["committedSpeechEvents", "contentlessCommittedSpeechEvents"]);
export const PILOT_MEASUREMENT_KEYS = Object.freeze([
  "schemaVersion",
  "kind",
  "envelopeId",
  "rowId",
  "serverInstanceId",
  "sourceCommit",
  "worktreeClean",
  "configSha256",
  "modelSha256",
  "servedModelId",
  "expectedCallCount",
  "callIdFormat",
  "timestampLinkageUsed",
]);
export const PILOT_REGISTERED_PULSES = 3;
export const PILOT_REGISTERD_PULSES = PILOT_REGISTERED_PULSES;

function sameKeys(object, keys) {
  return object && typeof object === "object" && !Array.isArray(object)
    && JSON.stringify(Object.keys(object).sort()) === JSON.stringify([...keys].sort());
}

function fail(problems, message) {
  problems.push(message);
}

export function parseStrictJsonlText(text, label, problems) {
  const records = [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    if (line.length === 0 || !line.trim()) {
      fail(problems, `${label}:${index + 1}: blank JSONL record`);
      continue;
    }
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail(problems, `${label}:${index + 1}: record is not a JSON object`);
      else records.push(parsed);
    } catch {
      fail(problems, `${label}:${index + 1}: malformed JSON record`);
    }
  }
  return records;
}

function readJsonArtifact(root, rel, label, problems) {
  try {
    const parsed = JSON.parse(readControlledUtf8(root, rel, { rejectHardLinks: true }));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      fail(problems, `${label}: artifact is not a JSON object`);
      return null;
    }
    return parsed;
  } catch (error) {
    fail(problems, `${label}: unreadable or malformed JSON (${error?.code ?? "parse-or-boundary-error"})`);
    return null;
  }
}

function readJsonlArtifact(root, rel, label, problems) {
  try {
    return parseStrictJsonlText(readControlledUtf8(root, rel, { rejectHardLinks: true }), label, problems);
  } catch (error) {
    fail(problems, `${label}: unreadable artifact (${error?.code ?? "boundary-error"})`);
    return [];
  }
}

function scanProhibited(value, keyPath, label, problems) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (PILOT_OUTCOME_FIELDS.includes(key)) fail(problems, `${label}:${keyPath}.${key}: prohibited outcome/content key`);
    scanProhibited(child, `${keyPath}.${key}`, label, problems);
  }
}

function pilotRoles() {
  const match = /^hold_([^_]+)_([^_]+)_([^_]+)$/.exec(REGISTERED_FRAME.pilotCellExcluded);
  return match ? { recipe: match[1], holder: match[2], speaker: match[3] } : { recipe: null, holder: null, speaker: null };
}

function expectedModelId(modelKey, repoRoot, problems) {
  try {
    const models = JSON.parse(readControlledUtf8(repoRoot, "scripts/repro/models.json"));
    return models?.[modelKey]?.modelId ?? null;
  } catch {
    fail(problems, "models registry: unreadable model-id input");
    return null;
  }
}

export function validateClosedPilotRows(rows, modelKey, repoRoot = DEFAULT_REPO_ROOT) {
  const problems = [];
  if (!Array.isArray(rows)) return [`${modelKey}/rows.jsonl: row collection is not an array`];
  if (rows.length !== PILOT_ROWS_PER_MODEL) fail(problems, `${modelKey}/rows.jsonl: row count is ${rows.length}, not exactly ${PILOT_ROWS_PER_MODEL}`);
  const scene = REGISTERED_FRAME.pilotCellExcluded;
  const roles = pilotRoles();
  const expectedOrder = replicationOrder(REGISTERED_PLAN.arms, scene, 0);
  const expectedSeed = hashedSeed(scene, 0);
  const expectedServedModel = expectedModelId(modelKey, repoRoot, problems);
  const rowIds = new Set();
  const arms = new Map();

  for (const [index, row] of rows.entries()) {
    const label = `${modelKey}/rows.jsonl:${index + 1}`;
    if (!sameKeys(row, PILOT_ROW_KEYS)) fail(problems, `${label}: top-level keys are not the exact closed pilot-row schema`);
    scanProhibited(row, "row", label, problems);
    if (row.schemaVersion !== 1) fail(problems, `${label}: schemaVersion is not exactly 1`);
    if (row.artifactClass !== PILOT_ARTIFACT_CLASS) fail(problems, `${label}: artifactClass mismatch`);
    if (row.experimentId !== PILOT_EXPERIMENT_ID) fail(problems, `${label}: experimentId mismatch`);
    if (!REGISTERED_PLAN.arms.includes(row.arm)) fail(problems, `${label}: arm is unregistered`);
    if (row.id !== scene || row.scene !== scene) fail(problems, `${label}: id/scene is not exactly the excluded pilot cell`);
    if (row.rep !== 0) fail(problems, `${label}: replicate is not exactly 0`);
    if (row.seed !== expectedSeed) fail(problems, `${label}: deterministic seed mismatch`);
    if (row.mode !== "live") fail(problems, `${label}: mode mismatch`);
    if (expectedServedModel && row.model !== expectedServedModel) fail(problems, `${label}: served model id mismatch`);
    if (row.pulses !== PILOT_REGISTERED_PULSES) fail(problems, `${label}: registered pulse count mismatch`);
    if (!Number.isInteger(row.armPosition) || row.armPosition < 0 || row.armPosition > 6) fail(problems, `${label}: armPosition outside [0,6]`);
    if (!Array.isArray(row.armOrder) || JSON.stringify(row.armOrder) !== JSON.stringify(expectedOrder)) fail(problems, `${label}: deterministic armOrder mismatch`);
    else if (row.armOrder[row.armPosition] !== row.arm) fail(problems, `${label}: armPosition does not select arm`);
    const start = Date.parse(row.startedAt ?? "");
    const end = Date.parse(row.finishedAt ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) fail(problems, `${label}: malformed or reversed ISO timestamps`);
    if (row.holder !== roles.holder || row.speaker !== roles.speaker) fail(problems, `${label}: pilot cell role mismatch`);
    for (const field of ["holderCalls", "speakerCalls", "providerWireCallCount", "acceptedProviderCallCount"]) {
      if (!Number.isInteger(row[field]) || row[field] < 0) fail(problems, `${label}: ${field} is not a nonnegative integer`);
    }
    if (row.holderCalls + row.speakerCalls !== row.providerWireCallCount) fail(problems, `${label}: consult counts do not sum to provider wire count`);
    if (row.providerWireCallCount !== row.acceptedProviderCallCount) fail(problems, `${label}: provider wire/accepted count mismatch`);
    if (!Number.isFinite(row.harnessCpuSeconds) || row.harnessCpuSeconds < 0) fail(problems, `${label}: harness CPU seconds malformed`);
    if (!sameKeys(row.operational, PILOT_OPERATIONAL_KEYS)) fail(problems, `${label}: operational object is not the exact closed schema`);
    else {
      const committed = row.operational.committedSpeechEvents;
      const contentless = row.operational.contentlessCommittedSpeechEvents;
      if (!Number.isInteger(committed) || committed < 0 || !Number.isInteger(contentless) || contentless < 0 || contentless > committed) fail(problems, `${label}: committed-speech operational counts malformed`);
    }
    if (row.provenanceBlockedCount !== 0) fail(problems, `${label}: provenanceBlockedCount is not exactly zero`);
    if (!sameKeys(row.measurement, PILOT_MEASUREMENT_KEYS)) fail(problems, `${label}: measurement binding is not the exact closed v2 schema`);
    if (row.measurement?.expectedCallCount !== row.acceptedProviderCallCount) fail(problems, `${label}: measurement expected count differs from accepted count`);
    if (row.outcomeFieldsPersisted !== false || row.analysisPermitted !== false) fail(problems, `${label}: outcome-minimization markers mismatch`);
    const rowId = row.measurement?.rowId;
    if (typeof rowId === "string") {
      if (rowIds.has(rowId)) fail(problems, `${label}: duplicate row identity`);
      rowIds.add(rowId);
    }
    if (typeof row.arm === "string") {
      if (arms.has(row.arm)) fail(problems, `${label}: duplicate arm`);
      arms.set(row.arm, row);
    }
  }

  for (const arm of REGISTERED_PLAN.arms) if (!arms.has(arm)) fail(problems, `${modelKey}/rows.jsonl: missing registered arm ${arm}`);
  const engine = arms.get("engine");
  const yoked = arms.get("yoked-random");
  const never = arms.get("never-act");
  if (!engine) fail(problems, `${modelKey}/rows.jsonl: engine row absent, so yoked consistency is incomplete`);
  if (engine && yoked && (yoked.holderCalls !== engine.holderCalls || yoked.speakerCalls !== engine.speakerCalls)) fail(problems, `${modelKey}/rows.jsonl: yoked consult counts differ from paired engine row`);
  if (never && (never.holderCalls !== 0 || never.speakerCalls !== 0)) fail(problems, `${modelKey}/rows.jsonl: never-act row has nonzero calls`);
  return problems;
}

function validateJournal(rows, journal, modelKey, problems) {
  const rowIds = new Set(rows.map((row) => row.measurement?.rowId).filter(Boolean));
  const byRow = new Map();
  for (const [index, entry] of journal.entries()) {
    const label = `${modelKey}/row-journal.jsonl:${index + 1}`;
    if (entry?.kind !== PILOT_JOURNAL_KIND || typeof entry.rowId !== "string" || typeof entry.state !== "string") {
      fail(problems, `${label}: malformed journal record`);
      continue;
    }
    if (!rowIds.has(entry.rowId)) fail(problems, `${label}: orphan journal row identity`);
    if (!byRow.has(entry.rowId)) byRow.set(entry.rowId, []);
    byRow.get(entry.rowId).push(entry.state);
  }
  for (const row of rows) {
    const rowId = row.measurement?.rowId;
    const states = byRow.get(rowId) ?? [];
    if (states.includes("invalidated")) fail(problems, `${modelKey}/row-journal.jsonl: invalidated state present in sealed bundle`);
    if (JSON.stringify(states) !== JSON.stringify(["opened", "scenario-complete", "close-accepted", "row-committed"])) fail(problems, `${modelKey}/row-journal.jsonl: row journal sequence mismatch`);
  }
  for (const rowId of byRow.keys()) if (!rowIds.has(rowId)) fail(problems, `${modelKey}/row-journal.jsonl: unknown journal identity present`);
}

function validateEnvelopeInputs(envelope, repoRoot, problems) {
  const expected = [
    ["experiments/decision-gate/replication/plan-replication.json", "pilot-design"],
    ["experiments/decision-gate/replication/results/frame.json", "pilot-frame-exclusion"],
    ["provenance/persona-scenario-manifest.json", "persona-provenance-registration"],
  ];
  if (!Array.isArray(envelope?.inputs) || envelope.inputs.length !== expected.length) {
    fail(problems, "live-envelope.json: input pin inventory mismatch");
    return;
  }
  for (const [index, [path, role]] of expected.entries()) {
    const input = envelope.inputs[index];
    if (input?.path !== path || input?.role !== role) fail(problems, `live-envelope.json: input ${index} path/role mismatch`);
    try {
      if (input?.sha256 !== sha256ControlledRegularFile(repoRoot, path)) fail(problems, `live-envelope.json: input ${index} digest mismatch`);
    } catch {
      fail(problems, `live-envelope.json: input ${index} cannot be authenticated as a controlled regular file`);
    }
  }
}

function validatePilotEnvelope(envelope, modelKey, problems, repoRoot) {
  if (!envelope) return;
  if (envelope.experimentId !== PILOT_EXPERIMENT_ID) fail(problems, `${modelKey}/live-envelope.json: experiment id mismatch`);
  if (!Array.isArray(envelope.servers) || envelope.servers.length !== 1) fail(problems, `${modelKey}/live-envelope.json: server inventory is not exactly one`);
  const expectedConfig = registeredPilotMeasurementConfig(modelKey);
  if (envelope.configSha256 !== sha256Canonical(expectedConfig)) fail(problems, `${modelKey}/live-envelope.json: registered pilot config digest mismatch`);
  validateEnvelopeInputs(envelope, repoRoot, problems);
}

function validateCrossArtifactCounts(rows, calls, sessions, modelKey, problems) {
  const rowsById = new Map(rows.map((row) => [row.measurement?.rowId, row]).filter(([id]) => typeof id === "string"));
  for (const [rowId, row] of rowsById) {
    const rowCalls = calls.filter((call) => call?.rowId === rowId && call?.kind === "perfectman-live-call-v2");
    if (rowCalls.length !== row.acceptedProviderCallCount) fail(problems, `${modelKey}: accepted call-record count mismatch for one row`);
    const opens = sessions.filter((session) => session?.rowId === rowId && session?.event === "open");
    const closes = sessions.filter((session) => session?.rowId === rowId && session?.event === "close");
    if (opens.length !== 1 || closes.length !== 1) fail(problems, `${modelKey}: row does not have exactly one session open and close`);
    const close = closes[0];
    if (close && (close.expectedCallCount !== row.acceptedProviderCallCount || close.actualCallCount !== row.acceptedProviderCallCount)) fail(problems, `${modelKey}: session close count mismatch`);
  }
  const known = new Set(rowsById.keys());
  if (calls.some((call) => call?.rowId && !known.has(call.rowId))) fail(problems, `${modelKey}: orphan call record present`);
  if (sessions.some((session) => session?.rowId && !known.has(session.rowId))) fail(problems, `${modelKey}: orphan session record present`);
}

export function canonicalOperationalSummaryText(document) {
  return JSON.stringify(document, null, 1) + "\n";
}

export function recomputeOperationalSummary(models) {
  const summaries = {};
  for (const modelKey of PILOT_MODEL_ORDER) {
    const bundle = models[modelKey];
    summaries[modelKey] = summarizePilotOperational({
      modelKey,
      envelope: bundle.envelope,
      rows: bundle.rows,
      calls: bundle.calls,
      sessions: bundle.sessions,
      parseProblems: [],
    });
  }
  return {
    schemaVersion: 1,
    artifactClass: PILOT_ARTIFACT_CLASS,
    outcomeDataRead: false,
    analysisPermitted: false,
    models: summaries,
  };
}

function validateOperationalSummaryRecomputation(root, models, problems) {
  const actualText = readControlledUtf8(root, "operational-summary.json", { rejectHardLinks: true });
  const regenerated = recomputeOperationalSummary(models);
  if (actualText !== canonicalOperationalSummaryText(regenerated)) fail(problems, "operational-summary.json: byte recomputation mismatch or edited self-assertion");
  const parsed = JSON.parse(actualText);
  for (const modelKey of PILOT_MODEL_ORDER) {
    if (parsed.models?.[modelKey]?.valid !== true || parsed.models?.[modelKey]?.rows?.completed !== PILOT_ROWS_PER_MODEL) {
      fail(problems, `operational-summary.json: ${modelKey} is not a valid complete seven-row operational summary`);
    }
  }
}

/** Validate one complete pilot model bundle after namespace typing has passed. */
export function validatePilotModelBundle(root, modelKey, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const problems = [];
  const dir = `pilot-live-${modelKey}`;
  const rows = readJsonlArtifact(root, `${dir}/rows.jsonl`, `${modelKey}/rows.jsonl`, problems);
  const journal = readJsonlArtifact(root, `${dir}/row-journal.jsonl`, `${modelKey}/row-journal.jsonl`, problems);
  const calls = readJsonlArtifact(root, `${dir}/calls-${modelKey}.jsonl`, `${modelKey}/calls`, problems);
  const sessions = readJsonlArtifact(root, `${dir}/sessions-${modelKey}.jsonl`, `${modelKey}/sessions`, problems);
  const envelope = readJsonArtifact(root, `${dir}/live-envelope.json`, `${modelKey}/live-envelope.json`, problems);
  const preflight = readJsonArtifact(root, `${dir}/shared-host-preflight.json`, `${modelKey}/shared-host-preflight.json`, problems);
  if (preflight && preflight.ok !== true) fail(problems, `${modelKey}/shared-host-preflight.json: preflight is not ok`);

  problems.push(...validateClosedPilotRows(rows, modelKey, repoRoot));
  validateJournal(rows, journal, modelKey, problems);
  validatePilotEnvelope(envelope, modelKey, problems, repoRoot);
  validateCrossArtifactCounts(rows, calls, sessions, modelKey, problems);
  if (envelope) {
    for (const problem of validateLiveEvidence({ envelope, rows, calls, sessions })) problems.push(`${modelKey} measurement binding: ${problem}`);
  }
  return { problems, bundle: { rows, journal, calls, sessions, envelope, preflight } };
}

function validatePinManifest(root, problems) {
  let text;
  try {
    text = readControlledUtf8(root, "SHA256SUMS", { rejectHardLinks: true });
  } catch {
    fail(problems, "SHA256SUMS: absent or not a controlled regular file");
    return;
  }
  if (!text.endsWith("\n") || text.endsWith("\n\n")) fail(problems, "SHA256SUMS: final newline format mismatch");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length !== PILOT_PINNED_FILES.length) fail(problems, `SHA256SUMS: line count is ${lines.length}, expected exactly ${PILOT_PINNED_FILES.length}`);
  for (const [index, expectedRel] of PILOT_PINNED_FILES.entries()) {
    const line = lines[index] ?? "";
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9_.\-/]+)$/.exec(line);
    if (!match) {
      fail(problems, `SHA256SUMS:${index + 1}: malformed pin line`);
      continue;
    }
    if (match[2] !== expectedRel) fail(problems, `SHA256SUMS:${index + 1}: path order mismatch`);
    try {
      if (sha256ControlledRegularFile(root, expectedRel, { rejectHardLinks: true }) !== match[1]) fail(problems, `SHA256SUMS:${index + 1}: digest mismatch`);
    } catch {
      fail(problems, `SHA256SUMS:${index + 1}: pinned artifact is not a controlled regular file`);
    }
  }
}


/** Validate schemas and cross-artifact consistency independent of the pin manifest. */
export function validatePilotPayloads(root, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const problems = [];
  const models = {};
  for (const modelKey of PILOT_MODEL_ORDER) {
    const result = validatePilotModelBundle(root, modelKey, { repoRoot });
    problems.push(...result.problems);
    models[modelKey] = result.bundle;
  }
  if (problems.length === 0) {
    try {
      validateOperationalSummaryRecomputation(root, models, problems);
    } catch {
      fail(problems, "operational-summary.json: unavailable or malformed during recomputation");
    }
  }
  return { ok: problems.length === 0, problems, models };
}

/** Validate exact sealed quarantine, schemas, pins, and cross-artifact consistency. */
export function validateSealedPilotQuarantine(root, { repoRoot = DEFAULT_REPO_ROOT } = {}) {
  const namespace = validateExactNamespace(root, {
    files: [...PILOT_SEALED_FILES],
    directories: [...PILOT_MODEL_DIRS],
    rejectHardLinks: true,
    label: "sealed pilot namespace",
  });
  if (!namespace.ok) return { ok: false, problems: namespace.problems, namespace };
  const problems = [];
  const payloadValidation = validatePilotPayloads(root, { repoRoot });
  problems.push(...payloadValidation.problems);
  // Digest authentication is deliberately last in the validation pass: after
  // schema/consistency reads and immediately before the pass/fail result is
  // relied on. A mutation between content validation and pin authentication
  // therefore fails instead of passing as though two different openings were
  // one immutable object.
  validatePinManifest(root, problems);
  return { ok: problems.length === 0, problems, namespace, models: payloadValidation.models };
}

/** Validate exact scratch inventory before any sealing transfer. */
export function validatePilotScratch(root, { repoRoot = DEFAULT_REPO_ROOT, requireLlama = true } = {}) {
  const dirs = requireLlama ? [...PILOT_MODEL_DIRS] : ["pilot-live-qwen15"];
  const files = requireLlama
    ? [...PILOT_SCRATCH_FILES]
    : PILOT_MODEL_CHILD_FILES("qwen15").map((name) => `pilot-live-qwen15/${name}`);
  const namespace = validateExactNamespace(root, { files, directories: dirs, rejectHardLinks: true, label: "pilot scratch namespace" });
  if (!namespace.ok) return { ok: false, problems: namespace.problems, namespace };
  const problems = [];
  for (const modelKey of requireLlama ? PILOT_MODEL_ORDER : ["qwen15"]) {
    problems.push(...validatePilotModelBundle(root, modelKey, { repoRoot }).problems);
  }
  return { ok: problems.length === 0, problems, namespace };
}

export function exactPilotInventory() {
  return {
    sealedFiles: [...PILOT_SEALED_FILES],
    pinnedFiles: [...PILOT_PINNED_FILES],
    scratchFiles: [...PILOT_SCRATCH_FILES],
    directories: [...PILOT_MODEL_DIRS],
    sortedPinnedFiles: sortUtf8(PILOT_PINNED_FILES),
  };
}
