import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureModel } from "./fetch-models.mjs";

/**
 * Starts registered CPU inference servers, waits for readiness, runs body(urls), and stops them.
 * This is orchestration plumbing only: no experiment outcome is implied by a successful server start.
 */
export async function withServers({ python, out, models, contexts = 2, ensureModelImpl = ensureModel, spawnImpl = spawn, spawnSyncImpl = spawnSync, fetchImpl = fetch, readyDelayMs = 2000 }, body) {
  mkdirSync(out, { recursive: true });
  const info = spawnSyncImpl(python, ["-c", "import llama_cpp; print(llama_cpp.__version__); print(llama_cpp.llama_print_system_info().decode())"], { encoding: "utf8" });
  writeFileSync(join(out, "runtime.txt"), `${info.stdout ?? ""}${info.stderr ?? ""}`);
  const procs = [];
  const urls = {};
  try {
    for (const [i, key] of models.entries()) {
      const m = await ensureModelImpl(key);
      const port = 18821 + i;
      const log = openSync(join(out, `server-${key}.log`), "a");
      const child = spawnImpl("nice", ["-n", "10", python, "experiments/decision-gate/serve_llama.py", "--port", String(port), "--threads", "1", "--n-ctx", "4096",
        "--contexts", String(contexts), "--log", join(out, `calls-${key}.jsonl`), "--model-id", m.modelId, "--gguf", m.path, "--sha256", m.sha256], { stdio: ["ignore", log, log] });
      procs.push(child);
      urls[key] = { baseUrl: `http://127.0.0.1:${port}/v1`, modelId: m.modelId };
    }
    for (const { baseUrl } of Object.values(urls)) await waitReady(`${baseUrl}/models`, fetchImpl, readyDelayMs);
    return await body(urls);
  } finally {
    for (const p of procs) p.kill();
  }
}

export async function waitReady(url, fetchImpl = fetch, delayMs = 2000) {
  for (;;) {
    try {
      if ((await fetchImpl(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, delayMs));
  }
}
