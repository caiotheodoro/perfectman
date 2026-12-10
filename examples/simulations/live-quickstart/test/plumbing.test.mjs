import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withQuickstartServers } from "../../../../scripts/repro/live.mjs";
import { inspectModelArtifact, inspectPythonRuntime, runQuickstartPlumbing } from "../run-live.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const RUNNER = join(ROOT, "examples/simulations/live-quickstart/run-live.mjs");

function gitImplFactory(statusStdout = "") {
  return (_command, args) => {
    if (args.includes("rev-parse")) return { status: 0, stdout: "78c9a5c9665fad72a6073fccd8fce77814baa687\n", stderr: "" };
    if (args.includes("status")) return { status: 0, stdout: statusStdout, stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected git invocation" };
  };
}

function unusedPort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolvePort(port));
    });
  });
}

test("python runtime inspection reports a missing llama_cpp install as a setup blocker", () => {
  const result = inspectPythonRuntime("python-fixture", () => ({ status: 1, stdout: "", stderr: "ModuleNotFoundError: No module named 'llama_cpp'" }));
  assert.equal(result.status, "blocked");
  assert.match(result.problem, /llama_cpp/);
});

test("model artifact inspection reports an absent cache entry without network access", async () => {
  const cache = mkdtempSync(join(tmpdir(), "pm-liveq-empty-cache-"));
  const result = await inspectModelArtifact({
    modelId: "m",
    file: "model.gguf",
    bytes: 1,
    sha256: "a".repeat(64),
  }, cache, {
    ensureModelImpl: async () => { throw new Error("network must not be called"); },
  });
  assert.equal(result.status, "blocked");
  assert.match(result.problem, /absent/);
});

test("withQuickstartServers uses the v1 non-measurement server and writes only setup plumbing evidence", async () => {
  const out = mkdtempSync(join(tmpdir(), "pm-liveq-orchestration-"));
  const spawnArgs = [];
  const child = { pid: 4321, killed: false, kill() { this.killed = true; } };
  const model = {
    modelId: "qwen2.5-1.5b-instruct-q4_k_m",
    path: "/tmp/model.gguf",
    sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    bytes: 1117320736,
    repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    revision: "91cad51170dc346986eccefdc2dd33a9da36ead9",
    file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
  };
  const result = await withQuickstartServers({
    python: "python-fixture",
    out,
    models: ["qwen15"],
    quickstart: { id: "local-research-quickstart-qwen25-v1", measurement: false, config: { synthetic: true }, configPath: "fixture.json" },
    root: "/tmp/orchestration-root",
    ensureModelImpl: async () => model,
    spawnSyncImpl: () => ({ status: 0, stdout: "0.3.38\nsystem-info\n", stderr: "" }),
    gitImpl: gitImplFactory(" M examples/simulations/live-quickstart/run-live.mjs\n"),
    spawnImpl: (_command, args) => { spawnArgs.push(args); return child; },
    fetchImpl: async () => ({ ok: true }),
    readyDelayMs: 1,
    readyTimeoutMs: 5,
  }, async (urls, context) => ({ urls, context }));

  assert.equal(result.urls.qwen15.baseUrl, "http://127.0.0.1:18881/v1");
  assert.equal(result.context.setupEnvelope.kind, "live-quickstart-setup-envelope");
  assert.equal(result.context.setupEnvelope.measurement, false);
  assert.equal(result.context.setupEnvelope.behavioralEvidence, false);
  assert.equal(result.context.setupEnvelope.repository.worktreeClean, false);
  assert.equal(existsSync(join(out, "quickstart-setup-envelope.json")), true);

  const args = spawnArgs[0].map(String);
  assert.ok(args.some((part) => part.endsWith("experiments/decision-gate/serve_llama.py")));
  assert.equal(args.some((part) => part.includes("serve_llama_v2.py")), false);
  for (const measurementOnlyFlag of ["--envelope-id", "--server-instance-id", "--source-commit", "--config-sha256", "--sessions"]) {
    assert.equal(args.includes(measurementOnlyFlag), false, `${measurementOnlyFlag} must not appear in the non-measurement quickstart server`);
  }
  assert.equal(child.killed, true);

  const written = JSON.parse(readFileSync(join(out, "quickstart-setup-envelope.json"), "utf8"));
  assert.equal(written.evidenceClass, "setup_plumbing_only_non_measurement_non_evidence");
  assert.equal(written.measurementBoundary.measurementEnvelope, false);
});

test("withQuickstartServers reaches HTTP readiness through a spawned local server fixture without inference", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "pm-liveq-spawned-server-"));
  const fakePython = join(tmp, "fake-python");
  writeFileSync(fakePython, `#!/usr/bin/env node
if (process.argv[2] === "-c") {
  console.log("0.3.38");
  console.log("fixture-system-info");
  process.exit(0);
}
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
require("node:http").createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ object: "list", data: [{ id: "fixture", object: "model" }] }));
}).listen(port, "127.0.0.1");
`);
  chmodSync(fakePython, 0o755);
  const out = join(tmp, "out");
  const port = await unusedPort();
  const result = await withQuickstartServers({
    python: fakePython,
    out,
    models: ["qwen15"],
    basePort: port,
    quickstart: { id: "local-research-quickstart-qwen25-v1", measurement: false, config: { fixture: true } },
    root: "/tmp/orchestration-root",
    ensureModelImpl: async () => ({
      modelId: "fixture-model",
      path: join(tmp, "fixture.gguf"),
      sha256: "a".repeat(64),
      bytes: 1,
    }),
    gitImpl: gitImplFactory(),
    readyDelayMs: 5,
    readyTimeoutMs: 2_000,
  }, async (urls) => {
    const response = await fetch(`${urls.qwen15.baseUrl}/models`);
    return { status: response.status, urls };
  });
  assert.equal(result.status, 200);
  assert.equal(result.urls.qwen15.modelId, "fixture-model");
  const envelope = JSON.parse(readFileSync(join(out, "quickstart-setup-envelope.json"), "utf8"));
  assert.equal(envelope.servers[0].process.pid > 0, true);
  assert.equal(envelope.behavioralEvidence, false);
});

test("missing registration inputs become report blockers instead of an unbound crash", async () => {
  const root = mkdtempSync(join(tmpdir(), "pm-liveq-missing-inputs-"));
  const out = join(root, "out");
  const result = await runQuickstartPlumbing({
    out,
    python: "python-fixture-that-does-not-exist",
    modelCache: join(root, "cache"),
    fetch: false,
    startServer: false,
    runSimulation: false,
  }, { root });
  assert.equal(result.exitCode, 2);
  assert.equal(result.report.quickstart.id, null);
  assert.equal(result.report.measurement, false);
  assert.ok(result.report.blockers.some((blocker) => blocker.id === "input_files" && blocker.problem.includes("quickstart config")));
  assert.ok(result.report.blockers.some((blocker) => blocker.id === "model_registry_config_wiring"));
  assert.equal(existsSync(join(out, "setup-report.json")), true);
});

test("the default CLI stops before the server and names missing runtime and weights honestly", () => {
  const out = mkdtempSync(join(tmpdir(), "pm-liveq-cli-"));
  const emptyCache = mkdtempSync(join(tmpdir(), "pm-liveq-cli-cache-"));
  const result = spawnSync(process.execPath, [RUNNER, "--out", out, "--python", "python-fixture-that-does-not-exist", "--model-cache", emptyCache], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(readFileSync(join(out, "setup-report.json"), "utf8"));
  assert.equal(report.kind, "live-quickstart-setup-report");
  assert.equal(report.evidenceClass, "setup_plumbing_only_non_measurement_non_evidence");
  assert.equal(report.measurement, false);
  assert.equal(report.behavioralEvidence, false);
  assert.equal(report.modelInferencePerformed, false);
  assert.equal(report.server.started, false);
  assert.equal(report.outcome, "blocked_before_model_server");
  assert.deepEqual(report.blockers.map((blocker) => blocker.id).sort(), ["model_artifact", "python_llama_cpp_runtime"]);
  assert.match(report.blockers.find((blocker) => blocker.id === "model_artifact").problem, /absent/);
  assert.equal(existsSync(join(out, "quickstart-setup-envelope.json")), false);
});
