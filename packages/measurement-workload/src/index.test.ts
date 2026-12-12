import { describe, expect, it } from "vitest";
import type {
  LLMConfig,
  LLMProvider,
} from "@perfectman/server/measurement";
import type {
  ScenarioRunArtifact,
} from "@perfectman/eval/measurement";
import { agent as seededAgent, scene } from "@perfectman/shared";
import {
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

async function exerciseProvider(manifest: MeasurementInputManifest, witness: HostWitnessEndpoint): Promise<unknown> {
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
        const llmConfig: LLMConfig = { providerType: "mock", modelName: "m", maxInputTokens: 1, maxOutputTokens: 1, temperature: 0, timeoutMs: 1, retryCount: 0 };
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
        const provider = factory({ providerType: "mock", modelName: "m", maxInputTokens: 1, maxOutputTokens: 1, temperature: 0, timeoutMs: 1, retryCount: 0 }, "agent-a");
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
});
