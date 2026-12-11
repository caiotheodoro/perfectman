/**
 * Live measurement evidence-envelope primitives.
 *
 * The contract is deliberately strict: a measurement row is bound to the exact
 * source commit, clean-worktree bit, configuration digest, model artifact digest,
 * server instance, and row-scoped sequence of model calls. Wall-clock fields are
 * operational evidence only and are never used to link rows to calls.
 */
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isCanonicalIsoTimestamp, parseStrictJson } from "./strict-json.mjs";

export const LIVE_ENVELOPE_SCHEMA_VERSION = 1;
export const LIVE_ENVELOPE_KIND = "perfectman-live-measurement-envelope";
export const LIVE_ROW_BINDING_KIND = "perfectman-live-row-binding-v1";
export const LIVE_CALL_KIND = "perfectman-live-call-v2";
export const LIVE_SESSION_KIND = "perfectman-live-row-session-v2";
export const TIMESTAMP_AUTHORITY = "self_asserted_not_external";
export const ROW_ID_PATTERN = /^row-[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

export function canonicalJson(value) {
  if (value === null || typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("non-finite numbers cannot be canonicalized");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object" && value !== undefined) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error(`cannot canonicalize ${String(value)}`);
}

export function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function sha256Canonical(value) {
  return sha256Text(canonicalJson(value));
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function assertHex64(value, name) {
  if (!HEX64.test(value ?? "")) throw new Error(`${name} must be a lowercase sha256 hex digest`);
}

function assertHex40(value, name) {
  if (!HEX40.test(value ?? "")) throw new Error(`${name} must be a full lowercase commit hash`);
}

/**
 * Deterministic row id for one measurement cell. Every field that makes the
 * cell distinct belongs in `key`; wall-clock time does not.
 */
export function measurementRowId(key) {
  const required = ["experimentId", "arm", "sceneId", "replicate", "modelId", "seed"];
  for (const field of required) {
    if (key?.[field] === undefined || key?.[field] === null || key?.[field] === "") {
      throw new Error(`measurement row key is missing ${field}`);
    }
  }
  return `row-${sha256Canonical(key).slice(0, 32)}`;
}

/** Static row identity known before the row runs; it deliberately has no call count. */
export function measurementRowIdentity({ envelope, serverInstanceId, rowId }) {
  const server = envelope?.servers?.find((candidate) => candidate.serverInstanceId === serverInstanceId);
  if (!server) throw new Error(`unknown serverInstanceId ${serverInstanceId}`);
  if (!ROW_ID_PATTERN.test(rowId ?? "")) throw new Error(`rowId ${rowId} is not in the measurement row-id format`);
  return {
    schemaVersion: 1,
    kind: LIVE_ROW_BINDING_KIND,
    envelopeId: envelope.envelopeId,
    rowId,
    serverInstanceId,
    sourceCommit: envelope.repository.commit,
    worktreeClean: envelope.repository.worktreeClean,
    configSha256: envelope.configSha256,
    modelSha256: server.modelArtifact.sha256,
    servedModelId: server.modelArtifact.servedModelId,
    callIdFormat: "<rowId>/call/<ordinal>",
    timestampLinkageUsed: false,
  };
}

/** Add the exact post-run wire-call count to a pre-run row identity. */
export function finalizeMeasurementBinding(identity, expectedCallCount) {
  if (!Number.isInteger(expectedCallCount) || expectedCallCount < 0) throw new Error("expectedCallCount must be a non-negative integer");
  if (identity?.kind !== LIVE_ROW_BINDING_KIND || !ROW_ID_PATTERN.test(identity.rowId ?? "")) throw new Error("identity is not a live measurement row identity");
  if ("expectedCallCount" in identity) throw new Error("row identity already has expectedCallCount");
  return { ...identity, expectedCallCount };
}

export function measurementBinding({ envelope, serverInstanceId, rowId, expectedCallCount }) {
  return finalizeMeasurementBinding(measurementRowIdentity({ envelope, serverInstanceId, rowId }), expectedCallCount);
}

export function readGitMetadata(root, gitImpl = spawnSync) {
  const run = (args) => {
    const result = gitImpl("git", ["-C", root, ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout || "").trim()}`);
    return result.stdout.trim();
  };
  const commit = run(["rev-parse", "HEAD"]);
  assertHex40(commit, "HEAD");
  const status = run(["status", "--porcelain"]);
  return {
    commit,
    worktreeClean: status.length === 0,
    worktreeStatusLines: status.length === 0 ? [] : status.split("\n"),
  };
}

function normalizeInputPin(pin, root) {
  if (typeof pin?.path !== "string" || pin.path.length === 0) throw new Error("input pin requires path");
  const full = resolve(root, pin.path);
  const actual = sha256File(full);
  if (pin.sha256 !== undefined && pin.sha256 !== actual) throw new Error(`input pin ${pin.path} sha256 mismatch: declared ${pin.sha256}, actual ${actual}`);
  assertHex64(actual, `input pin ${pin.path}`);
  return { path: pin.path, sha256: actual, role: pin.role ?? "input" };
}

/**
 * Builds the startup envelope. By default this refuses a dirty worktree. The
 * refusal is intentional: a measurement whose source tree cannot be named
 * exactly is not accepted as registered live evidence.
 */
export function createStartupEnvelope({
  root,
  experimentId,
  config,
  configPath = null,
  inputs = [],
  servers,
  runtime = {},
  createdAt = new Date().toISOString(),
  envelopeId = randomUUID(),
  gitImpl = spawnSync,
  requireCleanWorktree = true,
}) {
  if (requireCleanWorktree === false) throw new Error("a clean worktree is not optional for live measurement evidence");
  if (!experimentId) throw new Error("experimentId is required");
  if (!root) throw new Error("root is required");
  if (config === undefined || config === null) throw new Error("config is required");
  if (!Array.isArray(servers) || servers.length === 0) throw new Error("at least one server descriptor is required");
  const repository = readGitMetadata(root, gitImpl);
  if (requireCleanWorktree && !repository.worktreeClean) {
    throw new Error(`refusing live measurement envelope for a dirty worktree: ${repository.worktreeStatusLines.join("; ")}`);
  }
  const configSha256 = sha256Canonical(config);
  const normalizedServers = servers.map((server) => {
    if (!server?.serverInstanceId) throw new Error("server requires serverInstanceId");
    assertHex64(server?.modelArtifact?.sha256, `server ${server.serverInstanceId} model sha256`);
    if (!server.modelArtifact?.servedModelId) throw new Error(`server ${server.serverInstanceId} requires servedModelId`);
    assertHex40(server?.modelArtifact?.revision, `server ${server.serverInstanceId} model revision`);
    if (!Number.isInteger(server?.modelArtifact?.bytes) || server.modelArtifact.bytes < 1) throw new Error(`server ${server.serverInstanceId} model bytes must be a positive integer`);
    assertHex64(server?.serverScript?.sha256, `server ${server.serverInstanceId} server script sha256`);
    if (server?.endpoint?.class !== "loopback" || server?.endpoint?.host !== "127.0.0.1") throw new Error(`server ${server.serverInstanceId} endpoint must be explicit loopback`);
    for (const field of ["threads", "nCtx", "contexts"]) {
      if (!Number.isInteger(server?.serverConfig?.[field]) || server.serverConfig[field] < 1) throw new Error(`server ${server.serverInstanceId} serverConfig.${field} must be a positive integer`);
    }
    if (typeof server?.runtime?.llamaCppPython !== "string" || server.runtime.llamaCppPython.length === 0) throw new Error(`server ${server.serverInstanceId} runtime.llamaCppPython is required`);
    return {
      ...server,
      modelArtifact: { ...server.modelArtifact },
      serverScript: { ...server.serverScript },
    };
  });
  const serverIds = new Set(normalizedServers.map((server) => server.serverInstanceId));
  if (serverIds.size !== normalizedServers.length) throw new Error("serverInstanceId values must be unique");
  return {
    schemaVersion: LIVE_ENVELOPE_SCHEMA_VERSION,
    kind: LIVE_ENVELOPE_KIND,
    envelopeId,
    experimentId,
    createdAt,
    timestampAuthority: TIMESTAMP_AUTHORITY,
    externalTimestamping: false,
    externalTimestampingClaim: false,
    repository,
    configPath,
    configSha256,
    inputs: inputs.map((pin) => normalizeInputPin(pin, root)),
    runtime,
    servers: normalizedServers,
    binding: {
      rowIdFormat: "row-[32 lowercase hex chars of canonical row-key sha256]",
      callIdFormat: "<rowId>/call/<ordinal>",
      rowSessionRequired: true,
      requestMeasurementRequired: true,
      timestampLinkageUsed: false,
    },
  };
}

/** The exact six request-body binding fields consumed by serve_llama_v2.py. */
export function measurementRequestFields(binding) {
  return {
    envelopeId: binding.envelopeId,
    rowId: binding.rowId,
    serverInstanceId: binding.serverInstanceId,
    sourceCommit: binding.sourceCommit,
    configSha256: binding.configSha256,
    modelSha256: binding.modelSha256,
  };
}

async function postJson(url, body, fetchImpl, label) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let detail = "";
    try {
      detail = JSON.stringify(await response.json());
    } catch {
      detail = await response.text().catch(() => "");
    }
    throw new Error(`${label} failed with HTTP ${response.status}: ${detail}`);
  }
  return response.json();
}

/** Open the server-side row session before any provider call for that row. */
export async function openMeasurementRow(openRowUrl, binding, fetchImpl = fetch) {
  return postJson(openRowUrl, measurementRequestFields(binding), fetchImpl, `open measurement row ${binding.rowId}`);
}

/**
 * Close a row after the harness's exact provider wire-call count is known. A
 * mismatch is a hard error; callers must not treat the row as valid evidence.
 */
export async function closeMeasurementRow(closeRowUrl, binding, expectedCallCount, fetchImpl = fetch) {
  if (!Number.isInteger(expectedCallCount) || expectedCallCount < 0) throw new Error("expectedCallCount must be a non-negative integer");
  if (expectedCallCount !== binding.expectedCallCount) {
    throw new Error(`row binding expected ${binding.expectedCallCount} calls but harness counted ${expectedCallCount}`);
  }
  return postJson(closeRowUrl, { rowId: binding.rowId, expectedCallCount }, fetchImpl, `close measurement row ${binding.rowId}`);
}

/** Attach the exact live-measurement binding to one harness row object. */
export function bindMeasurementRow(row, { envelope, serverInstanceId, rowKey, expectedCallCount }) {
  const rowId = measurementRowId(rowKey);
  return {
    ...row,
    measurement: measurementBinding({ envelope, serverInstanceId, rowId, expectedCallCount }),
  };
}

export function writeStartupEnvelope(options, outPath) {
  const envelope = createStartupEnvelope(options);
  const target = resolve(outPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(envelope, null, 2)}\n`);
  return envelope;
}

export function readJsonLines(text, label, problems) {
  const records = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      records.push(parseStrictJson(line, { label: `${label}:${index + 1}` }));
    } catch (err) {
      problems.push(`${label}:${index + 1}: malformed JSONL record: ${err.message}`);
    }
  }
  return records;
}

function fail(problems, message) {
  problems.push(message);
}

function validateEnvelope(envelope, problems) {
  if (envelope?.schemaVersion !== LIVE_ENVELOPE_SCHEMA_VERSION) fail(problems, "envelope schemaVersion is not 1");
  if (envelope?.kind !== LIVE_ENVELOPE_KIND) fail(problems, "envelope kind is not the live measurement envelope kind");
  if (typeof envelope?.envelopeId !== "string" || envelope.envelopeId.length < 8) fail(problems, "envelopeId is missing");
  if (!isCanonicalIsoTimestamp(envelope?.createdAt)) fail(problems, "envelope createdAt is not the exact canonical UTC ISO-8601 instant shape");
  if (envelope?.timestampAuthority !== TIMESTAMP_AUTHORITY) fail(problems, "envelope must say timestamps are self-asserted, not external");
  if (envelope?.externalTimestamping !== false || envelope?.externalTimestampingClaim !== false) fail(problems, "envelope must not claim external timestamping");
  if (!HEX40.test(envelope?.repository?.commit ?? "")) fail(problems, "envelope repository.commit is not a full commit hash");
  if (envelope?.repository?.worktreeClean !== true) fail(problems, "envelope repository.worktreeClean is not true");
  if (!HEX64.test(envelope?.configSha256 ?? "")) fail(problems, "envelope configSha256 is not a sha256 digest");
  if (typeof envelope?.experimentId !== "string" || envelope.experimentId.length === 0) fail(problems, "envelope experimentId is missing");
  if (envelope?.configPath !== null && typeof envelope?.configPath !== "string") fail(problems, "envelope configPath is neither a string nor null");
  if (!Array.isArray(envelope?.inputs)) {
    fail(problems, "envelope inputs is not an array");
  } else {
    for (const [index, input] of envelope.inputs.entries()) {
      if (typeof input?.path !== "string" || input.path.length === 0) fail(problems, `envelope.inputs[${index}].path is missing`);
      if (!HEX64.test(input?.sha256 ?? "")) fail(problems, `envelope.inputs[${index}].sha256 is not a sha256 digest`);
    }
  }
  if (envelope?.binding?.timestampLinkageUsed !== false) fail(problems, "envelope binding must declare timestamp linkage unused");
  if (envelope?.binding?.rowSessionRequired !== true) fail(problems, "envelope binding must require row sessions");
  if (!Array.isArray(envelope?.servers) || envelope.servers.length === 0) {
    fail(problems, "envelope has no server descriptors");
    return [];
  }
  const ids = new Set();
  for (const [index, server] of envelope.servers.entries()) {
    const label = `envelope.servers[${index}]`;
    if (!server?.serverInstanceId) fail(problems, `${label} missing serverInstanceId`);
    if (ids.has(server?.serverInstanceId)) fail(problems, `${label} duplicates serverInstanceId`);
    ids.add(server?.serverInstanceId);
    if (!HEX64.test(server?.modelArtifact?.sha256 ?? "")) fail(problems, `${label} modelArtifact.sha256 is not a sha256 digest`);
    if (!server?.modelArtifact?.servedModelId) fail(problems, `${label} missing servedModelId`);
    if (!HEX40.test(server?.modelArtifact?.revision ?? "")) fail(problems, `${label} modelArtifact.revision is not a full lowercase revision hash`);
    if (!Number.isInteger(server?.modelArtifact?.bytes) || server.modelArtifact.bytes < 1) fail(problems, `${label} modelArtifact.bytes is not a positive integer`);
    if (!HEX64.test(server?.serverScript?.sha256 ?? "")) fail(problems, `${label} serverScript.sha256 is not a sha256 digest`);
    if (server?.endpoint?.class !== "loopback" || server?.endpoint?.host !== "127.0.0.1") fail(problems, `${label} endpoint is not an explicit loopback endpoint`);
    if (!Number.isInteger(server?.serverConfig?.threads) || server.serverConfig.threads < 1) fail(problems, `${label} serverConfig.threads is not a positive integer`);
    if (!Number.isInteger(server?.serverConfig?.nCtx) || server.serverConfig.nCtx < 1) fail(problems, `${label} serverConfig.nCtx is not a positive integer`);
    if (!Number.isInteger(server?.serverConfig?.contexts) || server.serverConfig.contexts < 1) fail(problems, `${label} serverConfig.contexts is not a positive integer`);
    if (typeof server?.runtime?.llamaCppPython !== "string" || server.runtime.llamaCppPython.length === 0) fail(problems, `${label} runtime.llamaCppPython is missing`);
  }
  return envelope.servers;
}

function validateRow(row, index, envelope, servers, problems) {
  const label = `rows[${index}]`;
  const binding = row?.measurement;
  if (binding?.kind !== LIVE_ROW_BINDING_KIND) {
    fail(problems, `${label}: missing live row binding`);
    return null;
  }
  const rowBindingKeys = ["schemaVersion", "kind", "envelopeId", "rowId", "serverInstanceId", "sourceCommit", "worktreeClean", "configSha256", "modelSha256", "servedModelId", "expectedCallCount", "callIdFormat", "timestampLinkageUsed"].sort();
  if (JSON.stringify(Object.keys(binding).sort()) !== JSON.stringify(rowBindingKeys)) fail(problems, `${label}: measurement binding does not contain exactly the contract fields`);
  if (!ROW_ID_PATTERN.test(binding.rowId ?? "")) fail(problems, `${label}: rowId is malformed`);
  if (binding.envelopeId !== envelope.envelopeId) fail(problems, `${label}: envelopeId mismatch`);
  if (binding.sourceCommit !== envelope.repository.commit) fail(problems, `${label}: sourceCommit does not match envelope`);
  if (binding.worktreeClean !== true) fail(problems, `${label}: worktreeClean is not true`);
  if (binding.configSha256 !== envelope.configSha256) fail(problems, `${label}: configSha256 does not match envelope`);
  if (!Number.isInteger(binding.expectedCallCount) || binding.expectedCallCount < 0) fail(problems, `${label}: expectedCallCount is not a non-negative integer`);
  if (binding.timestampLinkageUsed !== false) fail(problems, `${label}: timestampLinkageUsed is not false`);
  const server = servers.find((candidate) => candidate.serverInstanceId === binding.serverInstanceId);
  if (!server) {
    fail(problems, `${label}: unknown serverInstanceId`);
    return null;
  }
  if (binding.modelSha256 !== server.modelArtifact.sha256) fail(problems, `${label}: modelSha256 does not match its server instance`);
  if (binding.servedModelId !== server.modelArtifact.servedModelId) fail(problems, `${label}: servedModelId does not match its server instance`);
  if (row.model !== binding.servedModelId) fail(problems, `${label}: row.model does not match the measurement binding`);
  const sceneId = row.scene ?? row.id;
  if (row.scene !== undefined && row.id !== undefined && row.scene !== row.id) fail(problems, `${label}: row.scene and row.id disagree`);
  if (typeof row.arm !== "string" || typeof sceneId !== "string" || !Number.isInteger(row.rep) || row.seed === undefined || typeof row.model !== "string") {
    fail(problems, `${label}: row does not carry the canonical arm/scene/rep/seed/model key fields`);
  } else {
    const expectedRowId = measurementRowId({ experimentId: envelope.experimentId, arm: row.arm, sceneId, replicate: row.rep, modelId: row.model, seed: row.seed });
    if (binding.rowId !== expectedRowId) fail(problems, `${label}: rowId is not the canonical digest of the exact row key`);
  }
  return { row, binding, server, label };
}

function validateCall(call, index, rowById, envelope, problems) {
  const label = `calls[${index}]`;
  if (call?.kind !== LIVE_CALL_KIND) {
    fail(problems, `${label}: kind is not ${LIVE_CALL_KIND}`);
    return;
  }
  if (call.schemaVersion !== 2) fail(problems, `${label}: schemaVersion is not 2`);
  const row = rowById.get(call.rowId);
  if (!row) {
    fail(problems, `${label}: call refers to an unknown rowId`);
    return;
  }
  if (call.envelopeId !== envelope.envelopeId) fail(problems, `${label}: envelopeId mismatch`);
  for (const field of ["serverInstanceId", "sourceCommit", "configSha256", "modelSha256"]) {
    if (call[field] !== row.binding[field]) fail(problems, `${label}: ${field} does not match row binding`);
  }
  if (!Number.isInteger(call.callOrdinal) || call.callOrdinal < 1) {
    fail(problems, `${label}: callOrdinal is not a positive integer`);
  } else if (call.callId !== `${call.rowId}/call/${call.callOrdinal}`) {
    fail(problems, `${label}: callId does not exactly encode rowId and ordinal`);
  }
  if (call.model !== row.binding.servedModelId) fail(problems, `${label}: model does not match row binding`);
  if (call.llama_cpp_python !== row.server.runtime.llamaCppPython) fail(problems, `${label}: llama_cpp_python does not match the startup server runtime`);
  if (call.threads !== row.server.serverConfig.threads) fail(problems, `${label}: threads do not match the startup server config`);
  const measurement = call.request?.measurement;
  if (!measurement || typeof measurement !== "object" || Array.isArray(measurement)) {
    fail(problems, `${label}: request is missing measurement binding`);
  } else {
    const requiredMeasurementKeys = ["envelopeId", "rowId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256"].sort();
    if (JSON.stringify(Object.keys(measurement).sort()) !== JSON.stringify(requiredMeasurementKeys)) {
      fail(problems, `${label}: request.measurement does not contain exactly the six binding fields`);
    }
    for (const field of ["envelopeId", "rowId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256"]) {
      if (measurement[field] !== row.binding[field]) fail(problems, `${label}: request.measurement.${field} does not match row binding`);
    }
  }
  if (!HEX64.test(call.requestCanonicalSha256 ?? "")) fail(problems, `${label}: requestCanonicalSha256 is missing or malformed`);
  else if (sha256Canonical(call.request) !== call.requestCanonicalSha256) fail(problems, `${label}: request canonical sha256 mismatch`);
  if (call.error === undefined) {
    if (typeof call.completion !== "string") fail(problems, `${label}: successful call is missing completion text`);
    if (!HEX64.test(call.completionSha256 ?? "")) fail(problems, `${label}: completionSha256 is missing or malformed`);
    else if (typeof call.completion === "string" && sha256Text(call.completion) !== call.completionSha256) fail(problems, `${label}: completion sha256 mismatch`);
  }
}

function validateExactSequences(rows, calls, problems) {
  const byRow = new Map(rows.map((entry) => [entry.binding.rowId, []]));
  const seenCallIds = new Set();
  for (const [index, call] of calls.entries()) {
    if (call?.kind !== LIVE_CALL_KIND || typeof call.rowId !== "string") continue;
    if (seenCallIds.has(call.callId)) fail(problems, `calls[${index}]: duplicate callId ${call.callId}`);
    seenCallIds.add(call.callId);
    if (!byRow.has(call.rowId)) continue;
    byRow.get(call.rowId).push(call);
  }
  for (const entry of rows) {
    const expected = entry.binding.expectedCallCount;
    if (!Number.isInteger(expected)) continue;
    const rowCalls = (byRow.get(entry.binding.rowId) ?? []).filter((call) => Number.isInteger(call.callOrdinal));
    const ordinals = rowCalls.map((call) => call.callOrdinal).sort((a, b) => a - b);
    const unique = new Set(ordinals);
    if (unique.size !== ordinals.length) fail(problems, `${entry.label}: duplicate call ordinal`);
    const wanted = Array.from({ length: expected }, (_, i) => i + 1);
    const present = new Set(ordinals);
    const missing = wanted.filter((ordinal) => !present.has(ordinal));
    const extras = ordinals.filter((ordinal) => ordinal > expected);
    if (missing.length > 0) fail(problems, `${entry.label}: missing exact call ordinal(s) ${missing.join(",")}`);
    if (extras.length > 0) fail(problems, `${entry.label}: extra exact call ordinal(s) ${extras.join(",")}`);
    if (missing.length === 0 && extras.length === 0 && (ordinals.length !== expected || JSON.stringify(ordinals) !== JSON.stringify(wanted))) {
      fail(problems, `${entry.label}: call ordinals are not exactly 1..${expected}`);
    }
  }
}

function validateSessions(sessions, rows, problems) {
  if (sessions === undefined || sessions === null) return;
  const rowsById = new Map(rows.map((entry) => [entry.binding.rowId, entry]));
  const opens = new Map();
  const closes = new Map();
  for (const [index, session] of sessions.entries()) {
    const label = `sessions[${index}]`;
    if (session?.kind !== LIVE_SESSION_KIND) {
      fail(problems, `${label}: kind is not ${LIVE_SESSION_KIND}`);
      continue;
    }
    if (!rowsById.has(session.rowId)) {
      fail(problems, `${label}: session refers to an unknown rowId`);
      continue;
    }
    const row = rowsById.get(session.rowId);
    for (const field of ["envelopeId", "serverInstanceId", "sourceCommit", "configSha256", "modelSha256"]) {
      if (session[field] !== row.binding[field]) fail(problems, `${label}: ${field} does not match row binding`);
    }
    const bucket = session.event === "open" ? opens : session.event === "close" ? closes : null;
    if (!bucket) {
      fail(problems, `${label}: event is not open or close`);
      continue;
    }
    if (bucket.has(session.rowId)) fail(problems, `${label}: duplicate ${session.event} for row`);
    bucket.set(session.rowId, session);
  }
  for (const entry of rows) {
    const rowId = entry.binding.rowId;
    if (!opens.has(rowId)) fail(problems, `${entry.label}: missing row-open session record`);
    if (!closes.has(rowId)) fail(problems, `${entry.label}: missing row-close session record`);
    const close = closes.get(rowId);
    if (close) {
      if (close.expectedCallCount !== entry.binding.expectedCallCount) fail(problems, `${entry.label}: close expectedCallCount differs from row`);
      if (close.actualCallCount !== entry.binding.expectedCallCount) fail(problems, `${entry.label}: close actualCallCount differs from exact row expectation`);
    }
  }
}

/**
 * Validates one portable evidence bundle. Returns problem strings; an empty
 * array means the exact binding contract passed. This function intentionally
 * ignores wall-clock ordering for linkage.
 */
export function validateLiveEvidence({ envelope, rows, calls, sessions }) {
  const problems = [];
  if (!envelope || typeof envelope !== "object") {
    return ["envelope is missing or not an object"];
  }
  const servers = validateEnvelope(envelope, problems);
  if (!Array.isArray(rows)) fail(problems, "rows is not an array");
  else if (rows.length === 0) fail(problems, "rows is empty; an empty bundle is not live measurement evidence");
  if (!Array.isArray(calls)) fail(problems, "calls is not an array");
  if (!Array.isArray(sessions)) fail(problems, "sessions is not an array");
  const rowEntries = [];
  const rowIds = new Set();
  for (const [index, row] of (Array.isArray(rows) ? rows : []).entries()) {
    const entry = validateRow(row, index, envelope, servers, problems);
    if (!entry) continue;
    if (rowIds.has(entry.binding.rowId)) fail(problems, `rows[${index}]: duplicate rowId`);
    rowIds.add(entry.binding.rowId);
    rowEntries.push(entry);
  }
  const rowById = new Map(rowEntries.map((entry) => [entry.binding.rowId, entry]));
  for (const [index, call] of (Array.isArray(calls) ? calls : []).entries()) validateCall(call, index, rowById, envelope, problems);
  validateExactSequences(rowEntries, Array.isArray(calls) ? calls : [], problems);
  if (Array.isArray(sessions)) validateSessions(sessions, rowEntries, problems);
  return problems;
}
