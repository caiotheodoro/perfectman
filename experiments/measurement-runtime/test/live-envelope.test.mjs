import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  createStartupEnvelope,
  measurementRowId,
  measurementRowIdentity,
  finalizeMeasurementBinding,
  measurementRequestFields,
  openMeasurementRow,
  closeMeasurementRow,
  readJsonLines,
  sha256Canonical,
  validateLiveEvidence,
} from "../envelope.mjs";
import { createFixtureBindingServer } from "../fixture-server.mjs";
import { waitReady, withServers } from "../../../scripts/repro/live.mjs";

const FIXTURE = new URL("../fixtures/valid/", import.meta.url).pathname;
const readJson = (name) => JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
const readJsonl = (name) => readFileSync(join(FIXTURE, name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

function validBundle() {
  return {
    envelope: readJson("envelope.json"),
    rows: readJsonl("rows.jsonl"),
    calls: readJsonl("calls.jsonl"),
    sessions: readJsonl("sessions.jsonl"),
  };
}


test("machine schema declares envelope, exact row binding, call, and session contracts", () => {
  const schema = JSON.parse(readFileSync(new URL("../envelope.schema.json", import.meta.url), "utf8"));
  assert.equal(schema.properties.kind.const, "perfectman-live-measurement-envelope");
  assert.equal(schema.properties.repository.properties.worktreeClean.const, true);
  assert.equal(schema.$defs.rowBinding.additionalProperties, false);
  assert.equal(schema.$defs.call.properties.kind.const, "perfectman-live-call-v2");
  assert.equal(schema.$defs.session.properties.event.enum.join(","), "open,close");
});

test("valid synthetic fixture passes exact envelope, row, call, and session validation", () => {
  assert.deepEqual(validateLiveEvidence(validBundle()), []);
});

test("wall-clock fields are evidence metadata, not row/call linkage", () => {
  const bundle = validBundle();
  bundle.calls[0].ts = 999999999;
  bundle.sessions[0].ts = 1;
  assert.deepEqual(validateLiveEvidence(bundle), []);
});

test("missing exact calls refuse the bundle", () => {
  const bundle = validBundle();
  bundle.calls = bundle.calls.filter((call) => !(call.rowId === bundle.rows[0].measurement.rowId && call.callOrdinal === 2));
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("missing exact call ordinal(s) 2")), problems.join("\n"));
});

test("extra exact calls refuse the bundle", () => {
  const bundle = validBundle();
  const rowId = bundle.rows[1].measurement.rowId;
  const first = bundle.calls.find((call) => call.rowId === rowId);
  bundle.calls.push({ ...first, callOrdinal: 2, callId: `${rowId}/call/2` });
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("extra exact call ordinal(s) 2")), problems.join("\n"));
});

test("malformed request measurement binding refuses the bundle", () => {
  const bundle = validBundle();
  bundle.calls[0].request.measurement.rowId = "row-00000000000000000000000000000000";
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("request.measurement.rowId")), problems.join("\n"));
});

test("call id must exactly encode row id and ordinal", () => {
  const bundle = validBundle();
  bundle.calls[0].callId = `${bundle.calls[0].rowId}/call/99`;
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("callId does not exactly encode rowId and ordinal")), problems.join("\n"));
});

test("canonical request hash tampering refuses the bundle", () => {
  const bundle = validBundle();
  bundle.calls[0].request.max_tokens = 2;
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("request canonical sha256 mismatch")), problems.join("\n"));
});


test("CI checker exits nonzero for missing, malformed, and extra exact calls", () => {
  const bundle = validBundle();
  const variants = {
    missing: bundle.calls.filter((call) => !(call.rowId === bundle.rows[0].measurement.rowId && call.callOrdinal === 2)),
    malformed: bundle.calls.map((call, index) => index === 0 ? { ...call, request: { ...call.request, measurement: { ...call.request.measurement, rowId: "row-00000000000000000000000000000000" } } } : call),
    extra: [...bundle.calls, { ...bundle.calls[2], callOrdinal: 2, callId: `${bundle.rows[1].measurement.rowId}/call/2` }],
  };
  for (const [name, calls] of Object.entries(variants)) {
    const tmp = mkdtempSync(join(tmpdir(), `pm-live-ci-${name}-`));
    for (const artifact of ["envelope.json", "rows.jsonl", "sessions.jsonl"]) {
      writeFileSync(join(tmp, artifact), readFileSync(join(FIXTURE, artifact)));
    }
    writeFileSync(join(tmp, "calls.jsonl"), `${calls.map((call) => JSON.stringify(call)).join("\n")}\n`);
    const result = spawnSync(process.execPath, [
      "scripts/ci/check-live-envelope.mjs",
      "--envelope", join(tmp, "envelope.json"),
      "--rows", join(tmp, "rows.jsonl"),
      "--calls", join(tmp, "calls.jsonl"),
      "--sessions", join(tmp, "sessions.jsonl"),
    ], { cwd: new URL("../../../", import.meta.url).pathname, encoding: "utf8" });
    assert.notEqual(result.status, 0, `${name} unexpectedly passed: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /live evidence envelope invalid/);
  }
});


test("row id must be the canonical digest of the exact row key", () => {
  const bundle = validBundle();
  bundle.rows[0].rep = 1;
  const problems = validateLiveEvidence(bundle);
  assert.ok(problems.some((problem) => problem.includes("rowId is not the canonical digest")), problems.join("\n"));
});

test("measurement row ids are deterministic and change with the exact row key", () => {
  const key = { experimentId: "e", arm: "engine", sceneId: "s", replicate: 0, modelId: "m", seed: 7 };
  const id = measurementRowId(key);
  assert.equal(id, measurementRowId({ ...key }));
  assert.notEqual(id, measurementRowId({ ...key, replicate: 1 }));
  assert.match(id, /^row-[0-9a-f]{32}$/);
});

function gitImplFactory(statusStdout = "") {
  return (_command, args) => {
    if (args.includes("rev-parse")) return { status: 0, stdout: "7f538a6b3667cc2cec781b8a052997efb61acd6f\n", stderr: "" };
    if (args.includes("status")) return { status: 0, stdout: statusStdout, stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected git invocation" };
  };
}

const envelopeOptions = {
  root: "/tmp/unused",
  experimentId: "unit-fixture",
  config: { synthetic: true },
  servers: [{
    serverInstanceId: "server-unit",
    endpoint: { host: "127.0.0.1", port: 1, class: "loopback" },
    serverConfig: { threads: 1, nCtx: 4096, contexts: 2 },
    runtime: { llamaCppPython: "unit-fixture" },
    modelArtifact: { servedModelId: "m", sha256: "a".repeat(64), revision: "7f538a6b3667cc2cec781b8a052997efb61acd6f", bytes: 1 },
    serverScript: { path: "experiments/measurement-runtime/serve_llama_v2.py", sha256: "b".repeat(64) },
  }],
  gitImpl: gitImplFactory(),
};

test("startup envelope writer binds commit, clean tree, config digest, model, and server instance", () => {
  const envelope = createStartupEnvelope(envelopeOptions);
  assert.equal(envelope.repository.commit, "7f538a6b3667cc2cec781b8a052997efb61acd6f");
  assert.equal(envelope.repository.worktreeClean, true);
  assert.equal(envelope.configSha256, sha256Canonical({ synthetic: true }));
  assert.equal(envelope.servers[0].modelArtifact.sha256, "a".repeat(64));
  assert.equal(envelope.externalTimestamping, false);
  assert.equal(envelope.binding.timestampLinkageUsed, false);
});

test("startup envelope writer refuses a dirty worktree", () => {
  assert.throws(
    () => createStartupEnvelope({ ...envelopeOptions, gitImpl: gitImplFactory(" M packages/eval/src/run/scenario-runner.ts\n") }),
    /dirty worktree/,
  );
});

test("waitReady is bounded and reports the final problem", async () => {
  await assert.rejects(
    waitReady("http://127.0.0.1:1/v1/models", async () => { throw new Error("connection refused"); }, 1, 5),
    /within 5ms.*connection refused/,
  );
});

test("withServers writes a startup envelope and passes exact process binding args before running the body", async () => {
  const out = mkdtempSync(join(tmpdir(), "pm-live-envelope-"));
  const spawnArgs = [];
  const child = { pid: 4321, killed: false, kill() { this.killed = true; } };
  const result = await withServers({
    python: "python-fixture",
    out,
    models: ["qwen15"],
    measurement: { experimentId: "orchestration-fixture", config: { synthetic: true } },
    root: "/tmp/orchestration-root",
    ensureModelImpl: async () => ({
      modelId: "qwen2.5-1.5b-instruct-q4_k_m",
      path: "/tmp/model.gguf",
      sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
      bytes: 1117320736,
      repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
      revision: "91cad51170dc346986eccefdc2dd33a9da36ead9",
      file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    }),
    spawnSyncImpl: () => ({ status: 0, stdout: "0.3.38\nsystem-info\n", stderr: "" }),
    gitImpl: gitImplFactory(),
    spawnImpl: (_command, args) => { spawnArgs.push(args); return child; },
    fetchImpl: async () => ({ ok: true }),
    readyDelayMs: 1,
    readyTimeoutMs: 5,
  }, async (urls, context) => ({ urls, context }));
  assert.equal(result.context.envelope.kind, "perfectman-live-measurement-envelope");
  assert.equal(existsSync(join(out, "live-envelope.json")), true);
  const args = spawnArgs[0];
  assert.ok(args.some((part) => String(part).endsWith("serve_llama_v2.py")));
  for (const flag of ["--envelope-id", "--server-instance-id", "--source-commit", "--config-sha256", "--sessions"]) assert.ok(args.includes(flag), `${flag} missing`);
  assert.equal(args[args.indexOf("--envelope-id") + 1], result.urls.qwen15.envelopeId);
  assert.equal(args[args.indexOf("--server-instance-id") + 1], result.urls.qwen15.serverInstanceId);
  assert.equal(args[args.indexOf("--source-commit") + 1], result.urls.qwen15.sourceCommit);
  assert.equal(args[args.indexOf("--config-sha256") + 1], result.urls.qwen15.configSha256);
  assert.equal(child.killed, true);
});

test("withServers refuses measurement startup in a dirty worktree before spawning", async () => {
  const out = mkdtempSync(join(tmpdir(), "pm-live-dirty-"));
  let spawned = false;
  await assert.rejects(
    withServers({
      python: "python-fixture",
      out,
      models: ["qwen15"],
      measurement: { experimentId: "dirty-fixture", config: {} },
      root: "/tmp/orchestration-root",
      ensureModelImpl: async () => ({ modelId: "m", path: "/tmp/m.gguf", sha256: "a".repeat(64), bytes: 1 }),
      spawnSyncImpl: () => ({ status: 0, stdout: "", stderr: "" }),
      gitImpl: gitImplFactory(" M README.md\n"),
      spawnImpl: () => { spawned = true; return { kill() {} }; },
    }, async () => {}),
    /dirty worktree/,
  );
  assert.equal(spawned, false);
});


test("row identity opens before inference and finalizes exact call count after it", () => {
  const bundle = validBundle();
  const rowId = measurementRowId({ experimentId: "flow", arm: "engine", sceneId: "s", replicate: 0, modelId: "m", seed: 1 });
  const identity = measurementRowIdentity({ envelope: bundle.envelope, serverInstanceId: bundle.envelope.servers[0].serverInstanceId, rowId });
  assert.equal("expectedCallCount" in identity, false);
  assert.deepEqual(Object.keys(measurementRequestFields(identity)).sort(), ["configSha256", "envelopeId", "modelSha256", "rowId", "serverInstanceId", "sourceCommit"]);
  const finalBinding = finalizeMeasurementBinding(identity, 3);
  assert.equal(finalBinding.expectedCallCount, 3);
  assert.throws(() => finalizeMeasurementBinding(finalBinding, 3), /already has expectedCallCount/);
});

test("synthetic fixture server enforces row sessions and emits artifacts the checker accepts", async () => {
  const bundle = validBundle();
  const row = bundle.rows[1];
  const binding = row.measurement;
  const tmp = mkdtempSync(join(tmpdir(), "pm-fixture-server-"));
  const callsPath = join(tmp, "calls.jsonl");
  const sessionsPath = join(tmp, "sessions.jsonl");
  const server = createFixtureBindingServer({
    envelopeId: bundle.envelope.envelopeId,
    serverInstanceId: binding.serverInstanceId,
    sourceCommit: binding.sourceCommit,
    configSha256: binding.configSha256,
    modelSha256: binding.modelSha256,
    modelId: binding.servedModelId,
    callsPath,
    sessionsPath,
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const processBinding = {
      envelopeId: binding.envelopeId,
      serverInstanceId: binding.serverInstanceId,
      sourceCommit: binding.sourceCommit,
      configSha256: binding.configSha256,
      modelSha256: binding.modelSha256,
    };
    const completionBody = {
      model: binding.servedModelId,
      messages: [{ role: "system", content: "synthetic" }, { role: "user", content: "fixture" }],
      measurement: { rowId: binding.rowId, ...processBinding },
    };
    const outside = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify(completionBody) });
    assert.equal(outside.status, 409);
    await openMeasurementRow(`${base}/measurement/rows/open`, binding);
    const wrong = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ ...completionBody, measurement: { ...completionBody.measurement, rowId: "row-00000000000000000000000000000000" } }),
    });
    assert.equal(wrong.status, 409);
    const complete = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify(completionBody) });
    assert.equal(complete.status, 200);
    const completion = await complete.json();
    assert.equal(completion.measurement.callId, `${binding.rowId}/call/1`);
    await closeMeasurementRow(`${base}/measurement/rows/close`, binding, 1);

    const problems = [];
    const calls = readJsonLines(readFileSync(callsPath, "utf8"), callsPath, problems);
    const sessions = readJsonLines(readFileSync(sessionsPath, "utf8"), sessionsPath, problems);
    assert.deepEqual(problems, []);
    assert.deepEqual(validateLiveEvidence({ envelope: bundle.envelope, rows: [row], calls, sessions }), []);
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
});
