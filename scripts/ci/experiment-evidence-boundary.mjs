#!/usr/bin/env node
/**
 * Raw experiment-call evidence boundary check.
 *
 * This is an inventory and byte-pin cross-check only. It never parses prompt
 * or completion JSONL records, never calls a model, and does not create the
 * reviewer-attested authorization that the boundary records as absent.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const BOUNDARY_PATH = "provenance/experiment-evidence-boundary.json";
const EXPECTED_ID = "experiment-raw-call-evidence-boundary-v1";
const EXPECTED_BOUNDARY = {
  localAuditAndFrozenReanalysis: true,
  modelInput: false,
  providerEgress: false,
  wholesaleRedistribution: false,
  newUnregisteredMeasurementUse: false,
};

const problems = [];
const fail = (message) => problems.push(message);
const check = (condition, message) => { if (!condition) fail(message); };
const sha256File = (path) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");

function gitFiles() {
  const result = spawnSync(
    "git",
    ["-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard"],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((path) => existsSync(join(ROOT, path)))
    .sort();
}

function isRawCallArtifact(path) {
  const normalized = path.replaceAll("\\", "/");
  const base = posix.basename(normalized);
  if (!normalized.startsWith("experiments/decision-gate/")) return false;
  if (!base.includes("calls") || !base.endsWith(".jsonl")) return false;
  return normalized.includes("/results/") || normalized.startsWith("experiments/decision-gate/sampled/pilot/") || normalized.startsWith("experiments/decision-gate/replication/pilot/");
}

function readBoundary() {
  try {
    return parseStrictJson(readFileSync(join(ROOT, BOUNDARY_PATH), "utf8"), { label: BOUNDARY_PATH });
  } catch (error) {
    fail(`${BOUNDARY_PATH}: unreadable or invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    return undefined;
  }
}

function validateHeader(boundary) {
  check(boundary?.schemaVersion === 1, `${BOUNDARY_PATH}: schemaVersion must be 1`);
  check(boundary?.id === EXPECTED_ID, `${BOUNDARY_PATH}: id must be ${EXPECTED_ID}`);
  check(boundary?.selfDeclared === true, `${BOUNDARY_PATH}: selfDeclared must be true`);
  check(boundary?.independentlyVerified === false, `${BOUNDARY_PATH}: independentlyVerified must remain false`);
  check(
    boundary?.reviewerAttestedAuthorization === "absent",
    `${BOUNDARY_PATH}: reviewerAttestedAuthorization must remain "absent"; positive authorization needs a separately reviewed schema`,
  );
  for (const [key, expected] of Object.entries(EXPECTED_BOUNDARY)) {
    check(boundary?.boundary?.[key] === expected, `${BOUNDARY_PATH}: boundary.${key} must be ${expected}`);
  }
}

function validateEntryShape(entry, index) {
  const label = `${BOUNDARY_PATH}: artifacts[${index}]`;
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    fail(`${label}: must be an object`);
    return false;
  }
  for (const key of ["path", "artifactRole", "personaLineage", "checksumFile", "checksumEntry"]) {
    check(typeof entry[key] === "string" && entry[key].trim() !== "", `${label}.${key}: must be a non-empty string`);
  }
  check(entry.artifactRole === "raw_call_log", `${label}.artifactRole: must be raw_call_log`);
  check(entry.personaLineage === "canonical_unknown_consent_unresolved", `${label}.personaLineage: must record unresolved canonical lineage`);
  check(!("sha256" in entry) && !("digest" in entry), `${label}: must not duplicate digest bytes already pinned by SHA256SUMS`);
  return typeof entry.path === "string" && typeof entry.checksumFile === "string" && typeof entry.checksumEntry === "string";
}

function checksumPins(checksumFile) {
  let text;
  try {
    text = readFileSync(join(ROOT, checksumFile), "utf8");
  } catch (error) {
    fail(`${checksumFile}: unreadable existing checksum pin file (${error instanceof Error ? error.message : String(error)})`);
    return new Map();
  }
  const pins = new Map();
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!match) {
      fail(`${checksumFile}: malformed SHA256SUMS line ${JSON.stringify(line)}`);
      continue;
    }
    const [, pinned, entry] = match;
    if (pins.has(entry)) fail(`${checksumFile}: duplicate checksum entry ${entry}`);
    pins.set(entry, pinned);
  }
  return pins;
}

function validateCoverage(entries) {
  const paths = entries.map((entry) => entry.path);
  const duplicate = paths.filter((path, index) => paths.indexOf(path) !== index);
  check(duplicate.length === 0, `${BOUNDARY_PATH}: duplicate artifact path(s): ${[...new Set(duplicate)].join(", ")}`);
  const sorted = [...paths].sort();
  check(paths.join("\n") === sorted.join("\n"), `${BOUNDARY_PATH}: artifacts must be sorted by path`);

  const discovered = gitFiles().filter(isRawCallArtifact);
  const listed = new Set(paths);
  const found = new Set(discovered);
  const unlisted = discovered.filter((path) => !listed.has(path));
  const absent = paths.filter((path) => !found.has(path));
  check(unlisted.length === 0, `${BOUNDARY_PATH}: discovered raw call artifact(s) missing from boundary: ${unlisted.join(", ")}`);
  check(absent.length === 0, `${BOUNDARY_PATH}: boundary path(s) not present as discovered raw call artifacts: ${absent.join(", ")}`);
  return unlisted.length === 0 && absent.length === 0;
}

function validateChecksums(entries) {
  const pinsByFile = new Map();
  for (const [index, entry] of entries.entries()) {
    const label = `${BOUNDARY_PATH}: artifacts[${index}] (${entry.path})`;
    const checksumDir = posix.dirname(entry.checksumFile);
    check(
      posix.join(checksumDir, entry.checksumEntry) === entry.path,
      `${label}: checksumFile/checksumEntry does not resolve to the artifact path`,
    );
    if (!pinsByFile.has(entry.checksumFile)) pinsByFile.set(entry.checksumFile, checksumPins(entry.checksumFile));
    const pins = pinsByFile.get(entry.checksumFile);
    const pinned = pins.get(entry.checksumEntry);
    if (pinned === undefined) {
      fail(`${label}: no existing checksum pin ${entry.checksumEntry} in ${entry.checksumFile}`);
      continue;
    }
    let actual;
    try {
      actual = sha256File(entry.path);
    } catch (error) {
      fail(`${label}: artifact bytes unreadable (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    check(actual === pinned, `${label}: sha256 ${actual} does not match existing pin ${pinned}`);
  }
}

function validateFutureEntries(boundary) {
  const future = boundary?.futureArtifacts ?? [];
  check(Array.isArray(future), `${BOUNDARY_PATH}: futureArtifacts must be an array when present`);
  if (!Array.isArray(future)) return;
  const paths = future.map((entry) => entry?.path);
  check(paths.join("\n") === [...paths].sort().join("\n"), `${BOUNDARY_PATH}: futureArtifacts must be sorted by path`);
  for (const [index, entry] of future.entries()) {
    const label = `${BOUNDARY_PATH}: futureArtifacts[${index}]`;
    for (const key of ["path", "artifactRole", "personaLineage", "measurementPhase", "checksumFile", "checksumEntry"]) {
      check(typeof entry?.[key] === "string" && entry[key].trim() !== "", `${label}.${key}: must be a non-empty string`);
    }
    check(entry?.artifactRole === "raw_call_log", `${label}.artifactRole: must be raw_call_log`);
    check(entry?.personaLineage === "registered_clean_room_synthetic_self_declared", `${label}.personaLineage: must identify the self-declared clean-room replication lineage`);
    check(entry?.providerEgress === false && entry?.wholesaleRedistribution === false && entry?.newUnregisteredMeasurementUse === false, `${label}: future raw-call entry must prohibit egress, redistribution, and new unregistered measurement use`);
    check(entry?.selfDeclared === true && entry?.independentlyVerified === false, `${label}: future raw-call entry must remain self-declared and not independently verified`);
    check(entry?.path?.startsWith("experiments/decision-gate/replication/"), `${label}.path: future entries in this schema are replication pilot/results paths only`);
  }
}

const boundary = readBoundary();
if (boundary !== undefined) {
  validateHeader(boundary);
  check(Array.isArray(boundary.artifacts), `${BOUNDARY_PATH}: artifacts must be an array`);
  const rawEntries = Array.isArray(boundary.artifacts) ? boundary.artifacts : [];
  const entries = rawEntries.filter((entry, index) => validateEntryShape(entry, index));
  if (entries.length === rawEntries.length) {
    validateCoverage(entries);
    validateChecksums(entries);
  }
  validateFutureEntries(boundary);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`experiment evidence boundary ok: ${boundary.artifacts.length} raw call artifacts pinned by existing SHA256SUMS files`);
