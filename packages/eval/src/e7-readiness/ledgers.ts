import type { AgentRuntimeInput } from "@perfectman/shared";
import type { AgentRuntimeContext, BuiltPrompt, LLMConfig, LLMProvider, LLMProviderResult } from "@perfectman/server";
import { canonicalSha256, sha256Hex } from "./canonical.js";

/** Frozen transport semantics the readiness harness can bind to a future freeze. */
export const E7_TRANSPORT_SEMANTICS = {
  version: "e7-transport-v2",
  providerType: "openai-compatible",
  transportRetryCount: 0,
  schemaMode: "json_schema_first",
  schemaFallback: "one json_object fallback per provider invocation after HTTP 400/422/503",
  timeoutMs: 120_000,
  guardRetryPolicy: "at most one correction provider invocation per scheduler consult",
  inferenceHttpCapPerRow: 4,
  capRationale: "one initial provider invocation plus at most one guard retry; each can make one json_schema request and one json_object fallback request; transport retryCount is zero",
  capAccounting: "every inference HTTP transmission attempt counts, including error and timeout attempts; a fifth request is refused before transmission and invalidates exact readiness",
  controlPlaneAccounting: "every non-chat-completions HTTP request must go through the same run ledger coordinator and is recorded in a separate uncapped control-plane ledger; unrecorded default fetch paths are absent",
} as const;

export type E7HttpLedgerEntry = {
  sequence: number;
  rowKey: string;
  consultKey: string | null;
  plane: "inference" | "control_plane";
  url: string;
  method: string;
  startedAt: string;
  durationMs: number | null;
  requestBodySha256: string;
  requestBodyBytes: number;
  responseStatus: number | null;
  responseHeaders: Record<string, string>;
  responseBodySha256: string | null;
  responseBodyBytes: number | null;
  responseFormatMode: "json_schema" | "json_object" | "other" | "none" | "unknown";
  requestModel: string | null;
  requestFieldNames: string[];
  requestSampling: Record<string, unknown>;
  promptSha256: string | null;
  model: string | null;
  usage: unknown | null;
  controlProps: unknown | null;
  outcome: "response" | "transport_error" | "cap_refused_before_transmission";
  errorClassification: string | null;
  transmitted: boolean;
  cumulativeInferenceHttpCount: number;
};

export class E7CapTrippedError extends Error {
  constructor(rowKey: string, cap: number) {
    super(`e7 inference HTTP cap tripped for ${rowKey}: request ${cap + 1} refused before transmission`);
    this.name = "E7CapTrippedError";
  }
}

async function bodyBytesFrom(input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Uint8Array> {
  const body = init?.body ?? (input instanceof Request ? input.body : null);
  if (body == null) return new Uint8Array();
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof URLSearchParams) return new TextEncoder().encode(body.toString());
  if (input instanceof Request) return new Uint8Array(await input.clone().arrayBuffer());
  throw new Error(`unsupported request body type for e7 fetch ledger: ${Object.prototype.toString.call(body)}`);
}

function responseFormatMode(requestBytes: Uint8Array): E7HttpLedgerEntry["responseFormatMode"] {
  if (requestBytes.length === 0) return "none";
  try {
    const body = JSON.parse(new TextDecoder().decode(requestBytes)) as { response_format?: { type?: unknown } };
    const type = body.response_format?.type;
    if (type === "json_schema") return "json_schema";
    if (type === "json_object") return "json_object";
    if (typeof type === "string") return "other";
    return "none";
  } catch {
    return "unknown";
  }
}

function parseRequestMetadata(requestBytes: Uint8Array): Pick<E7HttpLedgerEntry, "requestModel" | "requestFieldNames" | "requestSampling" | "promptSha256"> {
  const empty = { requestModel: null, requestFieldNames: [], requestSampling: {}, promptSha256: null };
  if (requestBytes.length === 0) return empty;
  try {
    const body = JSON.parse(new TextDecoder().decode(requestBytes)) as Record<string, unknown>;
    const messages = Array.isArray(body["messages"]) ? body["messages"] as Array<Record<string, unknown>> : [];
    const textOf = (content: unknown): string => {
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map((part) => {
          if (part !== null && typeof part === "object" && (part as Record<string, unknown>)["type"] === "text") {
            const text = (part as Record<string, unknown>)["text"];
            return typeof text === "string" ? text : "";
          }
          return "";
        }).join("");
      }
      return "";
    };
    const system = messages.find((message) => message["role"] === "system");
    const user = messages.find((message) => message["role"] === "user");
    const promptSha256 = system && user
      ? canonicalSha256({ system: textOf(system["content"]), user: textOf(user["content"]) })
      : null;
    const sampling: Record<string, unknown> = {};
    for (const key of ["max_tokens", "temperature", "top_p", "seed", "repetition_penalty", "repeat_penalty", "presence_penalty", "frequency_penalty", "top_k", "min_p", "stop"] as const) {
      if (Object.prototype.hasOwnProperty.call(body, key)) sampling[key] = body[key];
    }
    const model = body["model"];
    return {
      requestModel: typeof model === "string" ? model : null,
      requestFieldNames: Object.keys(body).sort(),
      requestSampling: sampling,
      promptSha256,
    };
  } catch {
    return empty;
  }
}

function headersObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export type E7HttpLedgerSharedState = {
  nextSequence: number;
  entries: E7HttpLedgerEntry[];
};

/**
 * Run-level ledger coordinator. Every recorder created here shares one
 * monotonically increasing HTTP sequence and one complete run ledger. The
 * base fetch must be supplied explicitly: there is deliberately no hidden
 * globalThis.fetch fallback in this measurement path.
 */
export class E7HttpLedgerCoordinator {
  readonly state: E7HttpLedgerSharedState = { nextSequence: 0, entries: [] };

  constructor(readonly baseFetch: typeof fetch) {}

  recorder(args: { rowKey: string; consultKey?: string; cap?: number }): E7FetchRecorder {
    return new E7FetchRecorder({ ...args, baseFetch: this.baseFetch, shared: this.state });
  }
}

/**
 * Actual-fetch recorder and fail-closed cap. The wrapper is deliberately at
 * the fetch seam because schema fallback happens inside one provider call.
 * Non-generation requests use the same wrapper and are classified as control
 * plane, so /props, health probes, model-list probes, and shutdown checks do
 * not become hidden extra HTTP traffic. A recorder has no default unrecorded
 * fetch path: its base fetch is explicit, and live batch gates require the
 * shared run-level sequence to be complete.
 */
export class E7FetchRecorder {
  readonly entries: E7HttpLedgerEntry[] = [];
  private localSequence = 0;
  private inferenceCount = 0;

  constructor(args: {
    rowKey: string;
    consultKey?: string;
    cap?: number;
    baseFetch: typeof fetch;
    shared?: E7HttpLedgerSharedState;
  }) {
    if (!args.baseFetch) throw new Error("e7 fetch recorder requires an explicit baseFetch; no unrecorded default exists");
    this.rowKey = args.rowKey;
    this.consultKey = args.consultKey ?? null;
    this.cap = args.cap ?? E7_TRANSPORT_SEMANTICS.inferenceHttpCapPerRow;
    this.baseFetch = args.baseFetch;
    this.shared = args.shared ?? null;
  }

  private readonly rowKey: string;
  private readonly consultKey: string | null;
  private readonly cap: number;
  private readonly baseFetch: typeof fetch;
  private readonly shared: E7HttpLedgerSharedState | null;

  get capTripped(): boolean {
    return this.entries.some((entry) => entry.outcome === "cap_refused_before_transmission");
  }

  get inferenceHttpCount(): number {
    return this.inferenceCount;
  }

  private nextSequence(): number {
    if (this.shared) return ++this.shared.nextSequence;
    return ++this.localSequence;
  }

  private record(entry: E7HttpLedgerEntry): void {
    this.entries.push(entry);
    this.shared?.entries.push(entry);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const sequence = this.nextSequence();
    const url = input instanceof Request ? input.url : String(input);
    const pathname = new URL(url).pathname;
    const plane = pathname.endsWith("/chat/completions") ? "inference" : "control_plane";
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const requestBytes = await bodyBytesFrom(input, init);
    const requestMetadata = parseRequestMetadata(requestBytes);
    const startedWall = new Date();
    const started = performance.now();
    let transmittedInferenceCount = this.inferenceCount;

    if (plane === "inference") {
      this.inferenceCount++;
      transmittedInferenceCount = this.inferenceCount;
      if (this.inferenceCount > this.cap) {
        const entry: E7HttpLedgerEntry = {
          sequence,
          rowKey: this.rowKey,
          consultKey: this.consultKey,
          plane,
          url,
          method,
          startedAt: startedWall.toISOString(),
          durationMs: 0,
          requestBodySha256: sha256Hex(requestBytes),
          requestBodyBytes: requestBytes.length,
          responseStatus: null,
          responseHeaders: {},
          responseBodySha256: null,
          responseBodyBytes: null,
          responseFormatMode: responseFormatMode(requestBytes),
          ...requestMetadata,
          model: null,
          usage: null,
          controlProps: null,
          outcome: "cap_refused_before_transmission",
          errorClassification: "inference_http_cap",
          transmitted: false,
          cumulativeInferenceHttpCount: this.inferenceCount,
        };
        this.record(entry);
        throw new E7CapTrippedError(this.rowKey, this.cap);
      }
    }

    try {
      const response = await this.baseFetch(input, init);
      const clone = response.clone();
      let responseBytes: Uint8Array | null = null;
      let captureError: string | null = null;
      try {
        responseBytes = new Uint8Array(await clone.arrayBuffer());
      } catch (error) {
        captureError = error instanceof Error ? error.message : String(error);
      }
      let model: string | null = null;
      let usage: unknown | null = null;
      let controlProps: unknown | null = null;
      if (responseBytes) {
        try {
          const parsed = JSON.parse(new TextDecoder().decode(responseBytes)) as { model?: unknown; usage?: unknown };
          model = typeof parsed.model === "string" ? parsed.model : null;
          usage = parsed.usage ?? null;
          if (plane === "control_plane" && (pathname.endsWith("/props") || pathname.endsWith("/v1/props"))) controlProps = parsed;
        } catch {
          // Non-JSON control-plane responses remain byte-recorded.
        }
      }
      this.record({
        sequence,
        rowKey: this.rowKey,
        consultKey: this.consultKey,
        plane,
        url,
        method,
        startedAt: startedWall.toISOString(),
        durationMs: Math.round(performance.now() - started),
        requestBodySha256: sha256Hex(requestBytes),
        requestBodyBytes: requestBytes.length,
        responseStatus: response.status,
        responseHeaders: headersObject(response.headers),
        responseBodySha256: responseBytes ? sha256Hex(responseBytes) : null,
        responseBodyBytes: responseBytes ? responseBytes.length : null,
        responseFormatMode: responseFormatMode(requestBytes),
        ...requestMetadata,
        model,
        usage,
        controlProps,
        outcome: captureError ? "transport_error" : "response",
        errorClassification: captureError ? `response_body_capture:${captureError}` : response.ok ? null : `http_${response.status}`,
        transmitted: true,
        cumulativeInferenceHttpCount: transmittedInferenceCount,
      });
      return response;
    } catch (error) {
      this.record({
        sequence,
        rowKey: this.rowKey,
        consultKey: this.consultKey,
        plane,
        url,
        method,
        startedAt: startedWall.toISOString(),
        durationMs: Math.round(performance.now() - started),
        requestBodySha256: sha256Hex(requestBytes),
        requestBodyBytes: requestBytes.length,
        responseStatus: null,
        responseHeaders: {},
        responseBodySha256: null,
        responseBodyBytes: null,
        responseFormatMode: responseFormatMode(requestBytes),
        ...requestMetadata,
        model: null,
        usage: null,
        controlProps: null,
        outcome: "transport_error",
        errorClassification: error instanceof Error ? `${error.name}:${error.message}` : String(error),
        transmitted: true,
        cumulativeInferenceHttpCount: transmittedInferenceCount,
      });
      throw error;
    }
  };
}

export type ProviderInvocationRecord = {
  rowKey: string;
  invocationIndex: number;
  agentId: string;
  invocationKind: "initial" | "guard_retry";
  inputSha256: string;
  promptSha256: string;
  promptVersion: string;
  promptTemplateVersion: string;
  prompt: { system: string; user: string };
  outcome: "success" | "error";
  error: string | null;
  contentSha256: string | null;
  model: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
};

/** Provider-level invocation ledger. A correction prompt is a guard retry; schema fallback remains below this layer and appears only in the HTTP ledger. */
export function recordingProviderFactory(args: {
  rowKey: string;
  innerFactory: (llmConfig: LLMConfig, agentId: string) => LLMProvider;
  ledger: ProviderInvocationRecord[];
  inputHash?: (input: AgentRuntimeInput) => string;
}): (llmConfig: LLMConfig, agentId: string) => LLMProvider {
  let invocationIndex = 0;
  return (llmConfig, agentId) => {
    const inner = args.innerFactory(llmConfig, agentId);
    return {
      async generateIntent(input: AgentRuntimeInput, context: AgentRuntimeContext, prompt: BuiltPrompt): Promise<LLMProviderResult> {
        invocationIndex++;
        const index = invocationIndex;
        const base = {
          rowKey: args.rowKey,
          invocationIndex: index,
          agentId,
          invocationKind: prompt.retry === "correction" ? "guard_retry" as const : "initial" as const,
          inputSha256: args.inputHash ? args.inputHash(input) : canonicalSha256(input),
          promptSha256: canonicalSha256({ system: prompt.system, user: prompt.user }),
          promptVersion: prompt.version,
          promptTemplateVersion: prompt.templateVersion,
          prompt: { system: prompt.system, user: prompt.user },
        };
        try {
          const result = await inner.generateIntent(input, context, prompt);
          args.ledger.push({
            ...base,
            outcome: "success",
            error: null,
            contentSha256: sha256Hex(result.content),
            model: result.model ?? null,
            usage: { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens },
          });
          return result;
        } catch (error) {
          args.ledger.push({
            ...base,
            outcome: "error",
            error: error instanceof Error ? `${error.name}:${error.message}` : String(error),
            contentSha256: null,
            model: null,
            usage: null,
          });
          throw error;
        }
      },
    };
  };
}

function sequencesContiguous(entries: readonly E7HttpLedgerEntry[]): boolean {
  if (entries.length <= 1) return true;
  const sorted = [...entries].map((entry) => entry.sequence).sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) if (sorted[i] !== sorted[i - 1]! + 1) return false;
  return true;
}

export function summarizeHttpLedger(entries: readonly E7HttpLedgerEntry[]) {
  return {
    total: entries.length,
    inference: entries.filter((entry) => entry.plane === "inference").length,
    controlPlane: entries.filter((entry) => entry.plane === "control_plane").length,
    transmitted: entries.filter((entry) => entry.transmitted).length,
    capRefusals: entries.filter((entry) => entry.outcome === "cap_refused_before_transmission").length,
    sequenceContiguous: sequencesContiguous(entries),
    byResponseFormat: {
      json_schema: entries.filter((entry) => entry.responseFormatMode === "json_schema").length,
      json_object: entries.filter((entry) => entry.responseFormatMode === "json_object").length,
      other: entries.filter((entry) => entry.responseFormatMode === "other").length,
      none: entries.filter((entry) => entry.responseFormatMode === "none").length,
      unknown: entries.filter((entry) => entry.responseFormatMode === "unknown").length,
    },
  };
}
