/**
 * Pure measurement row-execution workload boundary.
 *
 * This package is machinery only. It never opens or closes host evidence rows,
 * never writes append-only evidence output, never resolves provider transport
 * from the environment, and never spawns processes. The only model-call egress
 * is the explicit HostWitnessEndpoint capability supplied by the host.
 */

import { createHash } from "node:crypto";
import {
  EVAL_MEASUREMENT_SURFACE,
  MeasurementScenarioRunner,
  OPERATOR_EVENT_TYPES,
} from "@perfectman/eval/measurement";
import type {
  EngineAblation,
  HoldConsultCounts,
  RoleplayScenario,
  RunnerOpts,
  RunnerPersonaRegistry,
  ScenarioRunArtifact,
} from "@perfectman/eval/measurement";
import { SERVER_MEASUREMENT_SURFACE } from "@perfectman/server/measurement";
import type {
  LLMConfig,
  LLMProvider,
  RepetitionPolicy,
} from "@perfectman/server/measurement";

export const MEASUREMENT_WORKLOAD_CONTRACT = Object.freeze({
  kind: "perfectman-measurement-workload-contract",
  schemaVersion: 1,
  artifactStatus: "machinery-only-non-evidence",
} as const);

export type MeasurementRowKey = {
  experimentId: string;
  /**
   * Allocation label only. A single-row workload has no independent executable
   * arm input to compare against this field; behavioral arm differences must be
   * represented explicitly in scenario/execution (for example an ablation).
   */
  arm: string;
  sceneId: string;
  /**
   * Allocation label only. It is canonical row identity, not an independently
   * executable replication dimension; replication behavior must be explicit in
   * scenario/execution and seed binding.
   */
  replicate: number;
  modelId: string;
  seed: number;
};

export type MeasurementExecutionSpec = {
  llmMode: "mock" | "local";
  maxCallsPerRow: number;
  pulseLimit?: number;
  /** Required sampling seed. It must exactly equal both rowKey.seed and scenario.seed; there is no omitted/default seed path. */
  seed: number;
  ablation?: EngineAblation;
  /** Exact key of the single registered executable stepWrap capability. The function itself is never serialized into the manifest. */
  stepWrapCapabilityId?: string;
  /** Exact key of the single registered repetition-policy capability. The object itself is never serialized into the manifest. */
  repetitionCapabilityId?: string;
};

export type MeasurementInputManifest = {
  kind: "perfectman-measurement-workload-manifest";
  schemaVersion: 1;
  artifactStatus: "machinery-only-non-evidence";
  rowKey: MeasurementRowKey;
  scenario: RoleplayScenario;
  personas: RunnerPersonaRegistry;
  execution: MeasurementExecutionSpec;
};

export type MeasurementCallRequest = {
  kind: "perfectman-measurement-call-request";
  schemaVersion: 1;
  rowId: string;
  ordinal: number;
  agentId: string;
  pulseIndex: number;
  prompt: {
    system: string;
    user: string;
    userImages?: readonly unknown[];
    inputTokensEstimate: number;
    purpose: string;
    version: string;
    templateVersion: string;
  };
  model: {
    providerType: LLMConfig["providerType"];
    modelName: string;
    maxInputTokens: number;
    maxOutputTokens: number;
    temperature: number;
    timeoutMs: number;
    retryCount: number;
    responseFormatJson?: boolean;
    responseFormatJsonSchema?: boolean;
    extraBody?: Record<string, unknown>;
  };
};

export type MeasurementCallResult = {
  kind: "perfectman-measurement-call-result";
  schemaVersion: 1;
  rowId: string;
  ordinal: number;
  content: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
  latencyMs: number;
  /** Provider-reported actual execution model; may legitimately differ after routing/fallback. */
  model: string;
  /** Optional reporter metadata. When present it must exactly equal the row-bound request model. */
  requestedModel?: string;
  /** Provider-reported routed model; may legitimately differ from the request. */
  routedModel?: string;
  fallbackAttempts?: number;
  finishReason?: string;
};

/**
 * Host-side witness abstraction. The endpoint object deliberately has no URL,
 * token, filesystem, process, open-row, close-row, or append method.
 */
export type HostWitnessEndpoint = {
  complete(request: MeasurementCallRequest): Promise<MeasurementCallResult>;
};

export type MeasurementScenarioExecutionInput = {
  rowId: string;
  rowKey: MeasurementRowKey;
  scenario: RoleplayScenario;
  personas: RunnerPersonaRegistry;
  execution: MeasurementExecutionSpec;
  runnerOptions: RunnerOpts;
};

export type MeasurementScenarioExecutor = (
  input: MeasurementScenarioExecutionInput,
) => Promise<ScenarioRunArtifact>;

export type MeasurementWorkloadCapabilities = {
  witness: HostWitnessEndpoint;
  /** Fixture/test seam. Production measurement wiring omits this and uses MeasurementScenarioRunner. */
  executeScenario?: MeasurementScenarioExecutor;
  /**
   * Keyed executable registrations. A capability is active only when the manifest
   * names exactly its registration key; omitted ids activate nothing and foreign
   * or additional registrations fail closed. Function/object capabilities are
   * executable host input and are not byte-hashable canonical JSON.
   */
  stepWrapCapabilities?: Readonly<Record<string, RunnerOpts["stepWrap"]>>;
  repetitionCapabilities?: Readonly<Record<string, RepetitionPolicy>>;
};

export type MeasurementRowExecutionResult = {
  kind: "perfectman-measurement-row-result";
  schemaVersion: 1;
  artifactStatus: "machinery-only-non-evidence";
  rowId: string;
  rowKey: MeasurementRowKey;
  scenarioId: string;
  consultCounts: {
    byAgent: Record<string, number>;
    total: number;
    hold?: HoldConsultCounts;
  };
  witness: {
    callsAccepted: number;
    maxCallsPerRow: number;
  };
  surfaces: {
    server: typeof SERVER_MEASUREMENT_SURFACE;
    eval: typeof EVAL_MEASUREMENT_SURFACE;
    workload: typeof MEASUREMENT_WORKLOAD_CONTRACT;
  };
  artifact: ScenarioRunArtifact;
};

export type MeasurementWorkloadErrorCode =
  | "invalid_manifest"
  | "invalid_capability"
  | "invalid_witness_request"
  | "invalid_witness_result"
  | "witness_row_mismatch"
  | "witness_model_mismatch"
  | "witness_seed_mismatch"
  | "witness_ordinal_mismatch"
  | "call_cap_exceeded"
  | "witness_endpoint_error"
  | "invalid_scenario_artifact"
  | "executor_error";

export class MeasurementWorkloadError extends Error {
  constructor(
    readonly code: MeasurementWorkloadErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MeasurementWorkloadError";
  }
}

const ROW_KEY_KEYS = ["experimentId", "arm", "sceneId", "replicate", "modelId", "seed"] as const;
const MANIFEST_KEYS = ["kind", "schemaVersion", "artifactStatus", "rowKey", "scenario", "personas", "execution"] as const;
const EXECUTION_KEYS = ["llmMode", "maxCallsPerRow", "pulseLimit", "seed", "ablation", "stepWrapCapabilityId", "repetitionCapabilityId"] as const;
const CAPABILITY_KEYS = ["witness", "executeScenario", "stepWrapCapabilities", "repetitionCapabilities"] as const;
const WITNESS_KEYS = ["complete"] as const;
const RESULT_KEYS = ["kind", "schemaVersion", "rowId", "ordinal", "content", "usage", "latencyMs", "model", "requestedModel", "routedModel", "fallbackAttempts", "finishReason"] as const;
const USAGE_KEYS = ["inputTokens", "outputTokens"] as const;
const SCENARIO_ARTIFACT_REQUIRED_KEYS = [
  "scenarioId",
  "events",
  "agentStates",
  "llmCalls",
  "fallbackCount",
  "operatorFailures",
  "probeResults",
  "signalResults",
  "passedSignals",
  "totalSignals",
  "latencyMs",
  "pulseResults",
  "promptVersions",
  "templateVersions",
] as const;
const SCENARIO_ARTIFACT_OPTIONAL_KEYS = [
  "recoveredFallbacks",
  "fallbackNoOps",
  "operatorEventCounts",
  "llmFailures",
  "memoryProposals",
  "holdConsults",
  "skippedSignals",
  "providerCalls",
] as const;
const SCENARIO_ARTIFACT_KEYS = [...SCENARIO_ARTIFACT_REQUIRED_KEYS, ...SCENARIO_ARTIFACT_OPTIONAL_KEYS] as const;
const OPERATOR_EVENT_TYPE_SET = new Set<string>(OPERATOR_EVENT_TYPES);

export function canonicalJson(value: unknown): string {
  return canonicalize(value);
}

function canonicalize(value: unknown): string {
  if (value === undefined) throw new Error("canonical JSON rejects undefined input; omit optional keys before execution");
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical JSON rejects non-finite numbers");
    // Exact canonical semantics do not silently collapse the ECMAScript -0/0
    // distinction after the fact: negative zero is outside the accepted input
    // contract rather than an undocumented collision with positive zero.
    if (Object.is(value, -0)) throw new Error("canonical JSON rejects negative zero");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const ownNames = Object.getOwnPropertyNames(value);
    const hiddenKeys = ownNames.filter((key) => key !== "length" && Object.getOwnPropertyDescriptor(value, key)?.enumerable !== true);
    if (hiddenKeys.length > 0) {
      throw new Error("canonical JSON rejects arrays with hidden non-enumerable string-keyed properties");
    }
    const extraKeys = ownNames.filter((key) => key !== "length" && (!/^(?:0|[1-9][0-9]*)$/u.test(key) || Number(key) >= value.length));
    if (extraKeys.length > 0 || Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error("canonical JSON rejects arrays with non-index or symbol-keyed properties");
    }
    const parts: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new Error("canonical JSON rejects sparse arrays");
      parts.push(canonicalize(value[index]));
    }
    return `[${parts.join(",")}]`;
  }
  if (isPlainObject(value)) {
    if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("canonical JSON rejects symbol-keyed object input");
    const ownNames = Object.getOwnPropertyNames(value);
    if (ownNames.some((key) => Object.getOwnPropertyDescriptor(value, key)?.enumerable !== true)) {
      throw new Error("canonical JSON rejects objects with hidden non-enumerable string-keyed properties");
    }
    // Legacy measurement-runtime compatibility uses JavaScript's deterministic
    // UTF-16 code-unit sort here. Changing it to UTF-8 byte order would change
    // row-id digests for non-ASCII keys, so this ordering is intentional.
    const keys = ownNames.sort();
    const parts: string[] = [];
    for (const key of keys) {
      parts.push(`${JSON.stringify(key)}:${canonicalize(value[key])}`);
    }
    return `{${parts.join(",")}}`;
  }
  if (typeof value === "object") throw new Error("canonical JSON rejects non-plain object input such as Date, Map, Set, or class instances");
  throw new Error(`canonical JSON rejects ${typeof value}`);
}

/** Deterministic row identity compatible in shape with the measurement-runtime row-key digest contract. */
export function measurementRowId(rowKey: MeasurementRowKey): string {
  validateRowKey(rowKey);
  return `row-${createHash("sha256").update(canonicalJson(rowKey), "utf8").digest("hex").slice(0, 32)}`;
}

export async function executeMeasurementRow(
  manifest: MeasurementInputManifest,
  capabilities: MeasurementWorkloadCapabilities,
): Promise<MeasurementRowExecutionResult> {
  const validated = validateMeasurementInputManifest(manifest);
  validateCapabilities(validated, capabilities);
  const rowId = measurementRowId(validated.rowKey);
  const witnessState: WitnessSerializationState = { ordinal: 0, queue: Promise.resolve() };
  const providerFactory = (llmConfig: LLMConfig, agentId: string): LLMProvider => {
    if (llmConfig.modelName !== validated.rowKey.modelId) {
      throw new MeasurementWorkloadError(
        "witness_model_mismatch",
        `row ${rowId} model ${validated.rowKey.modelId} cannot issue witness calls for runtime model ${llmConfig.modelName}`,
        { rowId, rowModelId: validated.rowKey.modelId, runtimeModelName: llmConfig.modelName },
      );
    }
    if (isPlainObject(llmConfig.extraBody) && llmConfig.extraBody["seed"] !== undefined && llmConfig.extraBody["seed"] !== validated.rowKey.seed) {
      throw new MeasurementWorkloadError(
        "witness_seed_mismatch",
        `row ${rowId} seed ${validated.rowKey.seed} cannot issue witness calls with a divergent runtime sampling seed`,
        { rowId, rowSeed: validated.rowKey.seed, runtimeSeed: llmConfig.extraBody["seed"] },
      );
    }
    return new HostWitnessLLMProvider(capabilities.witness, rowId, validated.execution.maxCallsPerRow, witnessState, llmConfig, agentId);
  };

  const runnerOptions: RunnerOpts = {
    providerFactory,
    llmMode: validated.execution.llmMode,
    personas: validated.personas,
    modelId: validated.rowKey.modelId,
    ...(validated.execution.pulseLimit !== undefined ? { pulseLimit: validated.execution.pulseLimit } : {}),
    ...(validated.execution.seed !== undefined ? { seed: validated.execution.seed } : {}),
    ...(validated.execution.ablation !== undefined ? { ablation: validated.execution.ablation } : {}),
    ...(validated.execution.stepWrapCapabilityId !== undefined
      ? { stepWrap: capabilities.stepWrapCapabilities![validated.execution.stepWrapCapabilityId] }
      : {}),
    ...(validated.execution.repetitionCapabilityId !== undefined
      ? { repetition: capabilities.repetitionCapabilities![validated.execution.repetitionCapabilityId] }
      : {}),
  };

  const executor = capabilities.executeScenario ?? defaultMeasurementScenarioExecutor;
  return Promise.resolve()
    .then(() => executor({
      rowId,
      rowKey: validated.rowKey,
      scenario: validated.scenario,
      personas: validated.personas,
      execution: validated.execution,
      runnerOptions,
    }))
    .catch((error: unknown) => {
      if (error instanceof MeasurementWorkloadError) throw error;
      throw new MeasurementWorkloadError(
        "executor_error",
        `measurement scenario executor failed for ${rowId}: ${error instanceof Error ? error.message : String(error)}`,
        { rowId },
        { cause: error },
      );
    })
    .then((artifact) => {
      validateScenarioArtifact(artifact, validated.scenario.id, rowId);
      if (witnessState.terminalError !== undefined) {
        throw witnessState.terminalError;
      }
      return buildRowExecutionResult(rowId, validated.rowKey, artifact, validated.execution.maxCallsPerRow, witnessState.ordinal);
    });
}

export const defaultMeasurementScenarioExecutor: MeasurementScenarioExecutor = (input) =>
  MeasurementScenarioRunner.run(input.scenario, input.runnerOptions);

type WitnessSerializationState = {
  ordinal: number;
  queue: Promise<void>;
  terminalError?: Error;
};

class HostWitnessLLMProvider implements LLMProvider {
  constructor(
    private readonly witness: HostWitnessEndpoint,
    private readonly rowId: string,
    private readonly maxCallsPerRow: number,
    private readonly state: WitnessSerializationState,
    private readonly llmConfig: LLMConfig,
    private readonly agentId: string,
  ) {}

  generateIntent(
    ...args: Parameters<LLMProvider["generateIntent"]>
  ): ReturnType<LLMProvider["generateIntent"]> {
    return this.enqueueWitnessCall(() => this.generateIntentSerial(...args));
  }

  private enqueueWitnessCall<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.state.queue.then(async () => {
      if (this.state.terminalError !== undefined) throw this.state.terminalError;
      try {
        return await operation();
      } catch (error) {
        this.state.terminalError = error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    });
    this.state.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async generateIntentSerial(
    ...args: Parameters<LLMProvider["generateIntent"]>
  ): ReturnType<LLMProvider["generateIntent"]> {
    const [input, context, prompt] = args;
    const ordinal = this.state.ordinal + 1;
    if (ordinal > this.maxCallsPerRow) {
      throw new MeasurementWorkloadError(
        "call_cap_exceeded",
        `row ${this.rowId} refused call ordinal ${ordinal}: cap is ${this.maxCallsPerRow}`,
        { rowId: this.rowId, ordinal, maxCallsPerRow: this.maxCallsPerRow },
      );
    }

    const request: MeasurementCallRequest = {
      kind: "perfectman-measurement-call-request",
      schemaVersion: 1,
      rowId: this.rowId,
      ordinal,
      agentId: this.agentId,
      pulseIndex: context.pulseIndex,
      prompt: {
        system: prompt.system,
        user: prompt.user,
        ...(prompt.userImages ? { userImages: prompt.userImages } : {}),
        inputTokensEstimate: prompt.inputTokensEstimate,
        purpose: prompt.purpose,
        version: prompt.version,
        templateVersion: prompt.templateVersion,
      },
      model: measurementModelRequestFields(this.llmConfig),
    };
    validateCallRequest(request, input.agentId, this.agentId);
    this.state.ordinal = ordinal;

    let result: MeasurementCallResult;
    try {
      result = await this.witness.complete(request);
    } catch (error) {
      throw new MeasurementWorkloadError(
        "witness_endpoint_error",
        `host witness endpoint failed for ${this.rowId} call ${ordinal}: ${error instanceof Error ? error.message : String(error)}`,
        { rowId: this.rowId, ordinal },
        { cause: error },
      );
    }
    validateWitnessResult(result, this.rowId, ordinal, request.model.modelName);
    return {
      content: result.content,
      usage: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      },
      latencyMs: result.latencyMs,
      model: result.model,
      ...(result.requestedModel !== undefined ? { requestedModel: result.requestedModel } : {}),
      ...(result.routedModel !== undefined ? { routedModel: result.routedModel } : {}),
      ...(result.fallbackAttempts !== undefined ? { fallbackAttempts: result.fallbackAttempts } : {}),
      ...(result.finishReason !== undefined ? { finishReason: result.finishReason } : {}),
    };
  }
}

function measurementModelRequestFields(llmConfig: LLMConfig): MeasurementCallRequest["model"] {
  const extraBody = llmConfig.extraBody === undefined ? undefined : requireJsonObject(llmConfig.extraBody, "llmConfig.extraBody");
  if (extraBody) rejectSecretOrTransportKeys(extraBody, "llmConfig.extraBody");
  return {
    providerType: llmConfig.providerType,
    modelName: llmConfig.modelName,
    maxInputTokens: llmConfig.maxInputTokens,
    maxOutputTokens: llmConfig.maxOutputTokens,
    temperature: llmConfig.temperature,
    timeoutMs: llmConfig.timeoutMs,
    retryCount: llmConfig.retryCount,
    ...(llmConfig.responseFormatJson !== undefined ? { responseFormatJson: llmConfig.responseFormatJson } : {}),
    ...(llmConfig.responseFormatJsonSchema !== undefined ? { responseFormatJsonSchema: llmConfig.responseFormatJsonSchema } : {}),
    ...(extraBody ? { extraBody } : {}),
  };
}

function validateMeasurementInputManifest(manifest: MeasurementInputManifest): MeasurementInputManifest {
  if (!isPlainObject(manifest)) throw invalidManifest("manifest must be a plain object");
  requireExactKeys(manifest, MANIFEST_KEYS, "manifest");
  if (manifest.kind !== "perfectman-measurement-workload-manifest") throw invalidManifest(`unexpected manifest kind ${String(manifest.kind)}`);
  if (manifest.schemaVersion !== 1) throw invalidManifest(`unsupported manifest schemaVersion ${String(manifest.schemaVersion)}`);
  if (manifest.artifactStatus !== "machinery-only-non-evidence") throw invalidManifest("manifest artifactStatus must be machinery-only-non-evidence");
  validateRowKey(manifest.rowKey);
  try {
    // Execute the JSON-canonicalized manifest, not the caller's mutable object:
    // explicit undefined and every other non-JSON value fail closed before execution.
    manifest = JSON.parse(canonicalJson(manifest)) as MeasurementInputManifest;
  } catch (error) {
    throw invalidManifest(`manifest is not exact canonical JSON-serializable input: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(manifest.scenario)) throw invalidManifest("scenario must be an object");
  if (typeof manifest.scenario.id !== "string" || manifest.scenario.id.length === 0) throw invalidManifest("scenario.id must be a non-empty string");
  if (!isPlainObject(manifest.personas)) throw invalidManifest("personas must be an explicit registry object");
  if (!Array.isArray(manifest.personas.configs) || !Array.isArray(manifest.personas.packs)) {
    throw invalidManifest("personas must contain configs and packs arrays");
  }
  if (!isPlainObject(manifest.execution)) throw invalidManifest("execution must be an object");
  requireExactKeys(manifest.execution, EXECUTION_KEYS, "execution");
  if (manifest.execution.llmMode !== "mock" && manifest.execution.llmMode !== "local") {
    throw invalidManifest("execution.llmMode must be mock or local");
  }
  requirePositiveInteger(manifest.execution.maxCallsPerRow, "execution.maxCallsPerRow");
  if (manifest.execution.pulseLimit !== undefined) requirePositiveInteger(manifest.execution.pulseLimit, "execution.pulseLimit");
  requireInteger(manifest.execution.seed, "execution.seed");
  if (manifest.rowKey.sceneId !== manifest.scenario.id) {
    throw invalidManifest(`rowKey.sceneId ${manifest.rowKey.sceneId} does not exactly equal scenario.id ${manifest.scenario.id}`);
  }
  if (manifest.rowKey.seed !== manifest.scenario.seed) {
    throw invalidManifest(`rowKey.seed ${manifest.rowKey.seed} does not exactly equal scenario.seed ${String(manifest.scenario.seed)}`);
  }
  if (manifest.execution.seed !== manifest.rowKey.seed) {
    throw invalidManifest(`execution.seed ${manifest.execution.seed} does not exactly equal rowKey.seed ${manifest.rowKey.seed}`);
  }
  if (manifest.execution.stepWrapCapabilityId !== undefined && (typeof manifest.execution.stepWrapCapabilityId !== "string" || manifest.execution.stepWrapCapabilityId.length === 0)) {
    throw invalidManifest("execution.stepWrapCapabilityId must be a non-empty string");
  }
  if (manifest.execution.repetitionCapabilityId !== undefined && (typeof manifest.execution.repetitionCapabilityId !== "string" || manifest.execution.repetitionCapabilityId.length === 0)) {
    throw invalidManifest("execution.repetitionCapabilityId must be a non-empty string");
  }
  return manifest;
}

function validateCapabilities(manifest: MeasurementInputManifest, capabilities: MeasurementWorkloadCapabilities): void {
  if (!isPlainObject(capabilities)) throw new MeasurementWorkloadError("invalid_capability", "capabilities must be a plain object");
  requireExactKeys(capabilities, CAPABILITY_KEYS, "capabilities", "invalid_capability");
  if (!isPlainObject(capabilities.witness)) throw new MeasurementWorkloadError("invalid_capability", "capabilities.witness must be an object");
  requireExactKeys(capabilities.witness, WITNESS_KEYS, "capabilities.witness", "invalid_capability");
  if (typeof capabilities.witness.complete !== "function") {
    throw new MeasurementWorkloadError("invalid_capability", "capabilities.witness.complete must be a function");
  }
  if (capabilities.executeScenario !== undefined && typeof capabilities.executeScenario !== "function") {
    throw new MeasurementWorkloadError("invalid_capability", "capabilities.executeScenario must be a function");
  }
  validateKeyedCapability(
    "stepWrap",
    manifest.execution.stepWrapCapabilityId,
    capabilities.stepWrapCapabilities,
    (value) => typeof value === "function",
  );
  validateKeyedCapability(
    "repetition",
    manifest.execution.repetitionCapabilityId,
    capabilities.repetitionCapabilities,
    (value) => isPlainObject(value),
  );
}

function validateKeyedCapability(
  label: "stepWrap" | "repetition",
  manifestId: string | undefined,
  registrations: Readonly<Record<string, unknown>> | undefined,
  validValue: (value: unknown) => boolean,
): void {
  if (registrations !== undefined && !isPlainObject(registrations)) {
    throw new MeasurementWorkloadError("invalid_capability", `${label} capability registrations must be a plain keyed object`);
  }
  const keys = registrations === undefined ? [] : Object.getOwnPropertyNames(registrations).sort();
  const symbolKeys = registrations === undefined ? [] : Object.getOwnPropertySymbols(registrations);
  if (manifestId === undefined) {
    if (keys.length > 0 || symbolKeys.length > 0) {
      const symbolText = symbolKeys.map((symbol) => String(symbol)).join(", ");
      throw new MeasurementWorkloadError(
        "invalid_capability",
        `${label} capability registration(s) supplied without a manifest id: ${[...keys, symbolText].filter((part) => part.length > 0).join(", ")}`,
      );
    }
    return;
  }
  if (symbolKeys.length > 0) {
    throw new MeasurementWorkloadError(
      "invalid_capability",
      `${label} capability registration(s) include foreign symbol key(s) that cannot be authorized by the string-keyed manifest: ${symbolKeys.map((symbol) => String(symbol)).join(", ")}`,
    );
  }
  if (registrations === undefined || !Object.hasOwn(registrations, manifestId)) {
    throw new MeasurementWorkloadError("invalid_capability", `manifest names ${label} capability ${manifestId} but that exact registration key was not supplied`);
  }
  const foreign = keys.filter((key) => key !== manifestId);
  if (foreign.length > 0) {
    throw new MeasurementWorkloadError("invalid_capability", `${label} capability registration(s) not authorized by the manifest: ${foreign.join(", ")}`);
  }
  if (!validValue(registrations[manifestId])) {
    throw new MeasurementWorkloadError("invalid_capability", `${label} capability ${manifestId} has an invalid executable value`);
  }
}

function validateCallRequest(request: MeasurementCallRequest, inputAgentId: string, providerAgentId: string): void {
  if (inputAgentId !== providerAgentId) {
    throw new MeasurementWorkloadError(
      "invalid_witness_request",
      `provider agent ${providerAgentId} received input for ${inputAgentId}`,
      { rowId: request.rowId, ordinal: request.ordinal },
    );
  }
  try {
    canonicalJson(request);
  } catch (error) {
    throw new MeasurementWorkloadError(
      "invalid_witness_request",
      `witness request is not canonical JSON-serializable: ${error instanceof Error ? error.message : String(error)}`,
      { rowId: request.rowId, ordinal: request.ordinal },
    );
  }
  rejectSecretOrTransportKeys(request, "witness request");
}

function validateWitnessResult(result: MeasurementCallResult, rowId: string, ordinal: number, requestedModel: string): void {
  if (!isPlainObject(result)) throw new MeasurementWorkloadError("invalid_witness_result", "witness result must be a plain object", { rowId, ordinal });
  requireExactKeys(result, RESULT_KEYS, "witness result", "invalid_witness_result");
  if (result.kind !== "perfectman-measurement-call-result" || result.schemaVersion !== 1) {
    throw new MeasurementWorkloadError("invalid_witness_result", "witness result kind/schemaVersion mismatch", { rowId, ordinal });
  }
  if (result.rowId !== rowId) {
    throw new MeasurementWorkloadError("witness_row_mismatch", `witness result row ${String(result.rowId)} does not match ${rowId}`, { rowId, ordinal });
  }
  if (result.ordinal !== ordinal) {
    throw new MeasurementWorkloadError("witness_ordinal_mismatch", `witness result ordinal ${String(result.ordinal)} does not match ${ordinal}`, { rowId, ordinal });
  }
  if (typeof result.content !== "string" || typeof result.model !== "string") {
    throw new MeasurementWorkloadError("invalid_witness_result", "witness result content/model must be strings", { rowId, ordinal });
  }
  if (!isPlainObject(result.usage)) throw new MeasurementWorkloadError("invalid_witness_result", "witness result usage must be an object", { rowId, ordinal });
  requireExactKeys(result.usage, USAGE_KEYS, "witness result usage", "invalid_witness_result");
  requireNonnegativeNumber(result.usage.inputTokens, "usage.inputTokens", rowId, ordinal);
  requireNonnegativeNumber(result.usage.outputTokens, "usage.outputTokens", rowId, ordinal);
  requireNonnegativeNumber(result.latencyMs, "latencyMs", rowId, ordinal);
  for (const key of ["requestedModel", "routedModel", "finishReason"] as const) {
    if (result[key] !== undefined && typeof result[key] !== "string") {
      throw new MeasurementWorkloadError("invalid_witness_result", `witness result ${key} must be a string when present`, { rowId, ordinal });
    }
  }
  // requestedModel is optional in the wire schema because some witness
  // implementations genuinely do not report it. When it is present, however,
  // it is a claim about the configured request rather than observed routing,
  // so it must exactly equal the row-bound request model. model/routedModel
  // remain unbound here because legitimate providers may report routed or
  // fallback execution names.
  if (result.requestedModel !== undefined && result.requestedModel !== requestedModel) {
    throw new MeasurementWorkloadError(
      "invalid_witness_result",
      `witness result requestedModel ${result.requestedModel} does not exactly equal request model ${requestedModel}`,
      { rowId, ordinal },
    );
  }
  if (result.fallbackAttempts !== undefined && (!Number.isSafeInteger(result.fallbackAttempts) || result.fallbackAttempts < 0)) {
    throw new MeasurementWorkloadError("invalid_witness_result", "witness result fallbackAttempts must be a nonnegative safe integer when present", { rowId, ordinal });
  }
}

function validateScenarioArtifact(artifact: ScenarioRunArtifact, scenarioId: string, rowId: string): void {
  const fail = (message: string): never => {
    throw new MeasurementWorkloadError("invalid_scenario_artifact", message, { rowId });
  };
  if (!isPlainObject(artifact)) {
    fail("scenario executor did not return a plain object");
  }
  requireExactKeys(artifact, SCENARIO_ARTIFACT_KEYS, "scenario artifact", "invalid_scenario_artifact");
  for (const key of SCENARIO_ARTIFACT_REQUIRED_KEYS) {
    if (!Object.hasOwn(artifact, key)) fail(`scenario artifact missing required core key ${key}`);
  }
  if (typeof artifact.scenarioId !== "string" || artifact.scenarioId.length === 0) {
    fail("scenario artifact scenarioId must be a non-empty string");
  }
  if (artifact.scenarioId !== scenarioId) {
    fail(`scenario artifact id ${String(artifact.scenarioId)} does not match manifest scenario ${scenarioId}`);
  }
  const denseArray = (value: unknown): value is unknown[] => {
    if (!Array.isArray(value)) return false;
    if (Object.getOwnPropertySymbols(value).length > 0) return false;
    const ownNames = Object.getOwnPropertyNames(value);
    if (ownNames.some((key) => key !== "length" && Object.getOwnPropertyDescriptor(value, key)?.enumerable !== true)) return false;
    if (ownNames.some((key) => key !== "length" && (!/^(?:0|[1-9][0-9]*)$/u.test(key) || Number(key) >= value.length))) return false;
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) return false;
    }
    return true;
  };
  if (!denseArray(artifact.events) || !denseArray(artifact.probeResults) || !denseArray(artifact.signalResults)) {
    fail("scenario artifact events/probeResults/signalResults must be dense arrays");
  }
  if (!denseArray(artifact.promptVersions) || !denseArray(artifact.templateVersions)
    || !artifact.promptVersions.every((entry) => typeof entry === "string")
    || !artifact.templateVersions.every((entry) => typeof entry === "string")) {
    fail("scenario artifact promptVersions/templateVersions must be dense string arrays");
  }
  if (!(artifact.agentStates instanceof Map) || !(artifact.llmCalls instanceof Map)) {
    fail("scenario artifact agentStates/llmCalls must be Maps");
  }
  // Map entries are the core artifact data. Own properties on the Map objects
  // themselves are foreign expandos even when hidden or symbol-keyed; accepting
  // them would let non-artifact state survive the exactness boundary.
  for (const [label, map] of [["agentStates", artifact.agentStates], ["llmCalls", artifact.llmCalls]] as const) {
    const ownKeys = [...Object.getOwnPropertyNames(map), ...Object.getOwnPropertySymbols(map)];
    if (ownKeys.length > 0) {
      fail(`scenario artifact ${label} Map has foreign own expando key(s): ${ownKeys.map((key) => String(key)).join(", ")}`);
    }
  }
  for (const key of artifact.agentStates.keys()) {
    if (typeof key !== "string") fail("scenario artifact agentStates has a non-string key");
  }
  for (const key of artifact.llmCalls.keys()) {
    if (typeof key !== "string") fail("scenario artifact llmCalls has a non-string key");
  }
  const nonnegativeInteger = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
  for (const key of ["fallbackCount", "operatorFailures", "passedSignals", "totalSignals", "pulseResults"] as const) {
    if (!nonnegativeInteger(artifact[key])) fail(`scenario artifact ${key} must be a nonnegative safe integer`);
  }
  if (typeof artifact.latencyMs !== "number" || !Number.isFinite(artifact.latencyMs) || artifact.latencyMs < 0) {
    fail("scenario artifact latencyMs must be a nonnegative finite number");
  }
  for (const key of ["recoveredFallbacks", "fallbackNoOps", "skippedSignals", "providerCalls"] as const) {
    if (artifact[key] !== undefined && !nonnegativeInteger(artifact[key])) {
      fail(`scenario artifact ${key} must be a nonnegative safe integer when present`);
    }
  }
  if (artifact.llmFailures !== undefined && !denseArray(artifact.llmFailures)) {
    fail("scenario artifact llmFailures must be a dense array when present");
  }
  if (artifact.operatorEventCounts !== undefined) {
    if (!isPlainObject(artifact.operatorEventCounts)) fail("scenario artifact operatorEventCounts must be a plain object when present");
    const operatorEventCounts = artifact.operatorEventCounts as Record<string, unknown>;
    const operatorCountSymbols = Object.getOwnPropertySymbols(operatorEventCounts);
    if (operatorCountSymbols.length > 0) {
      fail(`scenario artifact operatorEventCounts has foreign own symbol key(s): ${operatorCountSymbols.map((symbol) => String(symbol)).join(", ")}`);
    }
    const operatorCountKeys = Object.getOwnPropertyNames(operatorEventCounts);
    const foreignOperatorEvents = operatorCountKeys.filter((key) => !OPERATOR_EVENT_TYPE_SET.has(key));
    if (foreignOperatorEvents.length > 0) {
      fail(`scenario artifact operatorEventCounts has foreign operator event key(s): ${foreignOperatorEvents.sort().join(", ")}`);
    }
    if (operatorCountKeys.some((key) => !nonnegativeInteger(operatorEventCounts[key]))) {
      fail("scenario artifact operatorEventCounts values must be nonnegative safe integers");
    }
  }
  if (artifact.memoryProposals !== undefined) {
    if (!isPlainObject(artifact.memoryProposals)) fail("scenario artifact memoryProposals must be a plain object when present");
    requireExactKeys(artifact.memoryProposals, ["accepted", "dropped"], "scenario artifact memoryProposals", "invalid_scenario_artifact");
    if (!nonnegativeInteger(artifact.memoryProposals.accepted) || !nonnegativeInteger(artifact.memoryProposals.dropped)) {
      fail("scenario artifact memoryProposals must have nonnegative integer accepted/dropped counts when present");
    }
  }
  if (artifact.holdConsults !== undefined) {
    if (!isPlainObject(artifact.holdConsults)) fail("scenario artifact holdConsults must be a plain object when present");
    requireExactKeys(artifact.holdConsults, ["total", "voiced", "broke"], "scenario artifact holdConsults", "invalid_scenario_artifact");
    if (!nonnegativeInteger(artifact.holdConsults.total)
      || !nonnegativeInteger(artifact.holdConsults.voiced)
      || !nonnegativeInteger(artifact.holdConsults.broke)) {
      fail("scenario artifact holdConsults must have nonnegative integer total/voiced/broke counts when present");
    }
  }
}

function buildRowExecutionResult(
  rowId: string,
  rowKey: MeasurementRowKey,
  artifact: ScenarioRunArtifact,
  maxCallsPerRow: number,
  callsAccepted: number,
): MeasurementRowExecutionResult {
  const byAgent: Record<string, number> = {};
  let total = 0;
  for (const [agentId, count] of artifact.llmCalls) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new MeasurementWorkloadError("invalid_scenario_artifact", `llm call count for ${agentId} is not a nonnegative integer`, { rowId });
    }
    byAgent[agentId] = count;
    total += count;
  }
  return {
    kind: "perfectman-measurement-row-result",
    schemaVersion: 1,
    artifactStatus: "machinery-only-non-evidence",
    rowId,
    rowKey,
    scenarioId: artifact.scenarioId,
    consultCounts: {
      byAgent,
      total,
      ...(artifact.holdConsults ? { hold: artifact.holdConsults } : {}),
    },
    witness: { callsAccepted, maxCallsPerRow },
    surfaces: {
      server: SERVER_MEASUREMENT_SURFACE,
      eval: EVAL_MEASUREMENT_SURFACE,
      workload: MEASUREMENT_WORKLOAD_CONTRACT,
    },
    artifact,
  };
}

function validateRowKey(rowKey: MeasurementRowKey): void {
  if (!isPlainObject(rowKey)) throw invalidManifest("rowKey must be a plain object");
  requireExactKeys(rowKey, ROW_KEY_KEYS, "rowKey");
  for (const key of ["experimentId", "arm", "sceneId", "modelId"] as const) {
    if (typeof rowKey[key] !== "string" || rowKey[key].length === 0) throw invalidManifest(`rowKey.${key} must be a non-empty string`);
  }
  requireInteger(rowKey.replicate, "rowKey.replicate");
  requireInteger(rowKey.seed, "rowKey.seed");
}

function invalidManifest(message: string): MeasurementWorkloadError {
  return new MeasurementWorkloadError("invalid_manifest", message);
}

function requireExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
  code: "invalid_manifest" | "invalid_capability" | "invalid_witness_result" | "invalid_scenario_artifact" = "invalid_manifest",
): void {
  // Exact-shape validation must see hidden own string and symbol keys too;
  // otherwise a non-enumerable foreign field could bypass the same boundary
  // that rejects its enumerable spelling. Allowed optional keys are still
  // type-checked by the caller when present.
  const symbols = Object.getOwnPropertySymbols(value);
  if (symbols.length > 0) {
    throw new MeasurementWorkloadError(code, `${label} has foreign own symbol key(s): ${symbols.map((symbol) => String(symbol)).join(", ")}`);
  }
  const keys = Object.getOwnPropertyNames(value).sort();
  const want = [...allowed].sort();
  const extra = keys.filter((key) => !want.includes(key));
  if (extra.length > 0) {
    throw new MeasurementWorkloadError(code, `${label} has foreign key(s): ${extra.join(", ")}`);
  }
}

function requirePositiveInteger(value: unknown, label: string): void {
  requireInteger(value, label);
  if ((value as number) <= 0) throw invalidManifest(`${label} must be positive`);
}

function requireInteger(value: unknown, label: string): void {
  if (!Number.isSafeInteger(value)) throw invalidManifest(`${label} must be a safe integer`);
}

function requireNonnegativeNumber(value: unknown, label: string, rowId: string, ordinal: number): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new MeasurementWorkloadError("invalid_witness_result", `${label} must be a nonnegative finite number`, { rowId, ordinal });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function requireJsonObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new MeasurementWorkloadError("invalid_witness_request", `${label} must be a plain object`);
  try {
    canonicalJson(value);
  } catch (error) {
    throw new MeasurementWorkloadError("invalid_witness_request", `${label} is not canonical JSON-serializable: ${error instanceof Error ? error.message : String(error)}`);
  }
  return value;
}

function normalizedKeyText(key: string): string {
  return key.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/gu, "");
}

function isSecretOrTransportKey(key: string): boolean {
  // Unicode compatibility normalization (NFKC), lowercasing, and contiguous
  // ASCII alphanumeric reduction intentionally ignore compatibility,
  // camel/snake/uppercase, and delimiter boundaries. Provider wire authority is
  // not measurement data, so ordinary compounds such as OPENAI_BASEURL,
  // openai_baseurl, apiendpoint, APIENDPOINT, baseuri, BASEURI, and their
  // fullwidth compatibility variants reduce to forbidden url/uri/endpoint
  // substrings. Ordinary provider authority compounds are included even when
  // they do not contain url/uri/endpoint as a contiguous substring: auth,
  // api_base/apiBase/openaiApiBase, basePath, host/openaiHost,
  // server/origin/domain/port authority compounds, and provider-suffixed
  // credential containers such as openaiKey or anthropicKey. Accepted
  // measurement token metadata is limited to exactly the schema spellings
  // inputTokensEstimate, maxInputTokens, and maxOutputTokens. Those narrow
  // exceptions do not generalize: bare tokens, accessTokens, refreshTokens,
  // tokenCount, and every other token-containing spelling fail closed because
  // they are ambiguous credential/material containers in a provider-wire
  // object. Broad substring rejection is intentional here: benign-looking
  // security is rejected because it contains uri, imageUrl is rejected although
  // this repository's actual image input uses mediaType/base64, author-like
  // spellings are rejected because they contain auth, every key-containing
  // spelling is treated as a possible credential container, singular and plural
  // credential spellings are rejected, and base-containing spellings are treated
  // as possible provider base/endpoint authority. The boundary prefers these
  // visible false positives over transport or credential aliasing.
  if (key === "inputTokensEstimate" || key === "maxInputTokens" || key === "maxOutputTokens") return false;
  const normalized = normalizedKeyText(key);
  if (normalized.includes("secret") || normalized.includes("password") || normalized.includes("auth")) return true;
  if (normalized.includes("credential") || normalized.includes("bearer")) return true;
  if (normalized.includes("key")) return true;
  if (normalized.includes("token")) return true;
  // Session/credential material is not limited to password/token spellings:
  // cookies, session identifiers, JWTs/assertions, passphrases/passcodes, and
  // certificate/PEM containers can all carry wire authority or bearer-equivalent
  // material. Proxy/socket/websocket spellings are transport-authority surfaces
  // even when they do not contain a URL/endpoint substring. The same NFKC and
  // delimiter-insensitive normalization policy applies to these families.
  for (const family of [
    "cookie",
    "session",
    "jwt",
    "assertion",
    "passphrase",
    "passcode",
    "cert",
    "pem",
    "proxy",
    "socket",
    "websocket",
  ]) {
    if (normalized.includes(family)) return true;
  }
  if (normalized.includes("url") || normalized.includes("uri") || normalized.includes("endpoint")) return true;
  if (normalized.includes("base") || normalized.includes("host")) return true;
  if (normalized.includes("server") || normalized.includes("origin") || normalized.includes("domain") || normalized.includes("port")) return true;
  return false;
}

function rejectSecretOrTransportKeys(value: unknown, label: string, path = ""): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectSecretOrTransportKeys(entry, label, `${path}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (isSecretOrTransportKey(key)) {
      throw new MeasurementWorkloadError(
        "invalid_witness_request",
        `${label} contains forbidden transport/secret key ${childPath}`,
      );
    }
    rejectSecretOrTransportKeys(entry, label, childPath);
  }
}
