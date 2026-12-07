import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import { OpenAiCompatibleProvider, type LLMConfig, type LLMProvider } from "@perfectman/server";
import { sha256Hex } from "./canonical.js";
import { E7_TRANSPORT_SEMANTICS, recordingProviderFactory, type E7FetchRecorder, type ProviderInvocationRecord } from "./ledgers.js";

/**
 * Pinned server/live-transport wiring for a future freeze. Nothing here is a
 * live measurement and this module is not run by the mock validation lane.
 */
export const E7_SERVER_IMPLEMENTATION = "e7-llama-server-v2";
export const E7_SERVER_SCRIPT = "experiments/decision-gate/e7-readiness/serve_e7_llama.py";
export const E7_SERVER_REQUIREMENTS = "experiments/decision-gate/e7-readiness/requirements-e7-live.txt";
export const E7_SERVER_FLAGS = {
  threads: 4,
  nCtx: 8192,
  seed: 0,
  bind: "127.0.0.1",
  chatTemplatePolicy: "gguf_embedded_chat_template_required_forced_chat_template.default_sha256_reported_no_override",
  cachePolicy: "single_llama_object_reset_before_each_request_no_persona_keying_no_kv_reuse",
  resetGranularity: "every_inference_request",
  responseFormatSemantics: "wire json_schema translated to llama-cpp guided json_object+schema; not claimed as OpenAI strict-schema decoding",
} as const;

export function serverScriptSha256(repoRoot: string): string {
  return sha256Hex(readFileSync(`${repoRoot}/${E7_SERVER_SCRIPT}`));
}

export function serverRequirementsSha256(repoRoot: string): string {
  return sha256Hex(readFileSync(`${repoRoot}/${E7_SERVER_REQUIREMENTS}`));
}

export function e7ServerPin(repoRoot: string) {
  return {
    artifactType: "e7-server-pin",
    version: "e7-server-pin-v1",
    implementation: E7_SERVER_IMPLEMENTATION,
    script: E7_SERVER_SCRIPT,
    scriptSha256: serverScriptSha256(repoRoot),
    requirements: E7_SERVER_REQUIREMENTS,
    requirementsSha256: serverRequirementsSha256(repoRoot),
    requiredPythonPackage: "llama-cpp-python==0.3.38",
    flags: E7_SERVER_FLAGS,
    modelArtifactPolicy: "future freeze must pin GGUF path, byte length, sha256, upstream revision, license, and the embedded chat-template hash reported by /props; no model or template hash is fabricated by the readiness lane",
    externalProvenance: "internal execution evidence only; loopback/process evidence is not independent verification",
  };
}

const E7_SERVER_SUPPORTED_EXTRA_BODY_FIELDS = new Set([
  "top_p",
  "top_k",
  "min_p",
  "typical_p",
  "stop",
  "presence_penalty",
  "frequency_penalty",
  "repeat_penalty",
  "repetition_penalty",
  "tfs_z",
  "mirostat_mode",
  "mirostat_tau",
  "mirostat_eta",
]);

export function e7LiveLlmConfig(base: LLMConfig, args: { baseUrl: string; modelName: string; rowModelSeed: number }): LLMConfig {
  const extraBody: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base.extraBody ?? {})) {
    if (key === "seed") continue; // assignment-derived row seed wins and is explicit below
    if (key === "think" || key === "options") continue; // provider-specific native-Ollama keys are intentionally absent on this wire
    if (!E7_SERVER_SUPPORTED_EXTRA_BODY_FIELDS.has(key)) {
      throw new Error(`e7 live config cannot emit unsupported server request field ${key}; remove it or implement it in the pinned server`);
    }
    extraBody[key] = value;
  }
  extraBody["seed"] = args.rowModelSeed;
  const out: LLMConfig = {
    ...base,
    providerType: "openai-compatible",
    baseUrl: args.baseUrl,
    modelName: args.modelName,
    timeoutMs: E7_TRANSPORT_SEMANTICS.timeoutMs,
    retryCount: E7_TRANSPORT_SEMANTICS.transportRetryCount,
    responseFormatJson: true,
    responseFormatJsonSchema: true,
    extraBody,
  };
  delete out.apiKeyEnv;
  return out;
}

/** Live provider factory with the actual fetch seam, not an outer provider recorder, as the HTTP source of truth. */
export function e7LiveProviderFactory(args: {
  rowKey: string;
  rowModelSeed: number;
  baseUrl: string;
  modelName: string;
  fetchRecorder: E7FetchRecorder;
  providerLedger: ProviderInvocationRecord[];
}): (llmConfig: LLMConfig, agentId: string) => LLMProvider {
  return recordingProviderFactory({
    rowKey: args.rowKey,
    ledger: args.providerLedger,
    innerFactory: (llmConfig) => new OpenAiCompatibleProvider(
      e7LiveLlmConfig(llmConfig, { baseUrl: args.baseUrl, modelName: args.modelName, rowModelSeed: args.rowModelSeed }),
      { fetch: args.fetchRecorder.fetch },
    ),
  });
}

export type E7ServerHandle = {
  child: ChildProcessByStdio<null, Readable, Readable>;
  pid: number | undefined;
  command: string[];
  props: unknown;
  stop: () => Promise<void>;
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Fail-closed /props validation shared by startup, per-row probes, and final probes. */
export function validatePinnedE7Props(props: unknown, repoRoot: string): void {
  const propsObject = props as Record<string, unknown>;
  if (propsObject["implementation"] !== E7_SERVER_IMPLEMENTATION) throw new Error("pinned server /props implementation mismatch");
  if (propsObject["script_sha256"] !== serverScriptSha256(repoRoot)) throw new Error("pinned server script hash mismatch");
  if (propsObject["reset_granularity"] !== E7_SERVER_FLAGS.resetGranularity) throw new Error("pinned server reset granularity mismatch");
  if (propsObject["cache_policy"] !== E7_SERVER_FLAGS.cachePolicy) throw new Error("pinned server cache policy mismatch");
  if (propsObject["chat_template_policy"] !== E7_SERVER_FLAGS.chatTemplatePolicy) throw new Error("pinned server chat-template policy mismatch");
  if (propsObject["chat_format"] !== "chat_template.default") throw new Error("pinned server did not force the embedded chat_template.default handler");
  const fieldPolicy = propsObject["request_field_policy"] as Record<string, unknown> | undefined;
  if (fieldPolicy?.["unknown_fields"] !== "reject_http_400") throw new Error("pinned server does not fail closed on unsupported request fields");
  const chatTemplateSha256 = propsObject["chat_template_sha256"];
  if (typeof chatTemplateSha256 !== "string" || !/^[0-9a-f]{64}$/.test(chatTemplateSha256)) {
    throw new Error("pinned server did not report a sha256-pinned embedded chat template");
  }
  if (typeof propsObject["model_sha256"] !== "string" || !/^[0-9a-f]{64}$/.test(propsObject["model_sha256"])) {
    throw new Error("pinned server did not report a sha256-pinned GGUF artifact");
  }
}

/**
 * Spawn the pinned server on loopback and bind its /props control-plane reply.
 * The caller supplies the fetch implementation, normally a run-level recorder,
 * so startup probes are ledger entries rather than hidden control-plane HTTP.
 */
export async function spawnPinnedE7Server(args: {
  repoRoot: string;
  port: number;
  ggufPath: string;
  ggufSha256: string;
  modelId: string;
  logPath: string;
  python?: string;
  /** Mandatory recorded control-plane fetch. There is no unrecorded default. */
  controlFetch: typeof fetch;
  timeoutMs?: number;
}): Promise<E7ServerHandle> {
  const python = args.python ?? "python3";
  const command = [
    python,
    `${args.repoRoot}/${E7_SERVER_SCRIPT}`,
    "--port", String(args.port),
    "--threads", String(E7_SERVER_FLAGS.threads),
    "--n-ctx", String(E7_SERVER_FLAGS.nCtx),
    "--log", args.logPath,
    "--model-id", args.modelId,
    "--gguf", args.ggufPath,
    "--sha256", args.ggufSha256,
  ];
  const child = spawn(command[0]!, command.slice(1), { cwd: args.repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const fetchImpl = args.controlFetch;
  if (!fetchImpl) throw new Error("pinned e7 server requires a recorded controlFetch; unrecorded control-plane HTTP is invalid");
  const deadline = Date.now() + (args.timeoutMs ?? 30_000);
  let props: unknown;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`pinned e7 server exited before readiness: ${stderr}`);
    try {
      const response = await fetchImpl(`http://127.0.0.1:${args.port}/props`);
      if (!response.ok) throw new Error(`/props HTTP ${response.status}`);
      props = await response.json();
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await wait(100);
    }
  }
  validatePinnedE7Props(props, args.repoRoot);
  return {
    child,
    pid: child.pid,
    command,
    props,
    stop: async () => {
      if (child.exitCode === null) child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once("exit", () => resolve());
      });
    },
  };
}
