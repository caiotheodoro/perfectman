import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureModel } from "./fetch-models.mjs";
import {
  readGitMetadata,
  sha256Canonical,
  sha256Text,
  sha256File as sha256FileSync,
  writeStartupEnvelope,
} from "../../experiments/measurement-runtime/envelope.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Starts registered CPU inference servers for measurement use, waits for
 * readiness with a hard bound, writes the startup evidence envelope, runs
 * body(urls, context), and stops the servers. This is orchestration plumbing
 * only: no experiment outcome is implied by a successful server start.
 *
 * `measurement` is required and must contain `{ experimentId, config,
 * configPath?, inputs? }`. There is no unbound measurement mode. Non-measurement
 * smoke servers belong to their own quickstart path, not to this evidence path.
 */
export async function withServers({
  python,
  out,
  models,
  contexts = 2,
  measurement,
  root = ROOT,
  basePort = 18821,
  serverScript = join(ROOT, "experiments/measurement-runtime/serve_llama_v2.py"),
  ensureModelImpl = ensureModel,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  fetchImpl = fetch,
  gitImpl = spawnSync,
  readyDelayMs = 2000,
  readyTimeoutMs = 120_000,
}, body) {
  if (!measurement || typeof measurement !== "object") {
    throw new Error("withServers requires a measurement descriptor; unbound live servers are not measurement evidence");
  }
  mkdirSync(out, { recursive: true });
  const info = spawnSyncImpl(python, ["-c", "import llama_cpp; print(llama_cpp.__version__); print(llama_cpp.llama_print_system_info().decode())"], { encoding: "utf8" });
  writeFileSync(join(out, "runtime.txt"), `${info.stdout ?? ""}${info.stderr ?? ""}`);
  if (info.error) throw info.error;
  if (info.status !== 0) throw new Error(`python llama_cpp probe failed with status ${info.status}: ${(info.stderr || info.stdout || "").trim()}`);

  const procs = [];
  const urls = {};
  let envelope = null;
  try {
    const modelArtifacts = [];
    for (const key of models) modelArtifacts.push([key, await ensureModelImpl(key)]);

    const repository = readGitMetadata(root, gitImpl);
    if (!repository.worktreeClean) {
      throw new Error(`refusing live measurement startup for a dirty worktree: ${repository.worktreeStatusLines.join("; ")}`);
    }
    const envelopeId = measurement.envelopeId ?? randomUUID();
    const configSha256 = sha256Canonical(measurement.config);
    const scriptSha256 = sha256FileSync(serverScript);
    const llamaCppVersion = String(info.stdout ?? "").split("\n")[0] ?? "";
    const serverDescriptors = modelArtifacts.map(([key, model], i) => ({
      serverInstanceId: measurement.serverInstanceIds?.[key] ?? randomUUID(),
      endpoint: { host: "127.0.0.1", port: basePort + i, baseUrl: `http://127.0.0.1:${basePort + i}/v1`, class: "loopback" },
      serverConfig: { threads: 1, nCtx: 4096, contexts },
      modelArtifact: {
        servedModelId: model.modelId,
        sha256: model.sha256,
        bytes: model.bytes,
        repository: model.repo,
        revision: model.revision,
        file: model.file,
      },
      serverScript: { path: serverScript.startsWith(root) ? serverScript.slice(root.length + 1) : serverScript, sha256: scriptSha256 },
      process: {},
      runtime: { llamaCppPython: llamaCppVersion },
    }));

    // Spawn first with the pre-generated envelope/server ids, then write the
    // envelope before readiness is accepted or any measurement body runs.
    for (const [i, [key, model]] of modelArtifacts.entries()) {
      const server = serverDescriptors[i];
      const port = basePort + i;
      const log = openSync(join(out, `server-${key}.log`), "a");
      const child = spawnImpl("nice", ["-n", "10", python, serverScript, "--port", String(port), "--threads", "1", "--n-ctx", "4096",
        "--contexts", String(contexts), "--log", join(out, `calls-${key}.jsonl`), "--sessions", join(out, `sessions-${key}.jsonl`),
        "--model-id", model.modelId, "--gguf", model.path, "--sha256", model.sha256,
        "--envelope-id", envelopeId, "--server-instance-id", server.serverInstanceId,
        "--source-commit", repository.commit, "--config-sha256", configSha256], { stdio: ["ignore", log, log] });
      closeSync(log);
      procs.push(child);
      server.process = { pid: child.pid ?? null, command: [python, serverScript], nice: 10 };
      urls[key] = {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: model.modelId,
        envelopeId,
        serverInstanceId: server.serverInstanceId,
        sourceCommit: repository.commit,
        configSha256,
        modelSha256: model.sha256,
        openRowUrl: `http://127.0.0.1:${port}/measurement/rows/open`,
        closeRowUrl: `http://127.0.0.1:${port}/measurement/rows/close`,
      };
    }

    envelope = writeStartupEnvelope({
      root,
      experimentId: measurement.experimentId,
      config: measurement.config,
      configPath: measurement.configPath ?? null,
      inputs: measurement.inputs ?? [],
      servers: serverDescriptors,
      runtime: {
        python,
        llamaCppProbe: {
          stdoutSha256: sha256Text(info.stdout ?? ""),
          stderrSha256: sha256Text(info.stderr ?? ""),
          versionLine: llamaCppVersion,
        },
      },
      envelopeId,
      gitImpl,
    }, join(out, "live-envelope.json"));

    for (const { baseUrl } of Object.values(urls)) await waitReady(`${baseUrl}/models`, fetchImpl, readyDelayMs, readyTimeoutMs);
    return await body(urls, { envelope, out });
  } finally {
    for (const p of procs) p.kill();
  }
}

/** Poll until `url` answers successfully or fail after `timeoutMs`. */
export async function waitReady(url, fetchImpl = fetch, delayMs = 2000, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let lastProblem = "no response yet";
  while (Date.now() <= deadline) {
    try {
      const response = await fetchImpl(url);
      if (response.ok) return;
      lastProblem = `HTTP ${response.status}`;
    } catch (err) {
      lastProblem = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, delayMs));
  }
  throw new Error(`server did not become ready at ${url} within ${timeoutMs}ms (${lastProblem})`);
}
