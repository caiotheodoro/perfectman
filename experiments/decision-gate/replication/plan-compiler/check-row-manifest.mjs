#!/usr/bin/env node
/**
 * Closed-schema checker for the experiment-5 host execution plan. Machinery
 * only: it validates deterministic planning bytes and negative controls; it is
 * not execution provenance, freeze proof, owner authorization, or evidence.
 */
import { join } from "node:path";
import { isDirectExecution } from "../direct-entry.mjs";
import { readControlledUtf8, validateExactNamespace } from "../evidence-kernel.mjs";
import { measurementRowId, sha256Canonical, sha256Text } from "../../../measurement-runtime/envelope.mjs";
import { parseStrictJson, parseStrictJsonl } from "../../../measurement-runtime/strict-json.mjs";
import {
  CHECKSUMS_FILE,
  CONFIRMATORY_EXPERIMENT_ID,
  CONFIRMATORY_MODEL_ORDER,
  EXPECTED_CONFIRMATORY_CELLS,
  EXPECTED_MAX_ACCEPTED_CALLS,
  EXPECTED_ROWS_ACROSS_MODELS,
  EXPECTED_ROWS_PER_MODEL,
  EXPECTED_ROWS_PER_SCENE,
  MANIFEST_FILE,
  MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW,
  PILOT_EXPERIMENT_ID,
  PLAN_DIR_REL,
  REPO_ROOT,
  ROW_MANIFEST_KIND,
  ROW_MANIFEST_SCHEMA_VERSION,
  ROW_PLAN_KIND,
  ROW_PLAN_SCHEMA_VERSION,
  ROWS_FILE,
  compileHostExecutionPlan,
} from "./compile-row-manifest.mjs";

const PLAN_DIR = join(REPO_ROOT, PLAN_DIR_REL);

export const MANIFEST_KEYS = Object.freeze([
  "schemaVersion",
  "kind",
  "artifactStatus",
  "artifactClass",
  "outcomeDataRead",
  "wallClockUsed",
  "experimentId",
  "pilotIdentity",
  "pilotIdentityStatus",
  "inputs",
  "personaRegistry",
  "models",
  "design",
  "ordering",
  "caps",
  "nonceCustody",
  "consistencyAndExternalPinStatus",
  "artifactRefs",
  "arithmeticChecks",
  "prohibitions",
  "note",
]);

export const ROW_KEYS = Object.freeze([
  "schemaVersion",
  "kind",
  "rowOrdinal",
  "modelOrdinal",
  "rowOrdinalWithinModel",
  "modelKey",
  "modelId",
  "sceneId",
  "recipe",
  "holder",
  "speaker",
  "replicate",
  "arm",
  "armPosition",
  "armOrder",
  "seed",
  "rowKey",
  "rowId",
  "runtimeDependency",
  "maxAcceptedProviderCalls",
  "nonceCustody",
  "executionGate",
]);

const ROW_KEY_FIELDS = Object.freeze(["experimentId", "arm", "sceneId", "replicate", "modelId", "seed"]);
const DEPENDENCY_KEYS = Object.freeze(["type", "pairedEngineRowId", "deferredFields", "resolution"]);
const NONCE_CUSTODY_KEYS = Object.freeze(["status", "issuer", "noncePresent", "prohibition"]);
const INPUT_PIN_KEYS = Object.freeze(["path", "role", "sha256"]);
const MODEL_KEYS = Object.freeze(["key", "modelId", "artifactSha256", "bytes", "revision", "file", "repository", "licence"]);
const HEX64 = /^[0-9a-f]{64}$/;

function keysExactly(value, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function sameCanonical(actual, expected) {
  return sha256Canonical(actual) === sha256Canonical(expected);
}

function parseRows(rowsText, problems) {
  return parseStrictJsonl(rowsText, "host execution rows.v1.jsonl", problems);
}

function validateManifest(manifest, expected, rowsText, problems) {
  if (!keysExactly(manifest, MANIFEST_KEYS)) {
    problems.push("manifest foreign fields or missing fields: root object is not the exact closed schema");
    return;
  }
  if (manifest.schemaVersion !== ROW_MANIFEST_SCHEMA_VERSION || manifest.kind !== ROW_MANIFEST_KIND) {
    problems.push("mixed schema versions or wrong manifest kind in host execution plan");
  }
  if (manifest.artifactStatus !== "prefreeze-host-execution-plan-machinery-non-evidence" || manifest.artifactClass !== "planning_machinery_only_not_measurement_evidence" || manifest.outcomeDataRead !== false) {
    problems.push("manifest lacks exact machinery-only/non-evidence markers");
  }
  if (manifest.wallClockUsed !== false) problems.push("manifest must declare that no wall-clock input was used");
  if (manifest.experimentId === PILOT_EXPERIMENT_ID || manifest.pilotIdentityStatus !== "prohibited-in-confirmatory-mode") {
    problems.push("pilot identity used in confirmatory mode or not explicitly prohibited");
  }
  if (manifest.experimentId !== CONFIRMATORY_EXPERIMENT_ID) problems.push("manifest experimentId differs from the registered confirmatory identity");
  if (!Array.isArray(manifest.inputs) || manifest.inputs.length !== expected.manifest.inputs.length) {
    problems.push("manifest input pin inventory is missing or malformed");
  } else {
    for (const [index, pin] of manifest.inputs.entries()) {
      if (!keysExactly(pin, INPUT_PIN_KEYS)) problems.push(`manifest input pin ${index} has foreign fields or missing fields`);
      if (!HEX64.test(pin.sha256 ?? "")) problems.push(`manifest input pin ${index} sha256 is malformed`);
    }
    if (!sameCanonical(manifest.inputs, expected.manifest.inputs)) problems.push("input digest mismatch: frame/plan/persona/model input pins differ from exact committed inputs");
  }
  if (!sameCanonical(manifest.personaRegistry, expected.manifest.personaRegistry)) problems.push("persona registry digest/status binding mismatch");
  if (!Array.isArray(manifest.models) || manifest.models.length !== CONFIRMATORY_MODEL_ORDER.length) {
    problems.push("manifest model inventory is missing or malformed");
  } else {
    for (const [index, model] of manifest.models.entries()) {
      if (!keysExactly(model, MODEL_KEYS)) problems.push(`manifest model ${index} has foreign fields or missing fields`);
    }
    if (!sameCanonical(manifest.models, expected.manifest.models)) problems.push("model digest mismatch: registered model artifact metadata differs");
  }
  if (!sameCanonical(manifest.design, expected.manifest.design)) problems.push("frame/plan digest, arm, replicate-set, seed-frame, or cell binding mismatch");
  if (!sameCanonical(manifest.ordering, expected.manifest.ordering)) problems.push("ordering violation: one-model-at-a-time or deterministic in-model order declaration differs");
  if (!sameCanonical(manifest.caps, expected.manifest.caps)) problems.push("cap violation or invalidation-semantics mismatch in manifest caps");
  if (!sameCanonical(manifest.nonceCustody, expected.manifest.nonceCustody)) problems.push("nonce custody declaration mismatch; row nonces must remain host-issued and unprecomputed");
  if (!sameCanonical(manifest.consistencyAndExternalPinStatus, expected.manifest.consistencyAndExternalPinStatus)) problems.push("self-consistency-vs-external-pin status mismatch; external pin must remain absent and unclaimed");
  if (!sameCanonical(manifest.prohibitions, expected.manifest.prohibitions)) problems.push("manifest prohibition inventory mismatch, including direct-runner prohibition");

  const caps = manifest.caps ?? {};
  if (caps.maxAcceptedProviderCallsPerRow !== MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW) problems.push("cap violation: max accepted provider calls per row is not exactly 6");
  if (caps.structuralRowsPerModel !== EXPECTED_ROWS_PER_MODEL) problems.push("planning arithmetic violation: rows per model is not exactly 1003");
  if (caps.structuralRowsAcrossModels !== EXPECTED_ROWS_ACROSS_MODELS) problems.push("planning arithmetic violation: rows across models is not exactly 2006");
  if (caps.maxAcceptedConfirmatoryCalls !== EXPECTED_MAX_ACCEPTED_CALLS) problems.push("cap violation: maximum accepted confirmatory calls is not exactly 12036");
  const design = manifest.design ?? {};
  if (design.confirmatoryCells !== EXPECTED_CONFIRMATORY_CELLS) problems.push("planning arithmetic violation: confirmatory cells are not exactly 59");
  if (design.replicateWeightedArmInstancesPerScene !== EXPECTED_ROWS_PER_SCENE || design.rowsPerScenePerModel !== EXPECTED_ROWS_PER_SCENE) problems.push("planning arithmetic violation: replicate-weighted arm instances per scene are not exactly 17");
  const ordering = manifest.ordering ?? {};
  if (ordering.oneModelAtATime !== true || ordering.concurrentModels !== false || ordering.crossModelInterleaving !== "prohibited") problems.push("ordering violation: one-model-at-a-time execution is not exact");
  if (JSON.stringify(ordering.modelOrder) !== JSON.stringify(CONFIRMATORY_MODEL_ORDER)) problems.push("ordering violation: model order differs from registered qwen15-then-llama1b order");
  const nonce = manifest.nonceCustody ?? {};
  if (nonce.precomputed !== false || nonce.rowsCarryNoNonce !== true) problems.push("nonce custody violation: row nonces appear precomputed or row-carried");
  const external = manifest.consistencyAndExternalPinStatus ?? {};
  if (external.externallyPinned !== false || external.externalTruthAsserted !== false) problems.push("external-pin status violation: plan must not claim external pinning or external truth");

  const rowsRef = manifest.artifactRefs?.rowsJsonl;
  if (!rowsRef || rowsRef.path !== `${PLAN_DIR_REL}/${ROWS_FILE}` || rowsRef.schemaVersion !== ROW_PLAN_SCHEMA_VERSION || rowsRef.kind !== ROW_PLAN_KIND || rowsRef.records !== EXPECTED_ROWS_ACROSS_MODELS) {
    problems.push("rows artifact reference is malformed or mixed schema versions");
  } else if (rowsRef.sha256 !== sha256Text(rowsText)) {
    problems.push("rows artifact digest mismatch: manifest does not pin the exact rows.v1.jsonl bytes");
  }
  const checks = Array.isArray(manifest.arithmeticChecks) ? manifest.arithmeticChecks : [];
  for (const [name, expectedValue] of [
    ["confirmatoryCells", EXPECTED_CONFIRMATORY_CELLS],
    ["replicateWeightedArmInstancesPerScene", EXPECTED_ROWS_PER_SCENE],
    ["rowsPerModel", EXPECTED_ROWS_PER_MODEL],
    ["rowsAcrossModels", EXPECTED_ROWS_ACROSS_MODELS],
    ["maxAcceptedConfirmatoryCalls", EXPECTED_MAX_ACCEPTED_CALLS],
  ]) {
    const check = checks.find((candidate) => candidate.name === name);
    if (!check || check.expected !== expectedValue || check.actual !== expectedValue || check.pass !== true) problems.push(`planning arithmetic check ${name} is absent, failing, or incorrect`);
  }
}

function forbiddenNonceKey(key) {
  const lower = key.toLowerCase();
  if (key === "nonceCustody" || key === "noncePresent") return false;
  return lower.includes("nonce") || lower.includes("capability");
}

function scanForbiddenNonceFields(value, path, problems) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) scanForbiddenNonceFields(item, `${path}[${index}]`, problems);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenNonceKey(key)) problems.push(`nonce custody violation: precomputed nonce/capability-like field ${path}.${key}`);
    scanForbiddenNonceFields(child, `${path}.${key}`, problems);
  }
}

function validateRows(rowsText, expected, problems) {
  const rows = parseRows(rowsText, problems);
  if (rows.length !== EXPECTED_ROWS_ACROSS_MODELS) problems.push(`missing rows or extra rows: row count is ${rows.length}, expected ${EXPECTED_ROWS_ACROSS_MODELS}`);
  const counts = new Map();
  for (const [index, row] of rows.entries()) {
    const label = `rows[${index}]`;
    scanForbiddenNonceFields(row, label, problems);
    if (!keysExactly(row, ROW_KEYS)) {
      problems.push(`${label}: foreign fields or missing fields in closed row schema`);
      continue;
    }
    if (row.schemaVersion !== ROW_PLAN_SCHEMA_VERSION || row.kind !== ROW_PLAN_KIND) problems.push(`${label}: mixed schema versions or wrong row kind`);
    if (!keysExactly(row.rowKey, ROW_KEY_FIELDS)) problems.push(`${label}: rowKey is not the exact closed six-field measurement key`);
    if (!keysExactly(row.runtimeDependency, DEPENDENCY_KEYS)) problems.push(`${label}: runtimeDependency has foreign fields or missing fields`);
    if (!keysExactly(row.nonceCustody, NONCE_CUSTODY_KEYS)) problems.push(`${label}: nonceCustody has foreign fields or missing fields`);
    if (row.rowKey?.experimentId === PILOT_EXPERIMENT_ID || row.experimentId === PILOT_EXPERIMENT_ID) problems.push(`${label}: pilot identity used in confirmatory mode`);
    if (row.rowKey?.experimentId !== CONFIRMATORY_EXPERIMENT_ID) problems.push(`${label}: row key experiment identity mismatch`);
    if (row.maxAcceptedProviderCalls !== MAX_ACCEPTED_PROVIDER_CALLS_PER_ROW) problems.push(`${label}: cap violation: per-row accepted-call cap is not exactly 6`);
    if (row.nonceCustody?.status !== "not-precomputed" || row.nonceCustody?.noncePresent !== false || row.nonceCustody?.issuer !== "host-kernel-at-row-open") problems.push(`${label}: nonce custody violation; host kernel must issue nonce at row open`);
    if (row.rowKey && keysExactly(row.rowKey, ROW_KEY_FIELDS)) {
      const recomputed = measurementRowId(row.rowKey);
      if (row.rowId !== recomputed) problems.push(`${label}: row key digest mismatch: rowId is not canonical measurement row id`);
      if (row.rowKey.arm !== row.arm || row.rowKey.sceneId !== row.sceneId || row.rowKey.replicate !== row.replicate || row.rowKey.modelId !== row.modelId || row.rowKey.seed !== row.seed) problems.push(`${label}: row key fields disagree with flattened row fields`);
    }
    if (!CONFIRMATORY_MODEL_ORDER.includes(row.modelKey)) problems.push(`${label}: unknown model key or ordering identity`);
    const expectedRow = expected.rows[index];
    if (expectedRow && (
      row.rowOrdinal !== expectedRow.rowOrdinal
      || row.modelOrdinal !== expectedRow.modelOrdinal
      || row.rowOrdinalWithinModel !== expectedRow.rowOrdinalWithinModel
      || row.modelKey !== expectedRow.modelKey
      || row.sceneId !== expectedRow.sceneId
      || row.replicate !== expectedRow.replicate
      || row.arm !== expectedRow.arm
      || row.armPosition !== expectedRow.armPosition
      || !sameCanonical(row.armOrder, expectedRow.armOrder)
    )) problems.push(`${label}: ordering violation: ordinal/model/scene/replicate/arm-position fields differ from deterministic plan`);
    counts.set(row.rowId, (counts.get(row.rowId) ?? 0) + 1);
  }
  for (const [rowId, count] of counts.entries()) if (count > 1) problems.push(`duplicate rows: rowId ${rowId} occurs ${count} times`);
  const actualIds = rows.map((row) => row.rowId);
  const actualSet = new Set(actualIds);
  for (const expectedRow of expected.rows) if (!actualSet.has(expectedRow.rowId)) problems.push(`missing rows: expected rowId ${expectedRow.rowId} is absent`);
  const expectedIds = expected.rows.map((row) => row.rowId);
  if (actualIds.length === expectedIds.length) {
    const firstMismatch = actualIds.findIndex((rowId, index) => rowId !== expectedIds[index]);
    if (firstMismatch >= 0) problems.push(`ordering violation: row at ordinal ${firstMismatch + 1} is not the deterministic one-model-at-a-time plan row`);
  } else {
    problems.push("ordering violation: row sequence length differs, so deterministic ordering cannot be established");
  }
  const firstModel = rows.slice(0, EXPECTED_ROWS_PER_MODEL).every((row) => row.modelKey === CONFIRMATORY_MODEL_ORDER[0]);
  const secondModel = rows.slice(EXPECTED_ROWS_PER_MODEL).every((row) => row.modelKey === CONFIRMATORY_MODEL_ORDER[1]);
  if (rows.length > 0 && (!firstModel || !secondModel)) problems.push("ordering violation: model execution blocks are interleaved or not qwen15-then-llama1b");
  const positionById = new Map(actualIds.map((rowId, index) => [rowId, index]));
  for (const [index, row] of rows.entries()) {
    if (row?.arm === "yoked-random") {
      const engine = rows.find((candidate, candidateIndex) => candidateIndex < index && candidate.arm === "engine" && candidate.sceneId === row.sceneId && candidate.replicate === row.replicate && candidate.modelId === row.modelId);
      if (!engine) problems.push(`rows[${index}]: ordering/dependency violation: paired engine row does not precede yoked-random`);
      else if (row.runtimeDependency?.pairedEngineRowId !== engine.rowId) problems.push(`rows[${index}]: yoked dependency mismatch: paired engine rowId is incorrect`);
      if (positionById.get(row.runtimeDependency?.pairedEngineRowId) === undefined) problems.push(`rows[${index}]: yoked dependency references a missing paired engine row`);
    } else if (row?.runtimeDependency?.type !== "none" || row.runtimeDependency?.pairedEngineRowId !== null || row.runtimeDependency?.deferredFields?.length !== 0) {
      problems.push(`rows[${index}]: runtime dependency mismatch for a non-yoked arm`);
    }
    if (row?.arm === "yoked-random" && (row.runtimeDependency?.type !== "paired-engine-consult-counts" || JSON.stringify(row.runtimeDependency?.deferredFields) !== JSON.stringify(["holderCalls", "speakerCalls"]))) {
      problems.push(`rows[${index}]: yoked runtime dependency does not defer exactly holder/speaker consult counts`);
    }
  }
}

function validateChecksums(checksumsText, manifestText, rowsText, problems) {
  const lines = checksumsText.split("\n").filter((line) => line.length > 0);
  if (!checksumsText.endsWith("\n") || checksumsText.endsWith("\n\n")) problems.push("checksum artifact final newline format mismatch");
  if (lines.length !== 2) problems.push("checksum artifact must contain exactly manifest.v1.json and rows.v1.jsonl");
  const expectedHashes = new Map([[MANIFEST_FILE, sha256Text(manifestText)], [ROWS_FILE, sha256Text(rowsText)]]);
  const seen = new Set();
  for (const line of lines) {
    if (!/^[0-9a-f]{64}  [A-Za-z0-9_.-]+$/.test(line)) {
      problems.push("checksum artifact contains a malformed line");
      continue;
    }
    const [hash, file] = line.split("  ");
    if (seen.has(file)) problems.push(`checksum artifact duplicates ${file}`);
    seen.add(file);
    if (!expectedHashes.has(file)) problems.push(`checksum artifact contains foreign field/path ${file}`);
    else if (expectedHashes.get(file) !== hash) problems.push(`artifact digest mismatch: checksum for ${file} does not match exact bytes`);
  }
  for (const file of [MANIFEST_FILE, ROWS_FILE]) if (!seen.has(file)) problems.push(`checksum artifact missing ${file}`);
  const paths = lines.map((line) => line.slice(66));
  if (JSON.stringify(paths) !== JSON.stringify([...paths].sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"))))) problems.push("checksum artifact is not in deterministic UTF-8-byte order");
  if (seen.has(CHECKSUMS_FILE)) problems.push("checksum artifact must not pin itself");
}

export function validateRowManifestArtifacts({ manifestText, rowsText, checksumsText, expected = compileHostExecutionPlan() }) {
  const problems = [];
  let manifest = null;
  try {
    manifest = parseStrictJson(manifestText, { label: "host execution manifest.v1.json" });
  } catch {
    problems.push("manifest.v1.json is malformed or contains duplicate keys");
  }
  if (manifest) validateManifest(manifest, expected, rowsText, problems);
  validateRows(rowsText, expected, problems);
  validateChecksums(checksumsText, manifestText, rowsText, problems);
  return { ok: problems.length === 0, problems };
}

export function checkCompiledHostPlan({ planDir = PLAN_DIR } = {}) {
  const namespace = validateExactNamespace(planDir, {
    files: [CHECKSUMS_FILE, MANIFEST_FILE, ROWS_FILE],
    directories: [],
    rejectHardLinks: true,
    label: "host execution plan exact namespace",
  });
  if (!namespace.ok) return { ok: false, problems: namespace.problems };
  const actual = {
    manifestText: readControlledUtf8(planDir, MANIFEST_FILE, { rejectHardLinks: true }),
    rowsText: readControlledUtf8(planDir, ROWS_FILE, { rejectHardLinks: true }),
    checksumsText: readControlledUtf8(planDir, CHECKSUMS_FILE, { rejectHardLinks: true }),
  };
  let expected;
  try {
    expected = compileHostExecutionPlan();
  } catch {
    return { ok: false, problems: ["host plan compiler inputs are absent, invalid, or outside the controlled boundary"] };
  }
  const validation = validateRowManifestArtifacts({ ...actual, expected });
  const problems = [...validation.problems];
  if (actual.manifestText !== expected.manifestText) problems.push("manifest.v1.json does not byte-match deterministic compiler output");
  if (actual.rowsText !== expected.rowsText) problems.push("rows.v1.jsonl does not byte-match deterministic compiler output");
  if (actual.checksumsText !== expected.checksumsText) problems.push("SHA256SUMS does not byte-match deterministic compiler output");
  return { ok: problems.length === 0, problems };
}

if (isDirectExecution(import.meta.url)) {
  const result = checkCompiledHostPlan();
  if (!result.ok) {
    console.error(`[host-row-manifest] FAIL — ${result.problems.length} structural problem(s):`);
    for (const problem of result.problems.slice(0, 50)) console.error(`  ${problem}`);
    if (result.problems.length > 50) console.error(`  ... ${result.problems.length - 50} additional problem(s) omitted`);
    process.exit(1);
  }
  console.log("[host-row-manifest] PASS — exact closed schemas, input/model/persona digests, 59-cell/17-arm-instance/1003-row/2006-row/12036-call arithmetic, deterministic ordering, caps, yoked dependencies, nonce custody, and no-external-pin status hold. Machinery only.");
}
