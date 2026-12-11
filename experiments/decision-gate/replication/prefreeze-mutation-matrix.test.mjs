import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { replicationOrder } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { PILOT_ARTIFACT_CLASS, PILOT_EXPERIMENT_ID, PILOT_JOURNAL_KIND, PILOT_MODEL_ORDER } from "./pilot-operational.mjs";
import { registeredPilotMeasurementConfig } from "./pilot-config.mjs";
import { pinPilotArtifacts } from "./pin-pilot-artifacts.mjs";
import {
  canonicalOperationalSummaryText,
  PILOT_PINNED_FILES,
  recomputeOperationalSummary,
  validateClosedPilotRows,
  validateSealedPilotQuarantine,
} from "./pilot-evidence-validation.mjs";
import { measurementRowId, sha256Canonical, sha256Text, validateLiveEvidence } from "../../measurement-runtime/envelope.mjs";
import { readControlledRegularFile, sha256ControlledRegularFile, validateExactNamespace, writeExclusiveControlledFile } from "./evidence-kernel.mjs";
import { freezeDependencyClosure, validateDraftWriterPreconditions, validateFinalWriterPreconditions, verifyExactLocalFreezeClosure, verifyFreezeManifestText } from "./check-replication.mjs";
import { validateLivePreExecutionBoundary } from "./run-replication.mjs";
import { EXTERNAL_FREEZE_PROOF_OWNER_DECISION_PATH } from "./external-freeze-proof.mjs";
import { canonicalIsoChronologyValid, isCanonicalIsoTimestamp, parseStrictJson } from "../../measurement-runtime/strict-json.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const MODELS = JSON.parse(readFileSync(join(ROOT, "scripts/repro/models.json"), "utf8"));
const SENTINEL = "SENTINEL-9f3a-never-print-me";

function mkfifo(path) {
  const result = spawnSync("mkfifo", [path]);
  if (result.status !== 0) throw new Error("mkfifo fixture creation failed");
}

function iso(seconds) {
  return new Date(Date.UTC(2027, 0, 1, 0, 0, seconds)).toISOString();
}

function pilotRoles() {
  const [, , holder, speaker] = /^hold_([^_]+)_([^_]+)_([^_]+)$/.exec(REGISTERED_FRAME.pilotCellExcluded);
  return { holder, speaker };
}

function makeEnvelope(modelKey) {
  const model = MODELS[modelKey];
  return {
    schemaVersion: 1,
    kind: "perfectman-live-measurement-envelope",
    envelopeId: `11111111-2222-4333-8444-${modelKey === "qwen15" ? "555555555555" : "666666666666"}`,
    experimentId: PILOT_EXPERIMENT_ID,
    createdAt: "2027-01-01T00:00:00.000Z",
    timestampAuthority: "self_asserted_not_external",
    externalTimestamping: false,
    externalTimestampingClaim: false,
    repository: { commit: "f".repeat(40), worktreeClean: true, worktreeStatusLines: [] },
    configPath: null,
    configSha256: sha256Canonical(registeredPilotMeasurementConfig(modelKey)),
    inputs: [
      { path: "experiments/decision-gate/replication/plan-replication.json", sha256: sha256ControlledRegularFile(ROOT, "experiments/decision-gate/replication/plan-replication.json"), role: "pilot-design" },
      { path: "experiments/decision-gate/replication/results/frame.json", sha256: sha256ControlledRegularFile(ROOT, "experiments/decision-gate/replication/results/frame.json"), role: "pilot-frame-exclusion" },
      { path: "provenance/persona-scenario-manifest.json", sha256: sha256ControlledRegularFile(ROOT, "provenance/persona-scenario-manifest.json"), role: "persona-provenance-registration" },
    ],
    runtime: { python: "synthetic-fixture" },
    servers: [{
      serverInstanceId: `server-${modelKey}-synthetic`,
      endpoint: { host: "127.0.0.1", port: 19999, baseUrl: "http://127.0.0.1:19999/v1", class: "loopback" },
      modelArtifact: {
        servedModelId: model.modelId,
        sha256: model.sha256,
        bytes: model.bytes,
        repository: model.repo,
        revision: model.revision,
        file: model.file,
      },
      serverScript: { path: "experiments/measurement-runtime/serve_llama_v2.py", sha256: "0".repeat(64) },
      process: { pid: 0, command: ["synthetic-fixture"], nice: 10 },
      runtime: { llamaCppPython: "synthetic-fixture" },
      serverConfig: { threads: 1, nCtx: 4096, contexts: 2 },
    }],
    binding: {
      rowIdFormat: "row-[32 lowercase hex chars of canonical row-key sha256]",
      callIdFormat: "<rowId>/call/<ordinal>",
      rowSessionRequired: true,
      requestMeasurementRequired: true,
      timestampLinkageUsed: false,
    },
  };
}

function makeCall(envelope, binding, ordinal, completion = "{}") {
  const measurement = {
    envelopeId: binding.envelopeId,
    rowId: binding.rowId,
    serverInstanceId: binding.serverInstanceId,
    sourceCommit: binding.sourceCommit,
    configSha256: binding.configSha256,
    modelSha256: binding.modelSha256,
  };
  const request = {
    model: binding.servedModelId,
    messages: [{ role: "user", content: "synthetic operational fixture prompt" }],
    max_tokens: 1,
    temperature: 0,
    measurement,
  };
  return {
    kind: "perfectman-live-call-v2",
    schemaVersion: 2,
    ts: ordinal,
    timestampAuthority: "self_asserted_not_external",
    rowId: binding.rowId,
    callOrdinal: ordinal,
    callId: `${binding.rowId}/call/${ordinal}`,
    envelopeId: binding.envelopeId,
    serverInstanceId: binding.serverInstanceId,
    sourceCommit: binding.sourceCommit,
    configSha256: binding.configSha256,
    modelSha256: binding.modelSha256,
    model: binding.servedModelId,
    gguf_sha256: binding.modelSha256,
    llama_cpp_python: "synthetic-fixture",
    threads: 1,
    wall_s: 0,
    cpu_s: 0.1,
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    finish_reason: "stop",
    loadavg_1m: 0,
    request,
    requestCanonicalSha256: sha256Canonical(request),
    completion,
    completionSha256: sha256Text(completion),
  };
}

function makeModelBundle(modelKey) {
  const envelope = makeEnvelope(modelKey);
  const server = envelope.servers[0];
  const scene = REGISTERED_FRAME.pilotCellExcluded;
  const roles = pilotRoles();
  const order = replicationOrder(REGISTERED_PLAN.arms, scene, 0);
  const seed = hashedSeed(scene, 0);
  const countByArm = {
    engine: [1, 1],
    "yoked-random": [1, 1],
    "always-act": [3, 3],
    "always-act-blind": [3, 3],
    "always-act-state-blind": [3, 3],
    "coin-act": [1, 1],
    "never-act": [0, 0],
  };
  const rows = [];
  const calls = [];
  const sessions = [];
  const journal = [];
  for (const [position, arm] of order.entries()) {
    const [holderCalls, speakerCalls] = countByArm[arm];
    const accepted = holderCalls + speakerCalls;
    const rowId = measurementRowId({ experimentId: PILOT_EXPERIMENT_ID, arm, sceneId: scene, replicate: 0, modelId: server.modelArtifact.servedModelId, seed });
    const binding = {
      schemaVersion: 1,
      kind: "perfectman-live-row-binding-v1",
      envelopeId: envelope.envelopeId,
      rowId,
      serverInstanceId: server.serverInstanceId,
      sourceCommit: envelope.repository.commit,
      worktreeClean: true,
      configSha256: envelope.configSha256,
      modelSha256: server.modelArtifact.sha256,
      servedModelId: server.modelArtifact.servedModelId,
      callIdFormat: "<rowId>/call/<ordinal>",
      timestampLinkageUsed: false,
      expectedCallCount: accepted,
    };
    rows.push({
      schemaVersion: 1,
      artifactClass: PILOT_ARTIFACT_CLASS,
      experimentId: PILOT_EXPERIMENT_ID,
      arm,
      id: scene,
      scene,
      rep: 0,
      seed,
      mode: "live",
      model: server.modelArtifact.servedModelId,
      pulses: 3,
      armPosition: position,
      armOrder: order,
      startedAt: iso(position * 2),
      finishedAt: iso(position * 2 + 1),
      holder: roles.holder,
      speaker: roles.speaker,
      holderCalls,
      speakerCalls,
      providerWireCallCount: accepted,
      acceptedProviderCallCount: accepted,
      harnessCpuSeconds: 0.1,
      operational: { committedSpeechEvents: 0, contentlessCommittedSpeechEvents: 0 },
      provenanceBlockedCount: 0,
      measurement: binding,
      outcomeFieldsPersisted: false,
      analysisPermitted: false,
    });
    const journalBase = { kind: PILOT_JOURNAL_KIND, rowId, arm, scene, rep: 0, model: server.modelArtifact.servedModelId };
    for (const state of ["opened", "scenario-complete", "close-accepted", "row-committed"]) journal.push({ ...journalBase, state });
    const sessionBase = {
      kind: "perfectman-live-row-session-v2",
      rowId,
      ts: 0,
      envelopeId: envelope.envelopeId,
      serverInstanceId: server.serverInstanceId,
      sourceCommit: envelope.repository.commit,
      configSha256: envelope.configSha256,
      modelSha256: server.modelArtifact.sha256,
    };
    sessions.push({ ...sessionBase, event: "open" }, { ...sessionBase, event: "close", expectedCallCount: accepted, actualCallCount: accepted });
    for (let ordinal = 1; ordinal <= accepted; ordinal++) calls.push(makeCall(envelope, binding, ordinal));
  }
  return { envelope, rows, calls, sessions, journal };
}

function writeJsonl(path, records) {
  writeFileSync(path, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
}

export function makeSyntheticSealedFixture() {
  const dir = mkdtempSync(join(tmpdir(), "pm-exp5-sealed-fixture-"));
  const pilot = join(dir, "pilot");
  mkdirSync(pilot);
  writeFileSync(join(pilot, "mock-consults.json"), readControlledRegularFile(ROOT, "experiments/decision-gate/replication/pilot/mock-consults.json"));
  const models = {};
  for (const modelKey of PILOT_MODEL_ORDER) {
    const bundle = makeModelBundle(modelKey);
    const modelDir = join(pilot, `pilot-live-${modelKey}`);
    mkdirSync(modelDir);
    writeJsonl(join(modelDir, "rows.jsonl"), bundle.rows);
    writeJsonl(join(modelDir, "row-journal.jsonl"), bundle.journal);
    writeJsonl(join(modelDir, `calls-${modelKey}.jsonl`), bundle.calls);
    writeJsonl(join(modelDir, `sessions-${modelKey}.jsonl`), bundle.sessions);
    writeFileSync(join(modelDir, `server-${modelKey}.log`), "synthetic opaque server custody bytes\n");
    writeFileSync(join(modelDir, "runtime.txt"), "synthetic opaque runtime custody bytes\n");
    writeFileSync(join(modelDir, "live-envelope.json"), JSON.stringify(bundle.envelope, null, 1) + "\n");
    writeFileSync(join(modelDir, "shared-host-preflight.json"), JSON.stringify({ ok: true }, null, 1) + "\n");
    models[modelKey] = bundle;
    assert.deepEqual(validateLiveEvidence(bundle), [], `${modelKey} synthetic fixture binding oracle failed`);
    assert.deepEqual(validateClosedPilotRows(bundle.rows, modelKey, ROOT), [], `${modelKey} synthetic fixture closed rows failed`);
  }
  writeFileSync(join(pilot, "operational-summary.json"), canonicalOperationalSummaryText(recomputeOperationalSummary(models)));
  pinPilotArtifacts(pilot);
  return { dir, pilot, models };
}

function cloneFixture() {
  const base = makeSyntheticSealedFixture();
  const copy = mkdtempSync(join(tmpdir(), "pm-exp5-mutation-case-"));
  cpSync(base.pilot, join(copy, "pilot"), { recursive: true });
  rmSync(base.dir, { recursive: true, force: true });
  return { dir: copy, pilot: join(copy, "pilot") };
}

function assertInvalid(pilot, label) {
  const result = validateSealedPilotQuarantine(pilot, { repoRoot: ROOT });
  assert.equal(result.ok, false, `${label} unexpectedly passed: ${result.problems.join("; ")}`);
  return result;
}

function repin(pilot) {
  // Adversarial fixture writer: correct pins over intentionally invalid bytes.
  // Production pinning is stricter and validates payloads before hashing.
  rmSync(join(pilot, "SHA256SUMS"), { force: true });
  const lines = PILOT_PINNED_FILES.map((rel) => `${sha256ControlledRegularFile(pilot, rel, { rejectHardLinks: true })}  ${rel}`);
  writeFileSync(join(pilot, "SHA256SUMS"), lines.join("\n") + "\n");
}

function rowsPath(pilot, model = "qwen15") {
  return join(pilot, `pilot-live-${model}/rows.jsonl`);
}

function readRows(pilot, model = "qwen15") {
  return readFileSync(rowsPath(pilot, model), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

function writeRows(pilot, rows, model = "qwen15") {
  writeJsonl(rowsPath(pilot, model), rows);
  repin(pilot);
}

test("synthetic control bundle is internally consistent machinery-only evidence shape", () => {
  const fixture = makeSyntheticSealedFixture();
  const result = validateSealedPilotQuarantine(fixture.pilot, { repoRoot: ROOT });
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  rmSync(fixture.dir, { recursive: true, force: true });
});

test("filesystem/type mutation matrix fails closed without blocking or reading nonregular entries", async () => {
  const cases = [];
  const add = (id, mutate) => cases.push({ id, mutate });
  add("FS1 required artifact absent", (pilot) => rmSync(rowsPath(pilot)));
  add("FS2 extra regular file", (pilot) => writeFileSync(join(pilot, "extra.json"), "{}"));
  add("FS3 extra symlink in pilot root", (pilot) => symlinkSync(rowsPath(pilot), join(pilot, "extra-link.json")));
  add("FS4 nested symlink", (pilot) => symlinkSync(rowsPath(pilot), join(pilot, "pilot-live-qwen15/nested-link.json")));
  add("FS6 required artifact symlink to identical content", (pilot) => {
    const target = join(dirname(rowsPath(pilot)), "outside-rows-copy.jsonl");
    cpSync(rowsPath(pilot), target);
    rmSync(rowsPath(pilot));
    symlinkSync(target, rowsPath(pilot));
  });
  add("FS7 dangling symlink", (pilot) => symlinkSync(join(pilot, "missing-target"), join(pilot, "dangling.json")));
  add("FS8 FIFO at mock census", (pilot) => { rmSync(join(pilot, "mock-consults.json")); mkfifo(join(pilot, "mock-consults.json")); });
  add("FS9 FIFO at rows", (pilot) => { rmSync(rowsPath(pilot)); mkfifo(rowsPath(pilot)); });
  add("FS11 directory at required file path", (pilot) => { rmSync(rowsPath(pilot)); mkdirSync(rowsPath(pilot)); });
  add("FS12 unexpected empty directory", (pilot) => mkdirSync(join(pilot, "empty-dir")));
  add("FS13 unexpected nonempty directory", (pilot) => { mkdirSync(join(pilot, "nonempty")); writeFileSync(join(pilot, "nonempty/x"), "x"); });
  add("FS15 hard-linked quarantined file", (pilot) => {
    const target = join(tmpdir(), `hardlink-source-${process.pid}-${Math.random()}.jsonl`);
    cpSync(rowsPath(pilot), target);
    rmSync(rowsPath(pilot));
    linkSync(target, rowsPath(pilot));
  });
  add("FS16 unreadable regular file", (pilot) => chmodSync(rowsPath(pilot), 0o000));
  for (const { id, mutate } of cases) {
    const fixture = cloneFixture();
    mutate(fixture.pilot);
    const started = performance.now();
    const result = assertInvalid(fixture.pilot, id);
    assert.ok(performance.now() - started < 1000, `${id} blocked instead of failing closed`);
    assert.ok(!result.problems.join("\n").includes(SENTINEL), `${id} leaked sentinel/content bytes`);
    try { chmodSync(rowsPath(fixture.pilot), 0o644); } catch { /* absent/mutated paths need no cleanup chmod */ }
    rmSync(fixture.dir, { recursive: true, force: true });
  }

  const socketFixture = cloneFixture();
  const socketPath = join(socketFixture.pilot, "socket-entry");
  const server = createServer();
  await new Promise((resolve) => server.listen(socketPath, resolve));
  assertInvalid(socketFixture.pilot, "FS10 unix socket entry");
  await new Promise((resolve) => server.close(resolve));
  rmSync(socketFixture.dir, { recursive: true, force: true });

  const rootFixture = cloneFixture();
  const real = join(rootFixture.dir, "real-pilot");
  cpSync(rootFixture.pilot, real, { recursive: true });
  rmSync(rootFixture.pilot, { recursive: true, force: true });
  symlinkSync(real, rootFixture.pilot, "dir");
  const rootResult = validateSealedPilotQuarantine(rootFixture.pilot, { repoRoot: ROOT });
  assert.equal(rootResult.ok, false, "FS14 symlinked pilot root passed");
  rmSync(rootFixture.dir, { recursive: true, force: true });

  const resultsFixture = mkdtempSync(join(tmpdir(), "pm-exp5-results-types-"));
  writeFileSync(join(resultsFixture, "frame.json"), "{}");
  writeFileSync(join(resultsFixture, "power.json"), "{}");
  symlinkSync("/tmp/outcome-shaped-target", join(resultsFixture, "rows-evil.jsonl"));
  const exact = validateExactNamespace(resultsFixture, { files: ["frame.json", "power.json"], directories: [], label: "results exact prefreeze namespace" });
  assert.equal(exact.ok, false, "FS5 outcome-shaped symlink passed results exact namespace");
  rmSync(resultsFixture, { recursive: true, force: true });
});

test("row/schema mutation matrix rejects count, shape, identity, ordering, and consistency mutations", () => {
  const mutations = [
    ["RS1 zero-byte rows", (rows) => rows.slice(0, 0), true],
    ["RS2 six rows", (rows) => rows.slice(0, 6)],
    ["RS2 eight rows", (rows) => [...rows, rows[0]]],
    ["RS3 marker-only row", (rows) => [{ artifactClass: rows[0].artifactClass, outcomeFieldsPersisted: false, analysisPermitted: false }]],
    ["RS5 top-level unknown key", (rows) => rows.map((row, i) => i === 0 ? { ...row, unregisteredPayload: {} } : row)],
    ["RS6 nested unknown key", (rows) => rows.map((row, i) => i === 0 ? { ...row, operational: { ...row.operational, unregisteredPayload: 1 } } : row)],
    ["RS7 nested prohibited key", (rows) => rows.map((row, i) => i === 0 ? { ...row, operational: { ...row.operational, holderSpeech: 1 } } : row)],
    ["RS8 missing required key", (rows) => rows.map((row, i) => { if (i !== 0) return row; const copy = { ...row }; delete copy.seed; return copy; })],
    ["RS9 wrong scalar type", (rows) => rows.map((row, i) => i === 0 ? { ...row, rep: "0" } : row)],
    ["RS10 wrong scene", (rows) => rows.map((row, i) => i === 0 ? { ...row, scene: "wrong", id: "wrong" } : row)],
    ["RS10 wrong replicate", (rows) => rows.map((row, i) => i === 0 ? { ...row, rep: 1 } : row)],
    ["RS10 wrong model", (rows) => rows.map((row, i) => i === 0 ? { ...row, model: "wrong-model" } : row)],
    ["RS10 wrong experiment id", (rows) => rows.map((row, i) => i === 0 ? { ...row, experimentId: "wrong-experiment" } : row)],
    ["RS10 wrong mode", (rows) => rows.map((row, i) => i === 0 ? { ...row, mode: "mock" } : row)],
    ["RS10 wrong artifact class", (rows) => rows.map((row, i) => i === 0 ? { ...row, artifactClass: "wrong-class" } : row)],
    ["RS11 duplicate arm", (rows) => rows.map((row, i) => i === 1 ? { ...row, arm: rows[0].arm } : row)],
    ["RS12 wrong deterministic arm order", (rows) => rows.map((row) => ({ ...row, armOrder: [...row.armOrder].reverse() }))],
    ["RS12 wrong arm position", (rows) => rows.map((row, i) => i === 0 ? { ...row, armPosition: (row.armPosition + 1) % 7 } : row)],
    ["RS13 duplicated row id", (rows) => rows.map((row, i) => i === 1 ? { ...row, measurement: { ...row.measurement, rowId: rows[0].measurement.rowId } } : row)],
    ["RS14 yoked counts differ", (rows) => rows.map((row) => row.arm === "yoked-random" ? { ...row, holderCalls: row.holderCalls + 1, providerWireCallCount: row.providerWireCallCount + 1, acceptedProviderCallCount: row.acceptedProviderCallCount + 1 } : row)],
    ["RS15 provenance blocked nonzero", (rows) => rows.map((row, i) => i === 0 ? { ...row, provenanceBlockedCount: 1 } : row)],
  ];
  for (const [id, mutate, zeroByte] of mutations) {
    const fixture = cloneFixture();
    if (zeroByte) writeFileSync(rowsPath(fixture.pilot), "");
    else writeRows(fixture.pilot, mutate(readRows(fixture.pilot)));
    repin(fixture.pilot);
    assertInvalid(fixture.pilot, id);
    rmSync(fixture.dir, { recursive: true, force: true });
  }
  const malformed = cloneFixture();
  writeFileSync(rowsPath(malformed.pilot), "{not-json}\n");
  repin(malformed.pilot);
  assertInvalid(malformed.pilot, "RS4 malformed JSONL");
  rmSync(malformed.dir, { recursive: true, force: true });
});

test("strict evidence JSON rejects duplicate keys at root and nested operational, measurement, and provenance objects", () => {
  for (const text of [
    "{\"a\":1,\"a\":2}",
    "{\"operational\":{\"committedSpeechEvents\":0,\"committedSpeechEvents\":1}}",
    "{\"measurement\":{\"rowId\":\"x\",\"rowId\":\"y\"}}",
    "{\"provenance\":{\"blocked\":false,\"blocked\":true}}",
    "{\"outer\":[{\"provenance\":{\"blocked\":false,\"blocked\":true}}]}",
    "{\"\\u0061\":1,\"a\":2}",
    "{\"__proto__\":{\"polluted\":false},\"__proto__\":{\"polluted\":true}}",
  ]) {
    assert.throws(() => parseStrictJson(text), /duplicate object key/, `duplicate-key parser probe passed: ${text}`);
  }
  assert.deepEqual(parseStrictJson("{\"outer\":[{\"a\":1}]}", { label: "control" }), { outer: [{ a: 1 }] });
  const protoControl = parseStrictJson("{\"__proto__\":{\"polluted\":false}}", { label: "control" });
  assert.equal(Object.hasOwn(protoControl, "__proto__"), true, "__proto__ key was not preserved as an own property");
  assert.equal({}.polluted, undefined, "__proto__ parser control polluted the object prototype");

  const mutateRawFirstRow = (pilot, mutate) => {
    const path = rowsPath(pilot);
    const lines = readFileSync(path, "utf8").trim().split("\n");
    lines[0] = mutate(lines[0]);
    writeFileSync(path, `${lines.join("\n")}\n`);
    repin(pilot);
  };
  const rootDuplicate = cloneFixture();
  mutateRawFirstRow(rootDuplicate.pilot, (line) => line.replace("{\"schemaVersion\":1,", "{\"schemaVersion\":1,\"schemaVersion\":1,"));
  assertInvalid(rootDuplicate.pilot, "JSON1 duplicate root key");
  rmSync(rootDuplicate.dir, { recursive: true, force: true });

  const operationalDuplicate = cloneFixture();
  const validOperational = "\"operational\":{\"committedSpeechEvents\":0,\"contentlessCommittedSpeechEvents\":0}";
  mutateRawFirstRow(operationalDuplicate.pilot, (line) => line.replace(validOperational, `"operational":{"holderSpeech":1},${validOperational}`));
  const operationalResult = assertInvalid(operationalDuplicate.pilot, "JSON2 losing duplicate operational object hiding prohibited key");
  assert.ok(!operationalResult.problems.join("\n").includes("holderSpeech\":1"), "JSON2 leaked raw duplicate content");
  rmSync(operationalDuplicate.dir, { recursive: true, force: true });

  const measurementDuplicate = cloneFixture();
  mutateRawFirstRow(measurementDuplicate.pilot, (line) => line.replace("\"measurement\":{\"schemaVersion\":1,", "\"measurement\":{\"schemaVersion\":1,\"schemaVersion\":1,"));
  assertInvalid(measurementDuplicate.pilot, "JSON3 duplicate nested measurement key");
  rmSync(measurementDuplicate.dir, { recursive: true, force: true });
});

test("canonical ISO timestamp boundary matrix accepts exact UTC instants and rejects host-permissive or invalid forms", () => {
  assert.equal(isCanonicalIsoTimestamp("2027-01-01T00:00:00.000Z"), true);
  assert.equal(isCanonicalIsoTimestamp("2028-02-29T23:59:59.999Z"), true);
  for (const invalid of [
    "01/01/2027 00:00:00",
    "2027-01-01T00:00:00Z",
    "2027-01-01T00:00:00.000+00:00",
    "2027-02-29T00:00:00.000Z",
    "2027-01-01 00:00:00.000Z",
    "2027-13-01T00:00:00.000Z",
    "2027-01-01T24:00:00.000Z",
  ]) assert.equal(isCanonicalIsoTimestamp(invalid), false, `noncanonical timestamp accepted: ${invalid}`);
  assert.equal(canonicalIsoChronologyValid("2027-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z"), true);
  assert.equal(canonicalIsoChronologyValid("2027-01-01T00:00:00.001Z", "2027-01-01T00:00:00.000Z"), false);

  const timestampCases = [
    ["TS1 host Date.parse slash form", "01/01/2027 00:00:00", "01/01/2027 00:00:01"],
    ["TS2 missing milliseconds", "2027-01-01T00:00:00Z", "2027-01-01T00:00:01Z"],
    ["TS3 numeric offset instead of Z", "2027-01-01T00:00:00.000+00:00", "2027-01-01T00:00:01.000+00:00"],
    ["TS4 impossible calendar date", "2027-02-29T00:00:00.000Z", "2027-02-29T00:00:01.000Z"],
    ["TS5 reversed canonical instants", "2027-01-01T00:00:01.000Z", "2027-01-01T00:00:00.000Z"],
  ];
  for (const [id, startedAt, finishedAt] of timestampCases) {
    const fixture = cloneFixture();
    const rows = readRows(fixture.pilot);
    rows[0] = { ...rows[0], startedAt, finishedAt };
    writeRows(fixture.pilot, rows);
    repin(fixture.pilot);
    assertInvalid(fixture.pilot, id);
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("cross-artifact mutation matrix rejects journal/session/call/binding/summary/pin inconsistency and never leaks sentinel payloads", () => {
  const mutateAndCheck = (id, mutate) => {
    const fixture = cloneFixture();
    mutate(fixture.pilot);
    const result = assertInvalid(fixture.pilot, id);
    assert.ok(!result.problems.join("\n").includes(SENTINEL), `${id} leaked sentinel`);
    rmSync(fixture.dir, { recursive: true, force: true });
  };
  mutateAndCheck("CA1 missing journal state", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/row-journal.jsonl");
    writeJsonl(path, readFileSync(path, "utf8").trim().split("\n").map(JSON.parse).slice(1));
    repin(pilot);
  });
  mutateAndCheck("CA1 invalidated journal state", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/row-journal.jsonl");
    const entries = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    entries[0].state = "invalidated";
    writeJsonl(path, entries);
    repin(pilot);
  });
  mutateAndCheck("CA2 orphan call", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/calls-qwen15.jsonl");
    const calls = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    calls.push({ ...calls[0], rowId: `row-${"0".repeat(32)}`, callId: `row-${"0".repeat(32)}/call/1` });
    writeJsonl(path, calls);
    repin(pilot);
  });
  mutateAndCheck("CA1 reordered journal state", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/row-journal.jsonl");
    const entries = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    [entries[0], entries[1]] = [entries[1], entries[0]];
    writeJsonl(path, entries);
    repin(pilot);
  });
  mutateAndCheck("CA1 extra journal state", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/row-journal.jsonl");
    const entries = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    entries.splice(4, 0, entries[3]);
    writeJsonl(path, entries);
    repin(pilot);
  });
  mutateAndCheck("CA2 orphan session", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/sessions-qwen15.jsonl");
    const sessions = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    sessions.push({ ...sessions[0], rowId: `row-${"0".repeat(32)}` });
    writeJsonl(path, sessions);
    repin(pilot);
  });
  mutateAndCheck("CA3 missing session close", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/sessions-qwen15.jsonl");
    writeJsonl(path, readFileSync(path, "utf8").trim().split("\n").map(JSON.parse).filter((x) => x.event !== "close").concat([]));
    repin(pilot);
  });
  mutateAndCheck("CA3 missing session open", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/sessions-qwen15.jsonl");
    writeJsonl(path, readFileSync(path, "utf8").trim().split("\n").map(JSON.parse).filter((x) => x.event !== "open"));
    repin(pilot);
  });
  mutateAndCheck("CA4 call-record count mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/calls-qwen15.jsonl");
    writeJsonl(path, readFileSync(path, "utf8").trim().split("\n").map(JSON.parse).slice(1));
    repin(pilot);
  });
  mutateAndCheck("CA4 provider wire count mismatch", (pilot) => {
    const rows = readRows(pilot);
    rows[0] = { ...rows[0], providerWireCallCount: rows[0].providerWireCallCount + 1 };
    writeRows(pilot, rows);
    repin(pilot);
  });
  mutateAndCheck("CA4 close count mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/sessions-qwen15.jsonl");
    const sessions = readFileSync(path, "utf8").trim().split("\n").map(JSON.parse);
    const close = sessions.find((x) => x.event === "close");
    close.actualCallCount += 1;
    writeJsonl(path, sessions);
    repin(pilot);
  });
  mutateAndCheck("CA5 envelope binding mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/live-envelope.json");
    const envelope = JSON.parse(readFileSync(path, "utf8"));
    envelope.envelopeId = "11111111-2222-4333-8444-777777777777";
    writeFileSync(path, JSON.stringify(envelope, null, 1) + "\n");
    repin(pilot);
  });
  mutateAndCheck("CA5 envelope config mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/live-envelope.json");
    const envelope = JSON.parse(readFileSync(path, "utf8"));
    envelope.configSha256 = "0".repeat(64);
    writeFileSync(path, JSON.stringify(envelope, null, 1) + "\n");
    repin(pilot);
  });
  mutateAndCheck("CA5 server binding mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/live-envelope.json");
    const envelope = JSON.parse(readFileSync(path, "utf8"));
    envelope.servers[0].serverInstanceId = "wrong-server";
    writeFileSync(path, JSON.stringify(envelope, null, 1) + "\n");
    repin(pilot);
  });
  mutateAndCheck("CA5 model hash mismatch", (pilot) => {
    const path = join(pilot, "pilot-live-qwen15/live-envelope.json");
    const envelope = JSON.parse(readFileSync(path, "utf8"));
    envelope.servers[0].modelArtifact.sha256 = "1".repeat(64);
    writeFileSync(path, JSON.stringify(envelope, null, 1) + "\n");
    repin(pilot);
  });
  mutateAndCheck("CA6 edited self-asserted summary", (pilot) => {
    const path = join(pilot, "operational-summary.json");
    const summary = JSON.parse(readFileSync(path, "utf8"));
    summary.models.qwen15.rows.completed = 7;
    summary.models.qwen15.cost.serverCpuSeconds += 1;
    writeFileSync(path, JSON.stringify(summary, null, 1) + "\n");
    repin(pilot);
  });
  mutateAndCheck("CA7 raw artifact edited after pinning", (pilot) => {
    writeFileSync(join(pilot, "pilot-live-qwen15/runtime.txt"), "mutated opaque custody bytes\n");
  });
  mutateAndCheck("CA8 malformed pin line", (pilot) => {
    writeFileSync(join(pilot, "SHA256SUMS"), `not-a-pin\n${readFileSync(join(pilot, "SHA256SUMS"), "utf8")}`);
  });
  mutateAndCheck("CA8 missing pin line", (pilot) => {
    const lines = readFileSync(join(pilot, "SHA256SUMS"), "utf8").trim().split("\n");
    writeFileSync(join(pilot, "SHA256SUMS"), `${lines.slice(1).join("\n")}\n`);
  });
  mutateAndCheck("CA8 extra pin line", (pilot) => {
    const text = readFileSync(join(pilot, "SHA256SUMS"), "utf8");
    const first = text.trim().split("\n")[0];
    writeFileSync(join(pilot, "SHA256SUMS"), `${text}${first}\n`);
  });
  mutateAndCheck("CA8 reordered pin lines", (pilot) => {
    const lines = readFileSync(join(pilot, "SHA256SUMS"), "utf8").trim().split("\n");
    writeFileSync(join(pilot, "SHA256SUMS"), `${lines.reverse().join("\n")}\n`);
  });
  mutateAndCheck("CA9 incomplete llama bundle", (pilot) => {
    writeFileSync(join(pilot, "pilot-live-llama1b/rows.jsonl"), "");
    repin(pilot);
  });

  const sentinelFixture = cloneFixture();
  const callsPath = join(sentinelFixture.pilot, "pilot-live-qwen15/calls-qwen15.jsonl");
  const calls = readFileSync(callsPath, "utf8").trim().split("\n").map(JSON.parse);
  calls[0].completion = JSON.stringify({ synthetic: SENTINEL });
  calls[0].completionSha256 = sha256Text(calls[0].completion);
  writeJsonl(callsPath, calls);
  repin(sentinelFixture.pilot);
  const sentinelResult = validateSealedPilotQuarantine(sentinelFixture.pilot, { repoRoot: ROOT });
  assert.ok(!sentinelResult.problems.join("\n").includes(SENTINEL), "CA10 sentinel payload leaked");
  rmSync(sentinelFixture.dir, { recursive: true, force: true });
});

function makeDependencyFixture() {
  const root = mkdtempSync(join(tmpdir(), "pm-exp5-closure-fixture-"));
  const specPath = join(ROOT, "experiments/decision-gate/replication/freeze-closure-spec.json");
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  mkdirSync(join(root, "experiments/decision-gate/replication"), { recursive: true });
  cpSync(specPath, join(root, "experiments/decision-gate/replication/freeze-closure-spec.json"));
  for (const rel of [...spec.explicitFiles, "experiments/decision-gate/replication/DRAFT-PRE-REGISTRATION.md"]) {
    if (rel === "experiments/decision-gate/replication/freeze-closure-spec.json") continue;
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), `synthetic ${rel}\n`);
  }
  for (const rootRel of spec.recursiveRoots) {
    mkdirSync(join(root, rootRel), { recursive: true });
    writeFileSync(join(root, rootRel, "synthetic.txt"), "synthetic recursive bytes\n");
  }
  return { root, spec };
}

test("dependency/writer mutation matrix rejects symlink omission, missing inputs, empty directories, nondeterminism, and overwrite", () => {
  const control = makeDependencyFixture();
  const closure = freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: control.root });
  assert.ok(closure.files.includes("packages/shared/src/synthetic.txt"));
  assert.ok(closure.files.includes("experiments/decision-gate/replication/freeze-closure-spec.json"));

  const missing = makeDependencyFixture();
  rmSync(join(missing.root, "package.json"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: missing.root }), /incomplete|non-regular/, "DW3 missing explicit dependency passed");

  const symlinkFile = makeDependencyFixture();
  rmSync(join(symlinkFile.root, "packages/shared/src/synthetic.txt"));
  symlinkSync(join(symlinkFile.root, "package.json"), join(symlinkFile.root, "packages/shared/src/synthetic.txt"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: symlinkFile.root }), /symlink|type-invalid/, "DW1 symlinked dependency file was omitted or accepted");

  const symlinkDir = makeDependencyFixture();
  rmSync(join(symlinkDir.root, "packages/shared/src"), { recursive: true, force: true });
  symlinkSync(join(symlinkDir.root, "packages/eval/src"), join(symlinkDir.root, "packages/shared/src"), "dir");
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: symlinkDir.root }), /symlink|type-invalid|root-not-real-directory/, "DW2 symlinked dependency directory passed");

  const parentSymlink = makeDependencyFixture();
  const outside = mkdtempSync(join(tmpdir(), "pm-exp5-outside-examples-"));
  mkdirSync(join(outside, "simulations/live-quickstart"), { recursive: true });
  writeFileSync(join(outside, "simulations/live-quickstart/outside.txt"), "outside mutable bytes\n");
  rmSync(join(parentSymlink.root, "examples"), { recursive: true, force: true });
  symlinkSync(outside, join(parentSymlink.root, "examples"), "dir");
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: parentSymlink.root }), /symlinked parent|outside the controlled root|type-invalid/, "DW14 exact examples parent-symlink probe admitted outside content");
  rmSync(parentSymlink.root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });

  const hardlinked = makeDependencyFixture();
  linkSync(join(hardlinked.root, "packages/shared/src/synthetic.txt"), join(hardlinked.root, "packages/shared/src/hardlinked.txt"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: hardlinked.root }), /hard-linked|type-invalid/, "DW15 hard-linked recursive dependency passed");
  rmSync(hardlinked.root, { recursive: true, force: true });

  const unreadable = makeDependencyFixture();
  chmodSync(join(unreadable.root, "packages/shared/src/synthetic.txt"), 0o000);
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: unreadable.root }), /unreadable|type-invalid/, "DW16 unreadable recursive dependency passed");
  chmodSync(join(unreadable.root, "packages/shared/src/synthetic.txt"), 0o644);
  rmSync(unreadable.root, { recursive: true, force: true });

  const fifoDependency = makeDependencyFixture();
  mkfifo(join(fifoDependency.root, "packages/shared/src/blocking fifo"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: fifoDependency.root }), /fifo|type-invalid/, "DW17 recursive dependency FIFO passed or blocked");
  rmSync(fifoDependency.root, { recursive: true, force: true });

  const emptyDir = makeDependencyFixture();
  mkdirSync(join(emptyDir.root, "packages/shared/src/empty"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: emptyDir.root }), /empty directory/, "DW4 empty dependency directory passed");

  const emptyRoot = makeDependencyFixture();
  rmSync(join(emptyRoot.root, "packages/shared/src/synthetic.txt"));
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: emptyRoot.root }), /empty directory/, "DW4 empty recursive dependency root passed");

  const duplicateSpec = makeDependencyFixture();
  const specFile = join(duplicateSpec.root, "experiments/decision-gate/replication/freeze-closure-spec.json");
  const duplicate = JSON.parse(readFileSync(specFile, "utf8"));
  duplicate.explicitFiles.push("package.json");
  writeFileSync(specFile, JSON.stringify(duplicate, null, 1) + "\n");
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: duplicateSpec.root }), /duplicate path/, "DW11 duplicate dependency path passed");

  const duplicateRootSpec = makeDependencyFixture();
  const rootSpecFile = join(duplicateRootSpec.root, "experiments/decision-gate/replication/freeze-closure-spec.json");
  const duplicateRoot = JSON.parse(readFileSync(rootSpecFile, "utf8"));
  duplicateRoot.recursiveRoots.push("packages/shared/src");
  writeFileSync(rootSpecFile, JSON.stringify(duplicateRoot, null, 1) + "\n");
  assert.throws(() => freezeDependencyClosure({ protocolFile: "DRAFT-PRE-REGISTRATION.md", repoRoot: duplicateRootSpec.root }), /duplicate recursive root|duplicate path/, "DW18 duplicate recursive dependency root passed");
  rmSync(duplicateRootSpec.root, { recursive: true, force: true });

  const invalidPin = cloneFixture();
  const invalidRows = readRows(invalidPin.pilot);
  invalidRows[0] = { ...invalidRows[0], unregisteredPayload: {} };
  writeRows(invalidPin.pilot, invalidRows);
  rmSync(join(invalidPin.pilot, "SHA256SUMS"), { force: true });
  assert.throws(() => pinPilotArtifacts(invalidPin.pilot), /cannot pin invalid pilot evidence/, "DW13 production pinner hashed/schema-invalid payload before validation");
  assert.equal(existsSync(join(invalidPin.pilot, "SHA256SUMS")), false, "DW13 failed pinner created a partial pin");
  rmSync(invalidPin.dir, { recursive: true, force: true });

  const writeRoot = mkdtempSync(join(tmpdir(), "pm-exp5-exclusive-write-"));
  writeExclusiveControlledFile(writeRoot, "out.txt", "first");
  const before = readFileSync(join(writeRoot, "out.txt"), "utf8");
  assert.throws(() => writeExclusiveControlledFile(writeRoot, "out.txt", "second"), /refusing to overwrite/, "DW7/DW8 second writer overwrote output");
  assert.equal(readFileSync(join(writeRoot, "out.txt"), "utf8"), before);

  for (const fixture of [control, missing, symlinkFile, symlinkDir, emptyDir, emptyRoot, duplicateSpec]) rmSync(fixture.root, { recursive: true, force: true });
  rmSync(writeRoot, { recursive: true, force: true });
});


test("canonical writer validation matrix leaves no output after invalid operational inputs", () => {
  const valid = cloneFixture();
  const validOut = join(valid.dir, "canonical-operational-summary.json");
  const validRun = spawnSync(process.execPath, [
    join(HERE, "summarize-pilot-operational.mjs"),
    "--model", `qwen15=${join(valid.pilot, "pilot-live-qwen15")}`,
    "--out", validOut,
  ], { encoding: "utf8" });
  assert.equal(validRun.status, 0, validRun.stderr);
  assert.equal(existsSync(validOut), true, "valid summarizer control did not create its output");
  rmSync(valid.dir, { recursive: true, force: true });

  const invalid = cloneFixture();
  const rows = readRows(invalid.pilot);
  rows[0] = { ...rows[0], unregisteredPayload: {} };
  writeRows(invalid.pilot, rows);
  const invalidOut = join(invalid.dir, "operational-summary.json");
  const invalidRun = spawnSync(process.execPath, [
    join(HERE, "summarize-pilot-operational.mjs"),
    "--model", `qwen15=${join(invalid.pilot, "pilot-live-qwen15")}`,
    "--out", invalidOut,
  ], { encoding: "utf8" });
  assert.notEqual(invalidRun.status, 0, "W1 invalid summarizer input exited zero");
  assert.equal(existsSync(invalidOut), false, "W1 invalid summarizer left a canonical/partial output");
  assert.match(invalidRun.stderr, /not written|validation failure/i);
  rmSync(invalid.dir, { recursive: true, force: true });

  const capsInvalid = cloneFixture();
  const capRows = readRows(capsInvalid.pilot);
  capRows[0] = { ...capRows[0], unregisteredPayload: {} };
  writeRows(capsInvalid.pilot, capRows);
  repin(capsInvalid.pilot);
  const capsOut = join(capsInvalid.dir, "confirmatory-caps.json");
  const capsRun = spawnSync(process.execPath, [
    join(HERE, "compute-confirmatory-caps.mjs"),
    "--operational-summary", join(capsInvalid.pilot, "operational-summary.json"),
    "--out", capsOut,
  ], { encoding: "utf8" });
  assert.notEqual(capsRun.status, 0, "W2 invalid cap input exited zero");
  assert.equal(existsSync(capsOut), false, "W2 invalid cap writer left a canonical/partial output");
  rmSync(capsInvalid.dir, { recursive: true, force: true });
});

function makeWriterPreconditionFixture() {
  const fixture = cloneFixture();
  const root = mkdtempSync(join(tmpdir(), "pm-exp5-writer-root-"));
  const replicationDir = join(root, "experiments/decision-gate/replication");
  mkdirSync(replicationDir, { recursive: true });
  cpSync(fixture.pilot, join(replicationDir, "pilot"), { recursive: true });
  for (const rel of [
    "experiments/decision-gate/replication/plan-replication.json",
    "experiments/decision-gate/replication/results/frame.json",
    "experiments/decision-gate/replication/results/power.json",
    "provenance/persona-scenario-manifest.json",
    "scripts/repro/models.json",
  ]) {
    mkdirSync(join(root, dirname(rel)), { recursive: true });
    writeFileSync(join(root, rel), readControlledRegularFile(ROOT, rel));
  }
  writeFileSync(join(replicationDir, "DRAFT-PRE-REGISTRATION.md"), "DRAFT — unfrozen — not evidence — not authorization\n\nExact stop and cap semantics\n");
  rmSync(fixture.dir, { recursive: true, force: true });
  return { root, repoRoot: root, replicationDir };
}

function validProofInput() {
  return {
    schemaVersion: 1,
    kind: "perfectman-exp5-external-freeze-proof-input",
    artifactClass: "custody_input_not_self_asserted_external_truth",
    proofSubject: {
      repository: "caiotheodoro/perfectman",
      protocolTag: "prereg-exp5",
      freezeCommitSha1: "a".repeat(40),
      annotatedTagObjectSha1: "b".repeat(40),
      issueCommentUrl: "https://github.com/caiotheodoro/perfectman/issues/282#issuecomment-1234567890",
      issueCommentObservedAt: "2027-01-01T00:00:00.000Z",
      issueCommentContainsFreezeCommitSha1: true,
      ownerAuthorizationDecisionPath: EXTERNAL_FREEZE_PROOF_OWNER_DECISION_PATH,
    },
    custody: {
      suppliedBy: "maintainer-controlled-out-of-band-channel",
      localVerificationLimitation: "schema-and-custody-input-only-external-truth-not-established",
    },
  };
}

function makeRunnerGateFixture() {
  const root = mkdtempSync(join(tmpdir(), "pm-exp5-runner-gate-"));
  const repo = join(root, "repo");
  const copyRel = (rel) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    cpSync(join(ROOT, rel), join(repo, rel));
  };
  // Copy only machinery and registered-design inputs needed by module imports.
  // In particular this fixture must not copy historical measurement-outcome
  // artifacts merely because they live elsewhere under experiments/decision-gate.
  const replicationSource = join(ROOT, "experiments/decision-gate/replication");
  for (const name of readdirSync(replicationSource)) {
    if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) copyRel(`experiments/decision-gate/replication/${name}`);
  }
  for (const rel of [
    "experiments/decision-gate/replication/freeze-closure-spec.json",
    "experiments/decision-gate/replication/plan-replication.json",
    "experiments/decision-gate/replication/results/frame.json",
    "experiments/decision-gate/analyze.mjs",
    "experiments/decision-gate/arms.mjs",
    "experiments/decision-gate/hold/arms-hold.mjs",
    "experiments/decision-gate/sampled/analyze-sampled.mjs",
    "experiments/decision-gate/sampled/arms-sampled.mjs",
    "experiments/decision-gate/sampled/registered-inputs.mjs",
    "experiments/decision-gate/sampled/plan-live.json",
    "experiments/decision-gate/sampled/results/selection.json",
    "experiments/measurement-runtime/envelope.mjs",
    "experiments/measurement-runtime/strict-json.mjs",
  ]) copyRel(rel);
  mkdirSync(join(repo, "packages/shared"), { recursive: true });
  cpSync(join(ROOT, "packages/shared/dist"), join(repo, "packages/shared/dist"), { recursive: true });
  const replicationDir = join(repo, "experiments/decision-gate/replication");
  const spec = parseStrictJson(readFileSync(join(replicationDir, "freeze-closure-spec.json"), "utf8"), { label: "runner fixture closure spec" });
  for (const rel of spec.explicitFiles) {
    const target = join(repo, rel);
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `synthetic closure placeholder for ${rel}\n`);
    }
  }
  for (const rootRel of spec.recursiveRoots) {
    const target = join(repo, rootRel);
    mkdirSync(target, { recursive: true });
    if (!existsSync(join(target, "synthetic.txt"))) writeFileSync(join(target, "synthetic.txt"), "synthetic recursive dependency bytes\n");
  }
  writeFileSync(join(replicationDir, "PRE-REGISTRATION.md"), "synthetic final protocol fixture — not authorization\n");
  const closure = freezeDependencyClosure({ protocolFile: "PRE-REGISTRATION.md", repoRoot: repo, validate: true });
  const manifest = `${closure.files.map((rel) => `${sha256ControlledRegularFile(repo, rel, { rejectHardLinks: true })}  ${rel}`).join("\n")}\n`;
  writeFileSync(join(replicationDir, "FROZEN.sha256"), manifest);
  const verification = verifyExactLocalFreezeClosure({ replicationDir, repoRoot: repo });
  assert.deepEqual(verification.problems, [], "runner-gate local freeze fixture is not exactly valid");
  const proofPath = join(root, "proof-input.json");
  writeFileSync(proofPath, JSON.stringify(validProofInput(), null, 1) + "\n");
  assert.equal(validateLivePreExecutionBoundary({ replicationDir, repoRoot: repo, externalFreezeProofPath: proofPath }), true, "runner-gate proof/local control did not pass");
  return { root, repo, replicationDir, proofPath, manifest, proofText: readFileSync(proofPath, "utf8") };
}

function runnerProbe(fixture, label, { proofText = fixture.proofText } = {}) {
  const outDir = join(fixture.root, `${label}-out`);
  const proofPath = join(fixture.root, `${label}-proof.json`);
  writeFileSync(proofPath, proofText);
  const args = [
    join(fixture.replicationDir, "run-replication.mjs"),
    "--mode", "live",
    "--base-url", "http://127.0.0.1:9/v1",
    "--model", "synthetic-model",
    "--out", join(outDir, "rows.jsonl"),
    "--calls", join(outDir, "calls.jsonl"),
    "--cpu-budget", "0",
    "--envelope", join(fixture.root, "unused-envelope.json"),
    "--server-instance-id", "synthetic-server",
    "--journal", join(outDir, "rows.journal.jsonl"),
    "--sessions", join(outDir, "sessions.jsonl"),
    "--open-row-url", "http://127.0.0.1:9/measurement/rows/open",
    "--close-row-url", "http://127.0.0.1:9/measurement/rows/close",
    "--external-freeze-proof", proofPath,
  ];
  return { args, outDir, proofPath, run: () => spawnSync(process.execPath, args, { encoding: "utf8" }) };
}

test("confirmatory live pre-execution gate rejects malformed or missing freeze/proof before output-dir creation", () => {
  const fixture = makeRunnerGateFixture();
  const frozenPath = join(fixture.replicationDir, "FROZEN.sha256");
  const cases = [];

  for (const [label, malformed] of [
    ["leading blank line", `\n${fixture.manifest}`],
    ["internal blank line", fixture.manifest.replace("\n", "\n\n")],
    ["missing final newline", fixture.manifest.replace(/\n$/, "")],
  ]) {
    writeFileSync(frozenPath, malformed);
    assert.equal(verifyExactLocalFreezeClosure({ replicationDir: fixture.replicationDir, repoRoot: fixture.repo }).ok, false, `freeze manifest accepted with ${label}`);
  }
  writeFileSync(frozenPath, fixture.manifest);

  writeFileSync(frozenPath, "dummy local bytes not a valid manifest\n");
  const g1 = runnerProbe(fixture, "g1");
  cases.push(["G1 malformed local freeze", { probe: g1.run(), outDir: g1.outDir }]);
  writeFileSync(frozenPath, fixture.manifest);

  rmSync(frozenPath);
  const g2 = runnerProbe(fixture, "g2");
  cases.push(["G2 missing local freeze", { probe: g2.run(), outDir: g2.outDir }]);
  writeFileSync(frozenPath, fixture.manifest);

  const g3 = runnerProbe(fixture, "g3", { proofText: "{\"schemaVersion\":1,\"schemaVersion\":1}\n" });
  cases.push(["G3 malformed duplicate-key external-proof input", { probe: g3.run(), outDir: g3.outDir }]);

  const g4 = runnerProbe(fixture, "g4");
  rmSync(g4.proofPath);
  cases.push(["G4 missing external-proof input", { probe: g4.run(), outDir: g4.outDir }]);

  const g5 = runnerProbe(fixture, "g5", { proofText: JSON.stringify({ ...validProofInput(), artifactClass: "self_asserted_external_truth" }, null, 1) + "\n" });
  cases.push(["G5 self-asserted external-truth proof input", { probe: g5.run(), outDir: g5.outDir }]);

  for (const [label, { probe, outDir }] of cases) {
    assert.notEqual(probe.status, 0, `${label} crossed the live gate`);
    assert.equal(existsSync(outDir), false, `${label} created an output directory before validation`);
    assert.doesNotMatch(probe.stdout + probe.stderr, /rows written/, `${label} reached row production/counting`);
  }
  rmSync(fixture.root, { recursive: true, force: true });
});

test("writer-ordering negative controls: deterministic mutation, incomplete dry-run, final markers, bare summary, overwrite, and post-freeze mutation", () => {
  const control = makeWriterPreconditionFixture();
  assert.deepEqual(validateDraftWriterPreconditions(control), [], "writer precondition control fixture is not consistent");

  const mutated = makeWriterPreconditionFixture();
  const framePath = join(mutated.root, "experiments/decision-gate/replication/results/frame.json");
  writeFileSync(framePath, `${readFileSync(framePath, "utf8")} `);
  assert.ok(validateDraftWriterPreconditions(mutated).length > 0, "DW5 deterministic-input mutation reached writer preconditions");
  assert.equal(existsSync(join(mutated.replicationDir, "FROZEN.draft.sha256")), false, "DW5 created a draft freeze artifact");

  const finalMarker = makeWriterPreconditionFixture();
  writeFileSync(join(finalMarker.replicationDir, "PRE-REGISTRATION.md"), "DRAFT — unfrozen — not authorization\n");
  assert.ok(validateFinalWriterPreconditions(finalMarker).some((problem) => problem.includes("unfrozen/draft")), "DW9 final protocol marker passed final validation");

  const bare = makeWriterPreconditionFixture();
  rmSync(join(bare.replicationDir, "pilot"), { recursive: true, force: true });
  mkdirSync(join(bare.replicationDir, "pilot"));
  writeFileSync(join(bare.replicationDir, "pilot/operational-summary.json"), "{}\n");
  assert.ok(validateDraftWriterPreconditions(bare).length > 0, "DW10 fabricated bare summary passed writer validation");

  const dry = spawnSync(process.execPath, [join(HERE, "check-replication.mjs"), "--dry-run-frozen"], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(dry.status, 0, "DW6 dry-run succeeded with incomplete real inputs");
  assert.equal(existsSync(join(HERE, "FROZEN.draft.sha256")), false, "DW6 dry-run wrote a draft freeze artifact");
  assert.equal(existsSync(join(HERE, "FROZEN.sha256")), false, "DW6 dry-run wrote a final freeze artifact");

  const post = mkdtempSync(join(tmpdir(), "pm-exp5-postfreeze-manifest-"));
  writeFileSync(join(post, "input.txt"), "frozen-bytes\n");
  const digest = sha256ControlledRegularFile(post, "input.txt");
  const manifest = `${digest}  input.txt\n`;
  assert.deepEqual(verifyFreezeManifestText(manifest, { repoRoot: post }).problems, []);
  writeFileSync(join(post, "input.txt"), "mutated-bytes\n");
  assert.ok(verifyFreezeManifestText(manifest, { repoRoot: post }).problems.some((problem) => problem.includes("byte mismatch")), "DW12 post-freeze mutation was not reported as mismatch/deviation");
  assert.equal(readFileSync(join(post, "input.txt"), "utf8"), "mutated-bytes\n", "DW12 checker repaired or rewrote mutated input");

  for (const fixture of [control, mutated, finalMarker, bare]) rmSync(fixture.root, { recursive: true, force: true });
  rmSync(post, { recursive: true, force: true });
});
