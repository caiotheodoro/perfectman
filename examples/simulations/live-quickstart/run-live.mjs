#!/usr/bin/env node
/**
 * Non-measurement setup/plumbing orchestration for the registered live
 * quickstart. The default mode is deliberately offline and stops before a
 * model server: it validates the registration, registry wiring, Python runtime,
 * and exact local GGUF artifact, then writes a report naming missing setup.
 * `--start-server` only probes `GET /v1/models`; `--run-simulation` is the sole
 * mode that can send generation traffic, and its output remains non-measurement
 * plumbing evidence rather than behavior evidence.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureModel } from "../../../scripts/repro/fetch-models.mjs";
import { withQuickstartServers } from "../../../scripts/repro/live.mjs";
import { readGitMetadata } from "../../../experiments/measurement-runtime/envelope.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const QUICKSTART_DIR = "examples/simulations/live-quickstart";
const CONFIG_PATH = `${QUICKSTART_DIR}/qwen25-local.example.json`;
const MANIFEST_PATH = `${QUICKSTART_DIR}/manifest.json`;
const MODEL_KEY = "qwen15";
const REPORT_NAME = "setup-report.json";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const rel = (root, path) => path.startsWith(root) ? path.slice(root.length + 1) : path;

export function parseArgs(argv) {
  const args = {
    out: join(ROOT, "out", "live-quickstart"),
    python: process.env.PERFECTMAN_LIVE_PYTHON ?? "python3.11",
    modelCache: process.env.PERFECTMAN_MODEL_CACHE ?? join(homedir(), ".cache", "perfectman", "gguf"),
    fetch: false,
    startServer: false,
    runSimulation: false,
    runMs: 30_000,
    readyTimeoutMs: 120_000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out") args.out = resolve(process.cwd(), argv[++i]);
    else if (arg === "--python") args.python = argv[++i];
    else if (arg === "--model-cache") args.modelCache = resolve(process.cwd(), argv[++i]);
    else if (arg === "--fetch") args.fetch = true;
    else if (arg === "--start-server") args.startServer = true;
    else if (arg === "--run-simulation") {
      args.runSimulation = true;
      args.startServer = true;
    } else if (arg === "--run-ms") args.runMs = positiveInt(argv[++i], "--run-ms");
    else if (arg === "--ready-timeout-ms") args.readyTimeoutMs = positiveInt(argv[++i], "--ready-timeout-ms");
    else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return args;
}

function positiveInt(value, flag) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} requires a positive integer`);
  return parsed;
}

export function usage() {
  return `node ${QUICKSTART_DIR}/run-live.mjs [--out dir] [--python exe] [--model-cache dir] [--fetch] [--start-server] [--run-simulation] [--run-ms n]\n` +
    "Default mode is offline setup validation only. --fetch may download public weights. --run-simulation may run local model inference; its output is still non-measurement plumbing evidence.";
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function checkRegistryWiring(manifest, config, models) {
  const problems = [];
  const registered = models[MODEL_KEY];
  if (!registered) {
    problems.push(`scripts/repro/models.json has no ${MODEL_KEY} entry`);
  } else {
    const pairs = [
      ["repo", "repository"],
      ["revision", "revision"],
      ["file", "file"],
      ["bytes", "bytes"],
      ["sha256", "sha256"],
      ["modelId", "servedModelId"],
    ];
    for (const [registryKey, manifestKey] of pairs) {
      if (registered[registryKey] !== manifest.model?.[manifestKey]) {
        problems.push(`${MODEL_KEY}.${registryKey} does not match manifest.model.${manifestKey}`);
      }
    }
  }
  const endpoint = manifest.serving?.endpoint;
  for (const agent of config.agents ?? []) {
    if (agent.llm?.baseUrl !== endpoint) problems.push(`agent ${agent.id} baseUrl is not the registered endpoint`);
    if (agent.llm?.modelName !== manifest.model?.servedModelId) problems.push(`agent ${agent.id} modelName is not the registered served model id`);
    if (agent.llm?.apiKey !== undefined) problems.push(`agent ${agent.id} unexpectedly carries an inline API key`);
  }
  return problems;
}

export function inspectPythonRuntime(python, spawnSyncImpl = spawnSync) {
  const probe = spawnSyncImpl(python, ["-c", "import llama_cpp; print(llama_cpp.__version__); print(llama_cpp.llama_print_system_info().decode())"], { encoding: "utf8" });
  if (probe.error) {
    return { status: "blocked", problem: `python runtime probe could not start: ${probe.error.message}` };
  }
  if (probe.status !== 0) {
    return {
      status: "blocked",
      problem: `python runtime probe exited ${probe.status}: ${(probe.stderr || probe.stdout || "").trim()}`,
    };
  }
  const versionLine = String(probe.stdout ?? "").split("\n")[0] ?? "";
  return { status: "pass", versionLine };
}

export async function inspectModelArtifact(model, cache, { fetchAllowed = false, ensureModelImpl = ensureModel } = {}) {
  if (fetchAllowed) {
    try {
      const artifact = await ensureModelImpl(MODEL_KEY, cache);
      return { status: "pass", artifact, path: artifact.path, fetchedOrVerified: true };
    } catch (error) {
      return {
        status: "blocked",
        path: join(cache, model.file),
        problem: `registered model fetch/verification failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  const path = join(cache, model.file);
  if (!existsSync(path)) {
    return {
      status: "blocked",
      path,
      problem: "registered GGUF artifact is absent from the local cache; rerun with --fetch or fetch the pinned public artifact manually",
    };
  }
  const bytes = statSync(path).size;
  if (bytes !== model.bytes) {
    return {
      status: "blocked",
      path,
      bytes,
      problem: `registered GGUF artifact has ${bytes} bytes; expected ${model.bytes}`,
    };
  }
  const sha256 = await sha256File(path);
  if (sha256 !== model.sha256) {
    return {
      status: "blocked",
      path,
      bytes,
      sha256,
      problem: `registered GGUF artifact sha256 is ${sha256}; expected ${model.sha256}`,
    };
  }
  return {
    status: "pass",
    path,
    bytes,
    sha256,
    artifact: {
      modelId: model.modelId,
      path,
      sha256: model.sha256,
      bytes: model.bytes,
      repo: model.repo,
      revision: model.revision,
      file: model.file,
    },
  };
}

export async function runBoundedSimulation({ root, out, configPath, runMs, spawnImpl = spawn }) {
  const cli = join(root, "packages/server/dist/cli/run-simulation.js");
  if (!existsSync(cli)) {
    return {
      attempted: false,
      started: false,
      problem: "packages/server/dist/cli/run-simulation.js is missing; build the repository before --run-simulation",
    };
  }
  const child = spawnImpl(process.execPath, [cli, "--config", configPath], { cwd: root, encoding: "utf8" });
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const result = await new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, runMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ error: error.message, exitCode: null, signal: null });
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolvePromise({ exitCode, signal });
    });
  });
  writeFileSync(join(out, "simulation-stdout.txt"), stdout);
  writeFileSync(join(out, "simulation-stderr.txt"), stderr);
  return {
    attempted: true,
    started: stdout.includes("simulation_started"),
    timedOut,
    exitCode: result.exitCode,
    signal: result.signal,
    error: result.error ?? null,
    stdoutPath: join(out, "simulation-stdout.txt"),
    stderrPath: join(out, "simulation-stderr.txt"),
    provenanceBlockedSeen: `${stdout}\n${stderr}`.includes("Persona provenance blocked"),
  };
}

function jsonlLineCount(path) {
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim().length > 0).length;
}

function jsonlCompletionCount(path) {
  if (!existsSync(path)) return 0;
  let count = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      if (typeof JSON.parse(line).completion === "string") count += 1;
    } catch {
      // A malformed operational log line is not completion evidence.
    }
  }
  return count;
}

function pushCheck(report, check) {
  report.checks.push(check);
  if (check.status === "blocked") report.blockers.push({ id: check.id, problem: check.problem });
}

export async function runQuickstartPlumbing(args, deps = {}) {
  const root = deps.root ?? ROOT;
  const spawnSyncImpl = deps.spawnSyncImpl ?? spawnSync;
  const ensureModelImpl = deps.ensureModelImpl ?? ensureModel;
  const withQuickstartServersImpl = deps.withQuickstartServersImpl ?? withQuickstartServers;
  const runSimulationImpl = deps.runSimulationImpl ?? runBoundedSimulation;
  mkdirSync(args.out, { recursive: true });

  const inputProblems = [];
  const readInput = (label, path) => {
    try {
      return readJson(path);
    } catch (error) {
      inputProblems.push(`${label} is missing or malformed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const manifest = readInput("quickstart manifest", join(root, MANIFEST_PATH));
  const config = readInput("quickstart config", join(root, CONFIG_PATH));
  const models = readInput("registered model registry", join(root, "scripts/repro/models.json"));
  let repository;
  try {
    repository = readGitMetadata(root);
  } catch (error) {
    repository = {
      commit: null,
      worktreeClean: false,
      worktreeStatusLines: [],
      error: error instanceof Error ? error.message : String(error),
    };
    inputProblems.push(`repository metadata is unavailable: ${repository.error}`);
  }
  writeFileSync(join(args.out, "repository-commit.txt"), `${repository.commit ?? "unavailable"}\n`);
  writeFileSync(join(args.out, "worktree-status.txt"), repository.worktreeStatusLines.length === 0 ? "" : `${repository.worktreeStatusLines.join("\n")}\n`);

  const report = {
    schemaVersion: 1,
    kind: "live-quickstart-setup-report",
    evidenceClass: "setup_plumbing_only_non_measurement_non_evidence",
    measurement: false,
    behavioralEvidence: false,
    generatedAt: new Date().toISOString(),
    quickstart: {
      id: manifest?.id ?? null,
      manifestPath: MANIFEST_PATH,
      configPath: CONFIG_PATH,
    },
    repository,
    setup: {
      python: args.python,
      modelCache: args.modelCache,
      fetchRequested: args.fetch,
      startServerRequested: args.startServer,
      runSimulationRequested: args.runSimulation,
      credentials: "not_required_for_registered_loopback_open_weight_path",
    },
    server: {
      started: false,
      ready: false,
      inferenceProbePerformed: false,
      logPath: rel(root, join(args.out, `server-${MODEL_KEY}.log`)),
      callsPath: rel(root, join(args.out, `calls-${MODEL_KEY}.jsonl`)),
    },
    simulation: {
      attempted: false,
      behaviorEvidence: false,
    },
    checks: [],
    blockers: [],
  };

  pushCheck(report, inputProblems.length === 0
    ? { id: "input_files", status: "pass" }
    : { id: "input_files", status: "blocked", problem: inputProblems.join("; ") });

  const registrationEnvelope = join(args.out, "registration-envelope.json");
  const registration = spawnSyncImpl(process.execPath, [join(root, "scripts/ci/check-live-quickstart.mjs"), "--emit", registrationEnvelope], { cwd: root, encoding: "utf8" });
  pushCheck(report, registration.status === 0
    ? { id: "registration_static_validation", status: "pass", envelopePath: rel(root, registrationEnvelope) }
    : { id: "registration_static_validation", status: "blocked", problem: (registration.stderr || registration.stdout || `exit ${registration.status}`).trim() });

  const wiringProblems = manifest && config && models ? checkRegistryWiring(manifest, config, models) : ["manifest, config, or model registry could not be read"];
  pushCheck(report, wiringProblems.length === 0
    ? { id: "model_registry_config_wiring", status: "pass", modelKey: MODEL_KEY, endpoint: manifest.serving.endpoint }
    : { id: "model_registry_config_wiring", status: "blocked", problem: wiringProblems.join("; ") });

  const python = inspectPythonRuntime(args.python, spawnSyncImpl);
  pushCheck(report, python.status === "pass"
    ? { id: "python_llama_cpp_runtime", status: "pass", versionLine: python.versionLine }
    : { id: "python_llama_cpp_runtime", status: "blocked", problem: python.problem });

  const artifactCheck = models?.[MODEL_KEY]
    ? await inspectModelArtifact(models[MODEL_KEY], args.modelCache, { fetchAllowed: args.fetch, ensureModelImpl })
    : { status: "blocked", path: join(args.modelCache, "unavailable"), problem: `registered model registry has no ${MODEL_KEY} entry` };
  pushCheck(report, artifactCheck.status === "pass"
    ? { id: "model_artifact", status: "pass", path: artifactCheck.path, bytes: artifactCheck.bytes ?? models[MODEL_KEY].bytes, sha256: artifactCheck.sha256 ?? models[MODEL_KEY].sha256 }
    : { id: "model_artifact", status: "blocked", path: artifactCheck.path, problem: artifactCheck.problem });

  if (report.blockers.length === 0 && args.startServer) {
    const endpoint = new URL(manifest.serving.endpoint);
    const port = Number(endpoint.port || "18881");
    try {
      await withQuickstartServersImpl({
        python: args.python,
        out: args.out,
        models: [MODEL_KEY],
        quickstart: { id: manifest.id, measurement: false, config, configPath: CONFIG_PATH },
        root,
        basePort: port,
        ensureModelImpl: async () => artifactCheck.artifact,
        readyTimeoutMs: args.readyTimeoutMs,
      }, async (urls) => {
        report.server = {
          started: true,
          ready: true,
          baseUrl: urls[MODEL_KEY].baseUrl,
          modelId: urls[MODEL_KEY].modelId,
          inferenceProbePerformed: false,
          setupEnvelopePath: rel(root, join(args.out, "quickstart-setup-envelope.json")),
          logPath: rel(root, join(args.out, `server-${MODEL_KEY}.log`)),
          callsPath: rel(root, join(args.out, `calls-${MODEL_KEY}.jsonl`)),
        };
        pushCheck(report, { id: "server_readiness", status: "pass", detail: "GET /v1/models returned ready; the readiness probe itself sends no chat completion, and any later smoke traffic is reported separately" });

        if (args.runSimulation) {
          const simulation = await runSimulationImpl({ root, out: args.out, configPath: join(root, CONFIG_PATH), runMs: args.runMs });
          const callsPath = join(args.out, `calls-${MODEL_KEY}.jsonl`);
          report.simulation = {
            ...simulation,
            behaviorEvidence: false,
            measurementEvidence: false,
            stdoutPath: simulation.stdoutPath ? rel(root, simulation.stdoutPath) : null,
            stderrPath: simulation.stderrPath ? rel(root, simulation.stderrPath) : null,
            providerCallRecords: jsonlLineCount(callsPath),
            providerCompletionRecords: jsonlCompletionCount(callsPath),
          };
          if (simulation.problem) {
            pushCheck(report, { id: "simulation_smoke", status: "blocked", problem: simulation.problem });
          } else if (simulation.provenanceBlockedSeen) {
            pushCheck(report, { id: "simulation_smoke", status: "blocked", problem: "Persona provenance blocked appeared in the smoke output; this is invalid setup evidence, never model behavior" });
          } else if (!simulation.started) {
            pushCheck(report, { id: "simulation_smoke", status: "blocked", problem: "simulation process exited before printing simulation_started" });
          } else {
            pushCheck(report, { id: "simulation_smoke", status: "pass", detail: "bounded smoke process started and stopped; no behavioral claim is made" });
          }
        }
      });
    } catch (error) {
      pushCheck(report, { id: "server_or_simulation", status: "blocked", problem: error instanceof Error ? error.message : String(error) });
    }
  }

  if (report.blockers.length > 0) {
    report.outcome = args.startServer ? "blocked_before_or_during_live_smoke" : "blocked_before_model_server";
  } else if (args.runSimulation) {
    report.outcome = "bounded_smoke_orchestration_completed_non_evidence";
  } else if (args.startServer) {
    report.outcome = "server_ready_no_inference";
  } else {
    report.outcome = "ready_for_explicit_server_start";
  }
  report.modelInferencePerformed = args.runSimulation && (report.simulation.providerCompletionRecords ?? 0) > 0;

  const reportPath = join(args.out, REPORT_NAME);
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  return { report, reportPath, exitCode: report.blockers.length > 0 ? 2 : 0 };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${usage()}`);
    return 2;
  }
  if (args.help) {
    console.log(usage());
    return 0;
  }
  try {
    const result = await runQuickstartPlumbing(args, deps);
    const state = result.exitCode === 0 ? "ready" : "blocked";
    console.log(`live quickstart setup ${state}: ${result.report.outcome}; report ${result.reportPath}`);
    for (const blocker of result.report.blockers) console.error(`- ${blocker.id}: ${blocker.problem}`);
    return result.exitCode;
  } catch (error) {
    console.error(`live quickstart setup failed before a report could be completed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

const invokedAs = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === invokedAs) {
  main().then((code) => { process.exitCode = code; });
}
