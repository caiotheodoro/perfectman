import { describe, expect, it } from "vitest";
import type {
  LLMConfig,
  LLMProvider,
} from "@perfectman/server/measurement";
import { MeasurementScenarioRunner, scenarioToConfig as measurementScenarioToConfig } from "@perfectman/eval/measurement";
import type {
  RunnerOpts,
  ScenarioRunArtifact,
} from "@perfectman/eval/measurement";
import { agent as seededAgent, getPersonaById, getPersonaPackById, getScenario, scene } from "@perfectman/shared";
import {
  canonicalJson,
  executeMeasurementRow,
  MeasurementWorkloadError,
  measurementRowId,
  type HostWitnessEndpoint,
  type MeasurementInputManifest,
  type MeasurementCallRequest,
  type MeasurementCallResult,
} from "./index.js";

const rowKey = {
  experimentId: "fixture-experiment",
  arm: "engine",
  sceneId: "scene-fixture",
  replicate: 0,
  modelId: "fixture-model",
  seed: 42,
} as const;

function fixtureManifest(maxCallsPerRow = 6): MeasurementInputManifest {
  return {
    kind: "perfectman-measurement-workload-manifest",
    schemaVersion: 1,
    artifactStatus: "machinery-only-non-evidence",
    rowKey,
    scenario: scene({
      id: "scene-fixture",
      category: "calibration",
      name: "Fixture scene",
      description: "Machinery-only structural fixture scene.",
      agents: [seededAgent("agent-a", "persona-a"), seededAgent("agent-b", "persona-b")],
      expectedSignals: [],
      pulseCount: 1,
      seedVariants: 1,
      seed: 42,
    }),
    personas: { configs: [], packs: [] },
    execution: { llmMode: "mock", maxCallsPerRow, pulseLimit: 1, seed: 42 },
  };
}

function fixtureArtifact(): ScenarioRunArtifact {
  return {
    scenarioId: "scene-fixture",
    events: [],
    agentStates: new Map(),
    llmCalls: new Map([
      ["agent-a", 2],
      ["agent-b", 1],
    ]),
    fallbackCount: 0,
    operatorFailures: 0,
    probeResults: [],
    signalResults: [],
    passedSignals: 0,
    totalSignals: 0,
    latencyMs: 0,
    pulseResults: 1,
    promptVersions: [],
    templateVersions: [],
    holdConsults: { total: 3, voiced: 2, broke: 1 },
  };
}

function witnessReturning(
  mutate?: (request: MeasurementCallRequest, result: MeasurementCallResult) => void,
): { witness: HostWitnessEndpoint; requests: MeasurementCallRequest[] } {
  const requests: MeasurementCallRequest[] = [];
  return {
    requests,
    witness: {
      complete(request) {
        requests.push(request);
        const result: MeasurementCallResult = {
          kind: "perfectman-measurement-call-result",
          schemaVersion: 1,
          rowId: request.rowId,
          ordinal: request.ordinal,
          content: JSON.stringify({ intentType: "no_op" }),
          usage: { inputTokens: 10, outputTokens: 4 },
          latencyMs: 1,
          model: "fixture-witness-model",
        };
        mutate?.(request, result);
        return Promise.resolve(result);
      },
    },
  };
}

async function exerciseProvider(
  manifest: MeasurementInputManifest,
  witness: HostWitnessEndpoint,
  mutateConfig?: (config: LLMConfig) => void,
): Promise<unknown> {
  return executeMeasurementRow(manifest, {
    witness,
    executeScenario: async (input) => {
      const factory = input.runnerOptions.providerFactory;
      expect(factory).toBeTypeOf("function");
      const llmConfig: LLMConfig = {
        providerType: "openai-compatible",
        modelName: "fixture-model",
        baseUrl: "https://must-not-leak.invalid",
        apiKeyEnv: "MUST_NOT_LEAK",
        maxInputTokens: 100,
        maxOutputTokens: 20,
        temperature: 0.7,
        timeoutMs: 1000,
        retryCount: 0,
        responseFormatJson: true,
        extraBody: { seed: 42, top_p: 0.95 },
      };
      mutateConfig?.(llmConfig);
      const provider = factory!(llmConfig, "agent-a");
      type Input = Parameters<LLMProvider["generateIntent"]>[0];
      await provider.generateIntent(
        { agentId: "agent-a" } as Input,
        { pulseIndex: 0, now: 0 },
        {
          system: "fixture system",
          user: "fixture user",
          inputTokensEstimate: 12,
          purpose: "action_intent",
          version: "v-fixture",
          templateVersion: "t-fixture",
        },
      );
      return fixtureArtifact();
    },
  });
}

describe("measurement workload boundary — machinery-only structural fixtures", () => {
  it("derives stable row ids from the exact row key shape", () => {
    const first = measurementRowId(rowKey);
    expect(first).toMatch(/^row-[0-9a-f]{32}$/u);
    expect(first).toBe(measurementRowId({ ...rowKey }));
    expect(first).not.toBe(measurementRowId({ ...rowKey, replicate: 1 }));
  });

  it("returns machinery-only schema shape and structural consult counts", async () => {
    const { witness } = witnessReturning();
    const result = await executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario: () => Promise.resolve(fixtureArtifact()),
    });
    expect(result.kind).toBe("perfectman-measurement-row-result");
    expect(result.artifactStatus).toBe("machinery-only-non-evidence");
    expect(result.rowId).toBe(measurementRowId(rowKey));
    expect(result.consultCounts.byAgent).toEqual({ "agent-a": 2, "agent-b": 1 });
    expect(result.consultCounts.total).toBe(3);
    expect(result.consultCounts.hold).toEqual({ total: 3, voiced: 2, broke: 1 });
    expect(result.witness).toEqual({ callsAccepted: 0, maxCallsPerRow: 6 });
  });

  it("enforces the exact required scenario-artifact core shape and rejects malformed map keys", async () => {
    const { witness } = witnessReturning();
    const executeWithArtifact = async (mutate: (artifact: Record<string, unknown>) => void) => {
      const artifact: Record<string, unknown> = { ...fixtureArtifact() };
      mutate(artifact);
      await expect(executeMeasurementRow(fixtureManifest(), {
        witness,
        // Narrow negative-fixture cast: the mutation callback intentionally
        // makes this object violate the ScenarioRunArtifact contract.
        executeScenario: () => Promise.resolve(artifact as ScenarioRunArtifact),
      })).rejects.toMatchObject({ code: "invalid_scenario_artifact" });
    };

    await executeWithArtifact((artifact) => {
      artifact["foreignArtifactKey"] = true;
    });
    await executeWithArtifact((artifact) => {
      Object.defineProperty(artifact, "hiddenForeignArtifactKey", { value: true, enumerable: false, configurable: true });
    });
    await executeWithArtifact((artifact) => {
      Object.defineProperty(artifact, Symbol("foreignArtifact"), { value: true, enumerable: false, configurable: true });
    });
    await executeWithArtifact((artifact) => {
      delete artifact["agentStates"];
    });
    await executeWithArtifact((artifact) => {
      artifact["events"] = {};
    });
    await executeWithArtifact((artifact) => {
      artifact["latencyMs"] = "0";
    });
    await executeWithArtifact((artifact) => {
      artifact["fallbackCount"] = 1.5;
    });
    await executeWithArtifact((artifact) => {
      artifact["llmCalls"] = new Map([[{ objectKey: true }, 1]]);
    });
    await executeWithArtifact((artifact) => {
      artifact["agentStates"] = new Map([[{ objectKey: true }, {}]]);
    });
    await executeWithArtifact((artifact) => {
      const calls = new Map([["agent-a", 1]]) as Map<string, number> & { foreignExpando?: string };
      calls.foreignExpando = "survived";
      artifact["llmCalls"] = calls;
    });
    await executeWithArtifact((artifact) => {
      const calls = new Map([["agent-a", 1]]);
      Object.defineProperty(calls, "hiddenForeignExpando", { value: "survived", enumerable: false, configurable: true });
      artifact["llmCalls"] = calls;
    });
    await executeWithArtifact((artifact) => {
      const calls = new Map([["agent-a", 1]]);
      Object.defineProperty(calls, Symbol("foreignMapExpando"), { value: "survived", enumerable: false, configurable: true });
      artifact["llmCalls"] = calls;
    });
    await executeWithArtifact((artifact) => {
      const states = new Map([["agent-a", {}]]) as Map<string, unknown> & { foreignExpando?: string };
      states.foreignExpando = "survived";
      artifact["agentStates"] = states;
    });
    await executeWithArtifact((artifact) => {
      const states = new Map([["agent-a", {}]]);
      Object.defineProperty(states, "hiddenForeignExpando", { value: "survived", enumerable: false, configurable: true });
      artifact["agentStates"] = states;
    });
    await executeWithArtifact((artifact) => {
      const states = new Map([["agent-a", {}]]);
      Object.defineProperty(states, Symbol("foreignMapExpando"), { value: "survived", enumerable: false, configurable: true });
      artifact["agentStates"] = states;
    });
    await executeWithArtifact((artifact) => {
      artifact["operatorEventCounts"] = { definitely_not_an_operator_event: 1 };
    });
    await executeWithArtifact((artifact) => {
      artifact["operatorEventCounts"] = { LLM_FAILURE: 1 };
    });
    await executeWithArtifact((artifact) => {
      const counts = { llm_failure: 1 };
      Object.defineProperty(counts, "definitely_not_an_operator_event", { value: 1, enumerable: false, configurable: true });
      artifact["operatorEventCounts"] = counts;
    });
    await executeWithArtifact((artifact) => {
      const counts = { llm_failure: 1 };
      Object.defineProperty(counts, Symbol("foreignOperatorCount"), { value: 1, enumerable: false, configurable: true });
      artifact["operatorEventCounts"] = counts;
    });
    await executeWithArtifact((artifact) => {
      artifact["operatorEventCounts"] = { llm_failure: -1 };
    });
    await executeWithArtifact((artifact) => {
      artifact["promptVersions"] = ["valid", 7];
    });
    await executeWithArtifact((artifact) => {
      const sparse = [1];
      sparse.length = 3;
      artifact["events"] = sparse;
    });
    await executeWithArtifact((artifact) => {
      artifact["memoryProposals"] = { accepted: 0, dropped: 0, foreign: true };
    });
    await executeWithArtifact((artifact) => {
      artifact["holdConsults"] = { total: 0, voiced: 0, broke: 0, foreign: true };
    });
    await executeWithArtifact((artifact) => {
      const events: unknown[] = [];
      Object.defineProperty(events, "foreign", { value: true, enumerable: false });
      artifact["events"] = events;
    });

    const validArtifact = fixtureArtifact();
    validArtifact.recoveredFallbacks = 0;
    validArtifact.fallbackNoOps = 0;
    validArtifact.operatorEventCounts = { llm_failure: 0, pulse_metrics: 1 };
    validArtifact.llmFailures = [];
    validArtifact.memoryProposals = { accepted: 0, dropped: 0 };
    validArtifact.skippedSignals = 0;
    validArtifact.providerCalls = 0;
    const validResult = await executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario: () => Promise.resolve(validArtifact),
    });
    expect(validResult.consultCounts.total).toBe(3);
  });

  it("emits provider calls only as row-bound witness requests without transport or secret fields", async () => {
    const { witness, requests } = witnessReturning();
    await exerciseProvider(fixtureManifest(), witness);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      kind: "perfectman-measurement-call-request",
      rowId: measurementRowId(rowKey),
      ordinal: 1,
      agentId: "agent-a",
      pulseIndex: 0,
      prompt: { system: "fixture system", user: "fixture user" },
      model: { modelName: "fixture-model", extraBody: { seed: 42, top_p: 0.95 } },
    });
    expect(JSON.stringify(requests[0])).not.toContain("must-not-leak");
    expect(JSON.stringify(requests[0])).not.toContain("MUST_NOT_LEAK");
    expect(JSON.stringify(requests[0])).not.toContain("baseUrl");
  });

  it("hard-serializes concurrent provider invocations and assigns unique ordered ordinals", async () => {
    const starts: number[] = [];
    let active = 0;
    let maxActive = 0;
    const witness: HostWitnessEndpoint = {
      async complete(request) {
        active++;
        maxActive = Math.max(maxActive, active);
        starts.push(request.ordinal);
        await new Promise((resolve) => setTimeout(resolve, request.ordinal === 1 ? 10 : 0));
        active--;
        return {
          kind: "perfectman-measurement-call-result",
          schemaVersion: 1,
          rowId: request.rowId,
          ordinal: request.ordinal,
          content: JSON.stringify({ intentType: "no_op" }),
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
          model: "fixture-witness-model",
        };
      },
    };
    await executeMeasurementRow(fixtureManifest(2), {
      witness,
      executeScenario: async (input) => {
        const factory = input.runnerOptions.providerFactory!;
        const llmConfig: LLMConfig = { providerType: "mock", modelName: "fixture-model", maxInputTokens: 1, maxOutputTokens: 1, temperature: 0, timeoutMs: 1, retryCount: 0 };
        const provider = factory(llmConfig, "agent-a");
        type Input = Parameters<LLMProvider["generateIntent"]>[0];
        type Prompt = Parameters<LLMProvider["generateIntent"]>[2];
        const prompt = { system: "s", user: "u", inputTokensEstimate: 1, purpose: "action_intent", version: "v", templateVersion: "t" } as Prompt;
        const first = provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 0, now: 0 }, prompt);
        const second = provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 0, now: 0 }, prompt);
        await Promise.all([first, second]);
        return fixtureArtifact();
      },
    });
    expect(starts).toEqual([1, 2]);
    expect(maxActive).toBe(1);
  });

  it("fails closed at the per-row witness call cap", async () => {
    const { witness } = witnessReturning();
    await expect(executeMeasurementRow(fixtureManifest(0), {
      witness,
      executeScenario: () => Promise.resolve(fixtureArtifact()),
    })).rejects.toMatchObject({ code: "invalid_manifest" });

    const oneCall = fixtureManifest(1);
    const { witness: cappedWitness } = witnessReturning();
    await expect(executeMeasurementRow(oneCall, {
      witness: cappedWitness,
      executeScenario: async (input) => {
        const factory = input.runnerOptions.providerFactory!;
        const provider = factory({ providerType: "mock", modelName: "fixture-model", maxInputTokens: 1, maxOutputTokens: 1, temperature: 0, timeoutMs: 1, retryCount: 0 }, "agent-a");
        type Input = Parameters<LLMProvider["generateIntent"]>[0];
        type Prompt = Parameters<LLMProvider["generateIntent"]>[2];
        const prompt = { system: "s", user: "u", inputTokensEstimate: 1, purpose: "action_intent", version: "v", templateVersion: "t" } as Prompt;
        await provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 0, now: 0 }, prompt);
        await provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 1, now: 1 }, prompt);
        return fixtureArtifact();
      },
    })).rejects.toMatchObject({ code: "call_cap_exceeded" });
  });

  it("rejects witness row and ordinal mismatches with typed errors", async () => {
    const wrongRow = witnessReturning((_request, result) => {
      result.rowId = "row-foreign";
    });
    await expect(exerciseProvider(fixtureManifest(), wrongRow.witness)).rejects.toMatchObject({ code: "witness_row_mismatch" });

    const wrongOrdinal = witnessReturning((_request, result) => {
      result.ordinal = 99;
    });
    await expect(exerciseProvider(fixtureManifest(), wrongOrdinal.witness)).rejects.toMatchObject({ code: "witness_ordinal_mismatch" });
  });

  it("rejects foreign manifest keys, missing witness capabilities, and executor setup errors", async () => {
    const foreign = { ...fixtureManifest(), foreign: true } as MeasurementInputManifest;
    const { witness } = witnessReturning();
    await expect(executeMeasurementRow(foreign, {
      witness,
      executeScenario: () => Promise.resolve(fixtureArtifact()),
    })).rejects.toMatchObject({ code: "invalid_manifest" });

    await expect(executeMeasurementRow(fixtureManifest(), {} as never)).rejects.toBeInstanceOf(MeasurementWorkloadError);

    await expect(executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario: () => Promise.reject(new Error("Unknown persona fixture")),
    })).rejects.toMatchObject({ code: "executor_error" });
  });

  it("preserves exact legacy row-id digests for correctly bound row keys", () => {
    expect(measurementRowId({
      experimentId: "synthetic-envelope-fixture",
      arm: "engine",
      sceneId: "scene-a",
      replicate: 0,
      modelId: "qwen2.5-1.5b-instruct-q4_k_m",
      seed: 101,
    })).toBe("row-377e67040fb009e69663056ee504e3cd");
    expect(measurementRowId({
      experimentId: "synthetic-envelope-fixture",
      arm: "coin-act",
      sceneId: "scene-a",
      replicate: 0,
      modelId: "qwen2.5-1.5b-instruct-q4_k_m",
      seed: 101,
    })).toBe("row-d52ae220ce1def0357289463fa69a034");
  });

  it("rejects scene, scenario-seed, execution-seed, and omitted/default seed confusion", async () => {
    const { witness } = witnessReturning();
    const capabilities = { witness, executeScenario: () => Promise.resolve(fixtureArtifact()) };

    const wrongScene = fixtureManifest();
    wrongScene.rowKey = { ...rowKey, sceneId: "claimed-scene" };
    await expect(executeMeasurementRow(wrongScene, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });

    const wrongScenarioSeed = fixtureManifest();
    wrongScenarioSeed.scenario = { ...wrongScenarioSeed.scenario, seed: 7 };
    await expect(executeMeasurementRow(wrongScenarioSeed, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });

    const wrongExecutionSeed = fixtureManifest();
    wrongExecutionSeed.execution = { ...wrongExecutionSeed.execution, seed: 7 };
    await expect(executeMeasurementRow(wrongExecutionSeed, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });

    const omittedExecutionSeed = fixtureManifest();
    const executionWithoutSeed = { ...omittedExecutionSeed.execution } as Partial<typeof omittedExecutionSeed.execution>;
    delete executionWithoutSeed.seed;
    omittedExecutionSeed.execution = executionWithoutSeed as typeof omittedExecutionSeed.execution;
    await expect(executeMeasurementRow(omittedExecutionSeed, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });

    const executableScenario = fixtureManifest();
    Object.assign(executableScenario.scenario, { hiddenExecutable: () => "not-manifest-data" });
    await expect(executeMeasurementRow(executableScenario, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });
  });

  it("activates only exactly keyed manifest-authorized optional capabilities", async () => {
    const { witness } = witnessReturning();
    const stepWrap: NonNullable<RunnerOpts["stepWrap"]> = (result) => result;
    const authorized = fixtureManifest();
    authorized.execution = { ...authorized.execution, stepWrapCapabilityId: "capability-a", repetitionCapabilityId: "rep-a" };
    let observedStepWrap: unknown;
    let observedRepetition: unknown;
    await executeMeasurementRow(authorized, {
      witness,
      stepWrapCapabilities: { "capability-a": stepWrap },
      repetitionCapabilities: { "rep-a": { threshold: 0.7 } },
      executeScenario: (input) => {
        observedStepWrap = input.runnerOptions.stepWrap;
        observedRepetition = input.runnerOptions.repetition;
        return Promise.resolve(fixtureArtifact());
      },
    });
    expect(observedStepWrap).toBe(stepWrap);
    expect(observedRepetition).toEqual({ threshold: 0.7 });
  });

  it("rejects unmanifested, foreign, wrongly keyed, and extra executable capabilities", async () => {
    const { witness } = witnessReturning();
    const stepWrap: NonNullable<RunnerOpts["stepWrap"]> = (result) => result;
    const executeScenario = () => Promise.resolve(fixtureArtifact());

    await expect(executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario,
      stepWrapCapabilities: { foreign: stepWrap },
    })).rejects.toMatchObject({ code: "invalid_capability" });

    const hiddenRegistrations = {};
    Object.defineProperty(hiddenRegistrations, "foreign", { value: stepWrap, enumerable: false, configurable: true });
    await expect(executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario,
      stepWrapCapabilities: hiddenRegistrations,
    })).rejects.toMatchObject({ code: "invalid_capability" });

    const symbolOnlyRegistrations: Record<string, NonNullable<RunnerOpts["stepWrap"]>> = {};
    Object.defineProperty(symbolOnlyRegistrations, Symbol("inertCapability"), { value: stepWrap, enumerable: false, configurable: true });
    await expect(executeMeasurementRow(fixtureManifest(), {
      witness,
      executeScenario,
      stepWrapCapabilities: symbolOnlyRegistrations,
    })).rejects.toMatchObject({ code: "invalid_capability" });

    const named = fixtureManifest();
    named.execution = { ...named.execution, stepWrapCapabilityId: "capability-a" };
    await expect(executeMeasurementRow(named, {
      witness,
      executeScenario,
      stepWrapCapabilities: { foreign: stepWrap },
    })).rejects.toMatchObject({ code: "invalid_capability" });
    await expect(executeMeasurementRow(named, {
      witness,
      executeScenario,
      stepWrapCapabilities: { "capability-a": stepWrap, foreign: stepWrap },
    })).rejects.toMatchObject({ code: "invalid_capability" });
    const symbolAdditionalRegistrations: Record<string, NonNullable<RunnerOpts["stepWrap"]>> = { "capability-a": stepWrap };
    Object.defineProperty(symbolAdditionalRegistrations, Symbol("inertAdditionalCapability"), { value: stepWrap, enumerable: false, configurable: true });
    await expect(executeMeasurementRow(named, {
      witness,
      executeScenario,
      stepWrapCapabilities: symbolAdditionalRegistrations,
    })).rejects.toMatchObject({ code: "invalid_capability" });

    const namedRepetition = fixtureManifest();
    namedRepetition.execution = { ...namedRepetition.execution, repetitionCapabilityId: "rep-a" };
    await expect(executeMeasurementRow(namedRepetition, {
      witness,
      executeScenario,
      repetitionCapabilities: { foreign: { threshold: 0.7 } },
    })).rejects.toMatchObject({ code: "invalid_capability" });
  });

  it("refuses witness calls whose runtime model or sampling seed diverges from the row key", async () => {
    const wrongModel = witnessReturning();
    await expect(exerciseProvider(fixtureManifest(), wrongModel.witness, (config) => {
      config.modelName = "foreign-runtime-model";
    })).rejects.toMatchObject({ code: "witness_model_mismatch" });
    expect(wrongModel.requests).toHaveLength(0);

    const wrongSeed = witnessReturning();
    await expect(exerciseProvider(fixtureManifest(), wrongSeed.witness, (config) => {
      config.extraBody = { ...config.extraBody, seed: 7 };
    })).rejects.toMatchObject({ code: "witness_seed_mismatch" });
    expect(wrongSeed.requests).toHaveLength(0);
  });

  it("rejects ordinary nested provider secret and transport spellings recursively", async () => {
    const forbiddenBodies: Record<string, unknown>[] = [
      { nested: { "x-api-key": "secret" } },
      { nested: { endpointUrl: "https://provider.invalid" } },
      { headers: { "proxy-authorization": "secret" } },
      { deep: { deeper: { X_API_KEY: "secret" } } },
      { nested: { endpoint_url: "https://provider.invalid" } },
      { nested: { openaiBaseUrl: "https://provider.invalid" } },
      { nested: { apiEndpoint: "https://provider.invalid" } },
      { nested: { base_uri: "https://provider.invalid" } },
      { nested: [{ deeper: { PROVIDER_ENDPOINT_URI: "https://provider.invalid" } }] },
      { nested: { clientSecret: "secret" } },
      { nested: { accessToken: "secret" } },
      { nested: { accessTokens: ["secret"] } },
      { nested: { refreshTokens: { current: "secret" } } },
      { nested: { tokens: "secret" } },
      { nested: { OPENAI_BASEURL: "https://provider.invalid" } },
      { nested: { openai_baseurl: "https://provider.invalid" } },
      { nested: { apiendpoint: "https://provider.invalid" } },
      { nested: { APIENDPOINT: "https://provider.invalid" } },
      { nested: { baseuri: "https://provider.invalid" } },
      { nested: { BASEURI: "https://provider.invalid" } },
      { nested: { privateKey: "secret" } },
      { nested: { private_key: "secret" } },
      { nested: { accessKey: "secret" } },
      { nested: { access_key: "secret" } },
      { nested: { credentials: "secret" } },
      { nested: { bearer: "secret" } },
      { nested: { "ＯＰＥＮＡＩ＿ＢＡＳＥＵＲＬ": "https://provider.invalid" } },
      { nested: { "ＢＡＳＥＵＲＬ": "https://provider.invalid" } },
      { nested: [{ deeper: [{ "ＡＣＣＥＳＳＴＯＫＥＮＳ": ["secret"] }] }] },
      { nested: { "ＩＮＰＵＴＴＯＫＥＮＳＥＳＴＩＭＡＴＥ": 10 } },
      { nested: { auth: "secret" } },
      { nested: { api_base: "https://provider.invalid" } },
      { nested: { openai_api_base: "https://provider.invalid" } },
      { nested: { OPENAI_API_BASE: "https://provider.invalid" } },
      { nested: { openaiApiBase: "https://provider.invalid" } },
      { nested: { apiBase: "https://provider.invalid" } },
      { nested: { basePath: "https://provider.invalid" } },
      { nested: { host: "provider.invalid" } },
      { nested: { openaiHost: "provider.invalid" } },
      { nested: { openaiKey: "secret" } },
      { nested: { anthropicKey: "secret" } },
      { nested: { openaiKeyMaterial: "secret" } },
      { nested: { openaiCredential: "secret" } },
      { nested: { openaiBase: "https://provider.invalid" } },
      { nested: { keychain: "secret" } },
      { nested: { apiServer: "provider.invalid" } },
      { nested: { provider_origin: "https://provider.invalid" } },
      { nested: { OPENAI_DOMAIN: "provider.invalid" } },
      { nested: { providerPort: 443 } },
      { nested: [{ deeper: { "ＯＰＥＮＡＩ＿ＡＰＩ＿ＢＡＳＥ": "https://provider.invalid" } }] },
      { nested: { "openai—api—base": "https://provider.invalid" } },
      { nested: { cookie: "session=value" } },
      { nested: { cookies: ["session=value"] } },
      { nested: { session: "secret" } },
      { nested: { sessionId: "secret" } },
      { nested: { "x-session-id": "secret" } },
      { nested: { jwt: "secret" } },
      { nested: { assertion: "secret" } },
      { nested: { passphrase: "secret" } },
      { nested: { pass_phrase: "secret" } },
      { nested: { passcode: "secret" } },
      { nested: { certificate: "secret" } },
      { nested: { client_cert: "secret" } },
      { nested: { pem: "secret" } },
      { nested: { proxy: "https://proxy.invalid" } },
      { nested: { socket: "unix:/tmp/provider.sock" } },
      { nested: { websocket: "wss://provider.invalid" } },
      { nested: [{ deeper: { "ＳＥＳＳＩＯＮＩＤ": "secret" } }] },
      { nested: [{ deeper: { "ＪＷＴ": "secret" } }] },
      { nested: [{ deeper: { "ＰＲＯＸＹ": "https://proxy.invalid" } }] },
    ];
    for (const extraBody of forbiddenBodies) {
      const { witness, requests } = witnessReturning();
      await expect(exerciseProvider(fixtureManifest(), witness, (config) => {
        config.extraBody = extraBody;
      })).rejects.toMatchObject({ code: "invalid_witness_request" });
      expect(requests).toHaveLength(0);
    }

    const { witness, requests } = witnessReturning();
    await exerciseProvider(fixtureManifest(), witness, (config) => {
      config.extraBody = {
        seed: 42,
        top_p: 0.95,
        inputTokensEstimate: 10,
        maxInputTokens: 100,
        maxOutputTokens: 20,
        measurement: { rowOrdinal: 1 },
      };
    });
    expect(requests).toHaveLength(1);
  });

  it("rejects hidden non-enumerable own data on arrays and objects instead of silently dropping it", async () => {
    const hiddenArray = [1];
    Object.defineProperty(hiddenArray, "hidden", { value: 2, enumerable: false, configurable: true });
    expect(() => canonicalJson(hiddenArray)).toThrow(/hidden non-enumerable/u);

    const hiddenIndexArray = [1];
    Object.defineProperty(hiddenIndexArray, "0", { value: 2, enumerable: false, configurable: true });
    expect(() => canonicalJson(hiddenIndexArray)).toThrow(/hidden non-enumerable/u);

    const hiddenObject: Record<string, unknown> = { visible: 1 };
    Object.defineProperty(hiddenObject, "hidden", { value: 2, enumerable: false, configurable: true });
    expect(() => canonicalJson(hiddenObject)).toThrow(/hidden non-enumerable/u);

    const manifest = fixtureManifest();
    Object.assign(manifest.scenario, { hiddenArray, hiddenObject });
    const { witness } = witnessReturning();
    await expect(executeMeasurementRow(manifest, {
      witness,
      executeScenario: () => Promise.resolve(fixtureArtifact()),
    })).rejects.toMatchObject({ code: "invalid_manifest" });

    expect(canonicalJson([1])).toBe("[1]");
    expect(canonicalJson({ visible: 1 })).toBe("{\"visible\":1}");
  });

  it("rejects sparse arrays explicitly at every hole length without rejecting dense canonical JSON", () => {
    const lengthened = [1];
    lengthened.length = 3;
    const sparseFixtures: unknown[] = [new Array(1), new Array(2), new Array(3), [,,], lengthened];
    for (const value of sparseFixtures) {
      expect(() => canonicalJson(value)).toThrow(/sparse arrays/u);
    }
    expect(canonicalJson([])).toBe("[]");
    expect(canonicalJson([null, false, "x"])).toBe("[null,false,\"x\"]");
    expect(() => canonicalJson({ x: -0 })).toThrow(/negative zero/u);
    expect(canonicalJson({ x: 0 })).toBe("{\"x\":0}");
    const prototypeless = Object.create(null) as Record<string, unknown>;
    prototypeless["b"] = 1;
    prototypeless["a"] = [true];
    expect(canonicalJson(prototypeless)).toBe("{\"a\":[true],\"b\":1}");
  });

  it("binds present witness requestedModel exactly while allowing actual routing names to differ", async () => {
    const foreignRequested = witnessReturning((_request, result) => {
      result.requestedModel = "foreign-requested-model";
    });
    await expect(exerciseProvider(fixtureManifest(), foreignRequested.witness)).rejects.toMatchObject({ code: "invalid_witness_result" });
    expect(foreignRequested.requests).toHaveLength(1);

    const routingNames = witnessReturning((_request, result) => {
      result.model = "foreign-actual-model";
      result.routedModel = "foreign-routed-model";
    });
    await exerciseProvider(fixtureManifest(), routingNames.witness);
    expect(routingNames.requests).toHaveLength(1);

    const omitted = witnessReturning();
    await exerciseProvider(fixtureManifest(), omitted.witness);
    expect(omitted.requests).toHaveLength(1);
  });

  it("rejects malformed optional witness result fields and accepts exactly typed present fields", async () => {
    const malformed: Array<[string, unknown]> = [
      ["requestedModel", 42],
      ["routedModel", {}],
      ["fallbackAttempts", "x"],
      ["fallbackAttempts", -1],
      ["fallbackAttempts", 1.5],
      ["finishReason", 42],
    ];
    for (const [key, value] of malformed) {
      const harness = witnessReturning((_request, result) => {
        Object.assign(result, { [key]: value });
      });
      await expect(exerciseProvider(fixtureManifest(), harness.witness)).rejects.toMatchObject({ code: "invalid_witness_result" });
      expect(harness.requests).toHaveLength(1);
    }

    const hiddenForeign = witnessReturning((_request, result) => {
      Object.defineProperty(result, "hiddenForeign", { value: true, enumerable: false, configurable: true });
    });
    await expect(exerciseProvider(fixtureManifest(), hiddenForeign.witness)).rejects.toMatchObject({ code: "invalid_witness_result" });
    expect(hiddenForeign.requests).toHaveLength(1);

    const symbolForeign = witnessReturning((_request, result) => {
      Object.defineProperty(result, Symbol("foreignWitnessResult"), { value: true, enumerable: false, configurable: true });
    });
    await expect(exerciseProvider(fixtureManifest(), symbolForeign.witness)).rejects.toMatchObject({ code: "invalid_witness_result" });
    expect(symbolForeign.requests).toHaveLength(1);

    const valid = witnessReturning((_request, result) => {
      result.requestedModel = "fixture-model";
      result.routedModel = "fixture-model";
      result.fallbackAttempts = 0;
      result.finishReason = "stop";
    });
    await exerciseProvider(fixtureManifest(), valid.witness);
    expect(valid.requests).toHaveLength(1);
  });

  it("rejects non-plain and non-JSON-safe manifest input instead of silently canonicalizing it", async () => {
    const { witness } = witnessReturning();
    const capabilities = { witness, executeScenario: () => Promise.resolve(fixtureArtifact()) };
    const mutations: Array<[string, unknown]> = [
      ["date", new Date(0)],
      ["map", new Map([["x", 1]])],
      ["undefined", undefined],
      ["function", () => 1],
      ["symbol", Symbol("x")],
      ["bigint", 1n],
      ["non-finite", Number.POSITIVE_INFINITY],
      ["sparse-one", new Array(1)],
      ["sparse-two", new Array(2)],
    ];
    for (const [name, value] of mutations) {
      const manifest = fixtureManifest();
      Object.assign(manifest.scenario, { [`hidden-${name}`]: value });
      await expect(executeMeasurementRow(manifest, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });
    }

    const symbolKeyed = fixtureManifest();
    Object.assign(symbolKeyed.scenario, { [Symbol("hidden-symbol-key")]: 1 });
    await expect(executeMeasurementRow(symbolKeyed, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });

    const arrayWithExtraProperty = fixtureManifest();
    const array = [1];
    Object.assign(array, { extra: 1 });
    Object.assign(arrayWithExtraProperty.scenario, { hiddenArray: array });
    await expect(executeMeasurementRow(arrayWithExtraProperty, capabilities)).rejects.toMatchObject({ code: "invalid_manifest" });
  });

  it("invalidates the row when executor swallows terminal witness or cap failure", async () => {
    const throwingWitness: HostWitnessEndpoint = {
      complete: () => Promise.reject(new Error("witness transport exploded")),
    };
    await expect(executeMeasurementRow(fixtureManifest(2), {
      witness: throwingWitness,
      executeScenario: async (input) => {
        const provider = input.runnerOptions.providerFactory!({
          providerType: "mock",
          modelName: "fixture-model",
          maxInputTokens: 1,
          maxOutputTokens: 1,
          temperature: 0,
          timeoutMs: 1,
          retryCount: 0,
        }, "agent-a");
        type Input = Parameters<LLMProvider["generateIntent"]>[0];
        type Prompt = Parameters<LLMProvider["generateIntent"]>[2];
        const prompt = { system: "s", user: "u", inputTokensEstimate: 1, purpose: "action_intent", version: "v", templateVersion: "t" } as Prompt;
        await provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 0, now: 0 }, prompt).catch(() => "swallowed-by-cognition-fallback");
        await expect(provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 1, now: 1 }, prompt)).rejects.toMatchObject({ code: "witness_endpoint_error" });
        return fixtureArtifact();
      },
    })).rejects.toMatchObject({ code: "witness_endpoint_error" });

    const { witness } = witnessReturning();
    await expect(executeMeasurementRow(fixtureManifest(1), {
      witness,
      executeScenario: async (input) => {
        const provider = input.runnerOptions.providerFactory!({
          providerType: "mock",
          modelName: "fixture-model",
          maxInputTokens: 1,
          maxOutputTokens: 1,
          temperature: 0,
          timeoutMs: 1,
          retryCount: 0,
        }, "agent-a");
        type Input = Parameters<LLMProvider["generateIntent"]>[0];
        type Prompt = Parameters<LLMProvider["generateIntent"]>[2];
        const prompt = { system: "s", user: "u", inputTokensEstimate: 1, purpose: "action_intent", version: "v", templateVersion: "t" } as Prompt;
        await provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 0, now: 0 }, prompt);
        await provider.generateIntent({ agentId: "agent-a" } as Input, { pulseIndex: 1, now: 1 }, prompt).catch(() => "swallowed-cap-failure");
        return fixtureArtifact();
      },
    })).rejects.toMatchObject({ code: "call_cap_exceeded" });
  });

  it("executes a canonical machinery-only mock row through the default executor", async () => {
    const scenario = getScenario("motive_gossip");
    expect(scenario?.id).toBe("motive_gossip");
    const personaIds = [...new Set(scenario!.agents.map((agentSpec) => agentSpec.personaId))];
    const harness = witnessReturning();
    const manifest: MeasurementInputManifest = {
      kind: "perfectman-measurement-workload-manifest",
      schemaVersion: 1,
      artifactStatus: "machinery-only-non-evidence",
      rowKey: {
        experimentId: "machinery-fixture",
        arm: "engine",
        sceneId: scenario!.id,
        replicate: 0,
        modelId: "fixture-model",
        seed: scenario!.seed,
      },
      scenario: scenario!,
      personas: {
        configs: personaIds.map((personaId) => getPersonaById(personaId)!),
        packs: personaIds.map((personaId) => getPersonaPackById(personaId)!),
      },
      execution: { llmMode: "mock", maxCallsPerRow: 20, pulseLimit: 1, seed: scenario!.seed },
    };

    // Imported repository fixtures contain optional fields whose values are
    // JavaScript undefined. The workload must not silently canonicalize that
    // non-JSON input, so this test explicitly serializes/parses a JSON fixture
    // before handing it to the boundary.
    const jsonManifest = JSON.parse(JSON.stringify(manifest)) as MeasurementInputManifest;
    const result = await executeMeasurementRow(jsonManifest, { witness: harness.witness });

    expect(result.scenarioId).toBe(scenario!.id);
    expect(result.witness.callsAccepted).toBe(harness.requests.length);
    expect(harness.requests.length).toBeGreaterThan(0);
    expect(harness.requests.every((request) => request.model.modelName === "fixture-model")).toBe(true);
  });

  it("exported measurement runner fails closed without an explicit provider capability", async () => {
    const scenario = getScenario("motive_gossip");
    expect(scenario?.id).toBe("motive_gossip");
    await expect(MeasurementScenarioRunner.run(scenario!, { llmMode: "mock", pulseLimit: 0 }))
      .rejects.toThrow(/requires an explicit providerFactory capability/u);

    const explicitProvider = () => ({ generateIntent: () => Promise.reject(new Error("not reached")) });
    await expect(MeasurementScenarioRunner.run(scenario!, { providerFactory: explicitProvider, pulseLimit: 0 }))
      .rejects.toThrow(/requires explicit llmMode/u);
    await expect(MeasurementScenarioRunner.run(scenario!, { providerFactory: explicitProvider, llmMode: "local", pulseLimit: 0 }))
      .rejects.toThrow(/requires an explicit integer sampling seed/u);
    expect(() => measurementScenarioToConfig(scenario!, "local")).toThrow(/no default seed is used/u);
  });
});
