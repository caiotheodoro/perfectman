import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { AgentRuntime } from "../agent-runtime.js";
import { llmBudget } from "../../llm/llm-budget.js";
import type { AgentRuntimeInput, AvailableAction } from "@perfectman/shared";
import type { AgentRuntimeContext } from "../agent-runtime.types.js";

describe("AgentRuntime Orchestration", () => {
  const context: AgentRuntimeContext = {
    pulseIndex: 42,
    now: Date.now(),
  };

  const availableActions: AvailableAction[] = [
    {
      intentType: "send_message",
      channelTargets: ["general"],
      personTargets: [],
      blocked: false,
    },
    {
      intentType: "reply_to_message",
      channelTargets: ["general"],
      personTargets: ["agent-peer"],
      blocked: false,
    },
  ];

  const baseInput: AgentRuntimeInput = {
    simulationId: "sim-123",
    agentId: "example-character",
    personaConfig: {
      id: "example-character",
      name: "Example Character",
      archetype: "provocateur",
      writingStyle: "lowercase blunt",
      styleExamples: [],
      baselineValence: 0.1,
      baselineArousal: 0.65,
      baselineStability: 0.35,
      baselineEnergy: 0.70,
      emotionalReactivity: 1.5,
      moodInertia: 0.25,
      maxMoodRotation: 0.8,
      energyRegen: 0.06,
      exclusionSensitivity: 0.7,
      praiseSensitivity: 1.2,
      conflictSensitivity: 1.8,
      boredomSensitivity: 1.4,
      intimacySensitivity: 0.5,
      socialSensitivities: {},
    },
    perceptionPacket: {
      agentId: "example-character",
      triggeringEvent: null,
      visibleContextEvents: [], eventHandles: {}, ownRecentUtterances: [],
      involvedPeople: [],
      relevantChannels: ["general"],
      relevantMemories: [],
      translatedEmotionalState: {
        moodDescription: "You feel normal",
        socialContext: "",
        relationalFlavors: [],
        pressureDescriptions: [],
        inhibitionDescriptions: [],
      },
      availableActions,
    },
    emotionalState: {
      coreMood: {
        valence: 0, arousal: 0, stability: 0.5, energy: 0.5,
        circumplexAngle: 0, circumplexRadius: 0, momentumValence: 0, momentumArousal: 0,
      },
      socialEmotions: {
        jealousy: 0, envy: 0, humiliation: 0, pride: 0, shame: 0,
        affection: 0, resentment: 0, suspicion: 0, admiration: 0,
        contempt: 0, neediness: 0, socialAnxiety: 0, fearOfExclusion: 0,
        desireForStatus: 0, desireForIntimacy: 0,
      },
      relationalStates: new Map(),
    },
    activeMotivations: [],
    activePressures: [],
    activeInhibitions: [],
    relevantMemories: [],
    availableActions,
    budgetPriority: "normal",
    triggeringReason: "initiative_cadence",
  };

  beforeEach(() => {
    llmBudget.reset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("should successfully orchestrate a full, valid mock execution flow", async () => {
    const runtime = new AgentRuntime();
    const output = await runtime.generateIntent(baseInput, context);

    expect(output.fallbackApplied).toBe(false);
    expect(output.latencyMs).toBeGreaterThan(0);
    expect(output.llmUsage).not.toBeNull();
    expect(output.llmUsage!.agentId).toBe("example-character");
    expect(output.llmUsage!.simulationId).toBe("sim-123");
    expect(output.llmUsage!.pulseIndex).toBe(42);
    expect(output.llmUsage!.callType).toBe("cognition");
    const semanticEvents = output.operatorEvents.filter((e) => e.type !== "prompt_trimmed");
    expect(semanticEvents).toHaveLength(1);
    expect(semanticEvents[0]!.type).toBe("pulse_metrics");
    expect(semanticEvents[0]!.data!.model).toBe("mock-model");

    // Intent checks
    expect(output.intent.actorId).toBe("example-character");
    expect(output.intent.intentType).toBe("send_message");
    // The mock's wording rotates per turn; this test is about orchestration.
    expect(output.intent.visibleContent).toBeTypeOf("string");
    expect(output.intent.visibleContent!.length).toBeGreaterThan(0);
  });

  it("stamps operator-event createdAt with wall-clock time, not the pulse-relative sim clock", async () => {
    const runtime = new AgentRuntime();
    const simClock = 5000; // AgentRuntimeContext.now is sim time (pulseIntervalMs multiples)
    const output = await runtime.generateIntent(baseInput, { pulseIndex: 42, now: simClock });

    const pulseMetrics = output.operatorEvents.find((e) => e.type === "pulse_metrics");
    expect(pulseMetrics).toBeDefined();
    // Every other event in the stream (committed events, agent_state_snapshot,
    // action_intent) is epoch ms; pulse_metrics must match, not carry `now`.
    expect(pulseMetrics!.createdAt).toBeGreaterThan(1_600_000_000_000);
    expect(output.llmUsage).not.toBeNull();
    // LLMUsage stays on the sim clock — it only feeds llmBudget's rate window,
    // and a deterministic clock keeps scenario replays identical.
    expect(output.llmUsage!.createdAt).toBe(simClock);
  });

  it("should return a fallback intent when budget is exhausted", async () => {
    // Manually block priority in budget
    const runtime = new AgentRuntime();
    const inputWithBlockedPriority: AgentRuntimeInput = {
      ...baseInput,
      budgetPriority: "blocked",
    };

    const output = await runtime.generateIntent(inputWithBlockedPriority, context);

    expect(output.fallbackApplied).toBe(true);
    expect(output.llmUsage).toBeNull();
    expect(output.intent.intentType).toBe("no_op");
    expect(output.intent.privateMotiveSummary).toContain("LLM budget exceeded");
    const semanticEvents = output.operatorEvents.filter((e) => e.type !== "prompt_trimmed");
    expect(semanticEvents).toHaveLength(1);
    expect(semanticEvents[0]!.type).toBe("llm_budget_exceeded");
    expect(semanticEvents[0]!.agentId).toBe("example-character");
    expect(semanticEvents[0]!.pulseIndex).toBe(42);
  });

  it("should catch provider errors and return a fallback intent and failure operator event", async () => {
    // Register an OpenAI-compatible config but with a missing baseUrl, which throws LLMConfigurationError!
    const runtime = new AgentRuntime({
      "example-character": {
        providerType: "openai-compatible",
        baseUrl: "", // Will throw LLMConfigurationError!
        modelName: "test-model",
      },
    });

    const output = await runtime.generateIntent(baseInput, context);

    expect(output.fallbackApplied).toBe(true);
    expect(output.llmUsage).toBeNull();
    expect(output.intent.intentType).toBe("no_op");
    expect(output.intent.privateMotiveSummary).toContain("Provider failed");
    const semanticEvents = output.operatorEvents.filter((e) => e.type !== "prompt_trimmed");
    expect(semanticEvents).toHaveLength(1);
    expect(semanticEvents[0]!.type).toBe("llm_failure");
    expect(semanticEvents[0]!.detail).toContain("Missing baseUrl");
  });

  it("should record token usage and emit an operator event when provider succeeds but parsing/validation fails", async () => {
    const runtime = new AgentRuntime({
      "example-character": {
        providerType: "openai-compatible",
        baseUrl: "http://localhost:11434/v1",
        modelName: "test-model",
      },
    });

    // Mock fetch to return non-JSON plain text garbage
    const garbageResponse = new Response(
      JSON.stringify({
        choices: [{ message: { content: "This is not JSON at all!" } }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
        model: "garbage-model",
      }),
      { status: 200 },
    );
    
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(garbageResponse));

    const output = await runtime.generateIntent(baseInput, context);

    expect(output.fallbackApplied).toBe(true);
    expect(output.llmUsage).not.toBeNull();
    expect(output.llmUsage!.inputTokens).toBe(50);
    expect(output.llmUsage!.outputTokens).toBe(10);
    expect(output.intent.intentType).toBe("no_op");
    expect(output.intent.privateMotiveSummary).toContain("Fallback applied: No JSON object found in response");
    const semanticEvents = output.operatorEvents.filter((e) => e.type !== "prompt_trimmed");
    expect(semanticEvents).toHaveLength(2);
    expect(semanticEvents[0]!.type).toBe("pulse_metrics");
    expect(semanticEvents[1]!.type).toBe("llm_failure");
    expect(semanticEvents[1]!.detail).toContain("LLM parsing or target constraint validation failed");
    expect(semanticEvents[1]!.data!.errorDetail).toContain("No JSON object found in response");
  });

  describe("repetition guard retry", () => {
    const repeatingInput: AgentRuntimeInput = {
      ...baseInput,
      perceptionPacket: {
        ...baseInput.perceptionPacket,
        ownRecentUtterances: ["kkkkk não acredito nesse take"],
      },
    };

    function jsonResponse(content: string, promptTokens = 50, completionTokens = 10) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({
            id: "intent-1",
            actorId: "example-character",
            intentType: "send_message",
            channelTarget: "general",
            personTargets: [],
            visibleContent: content,
            privateMotiveSummary: "reacting",
            emotionDrivers: [],
            motivationDrivers: [],
            memoryWrites: [],
          }) } }],
          usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
          model: "test-model",
        }),
        { status: 200 },
      );
    }

    it("retries once and commits fresh content when the retry is genuinely different", async () => {
      const runtime = new AgentRuntime({
        "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" },
      });

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take", 50, 10)) // repeat of ownRecentUtterances
        .mockResolvedValueOnce(jsonResponse("acho que devíamos falar de outra coisa agora", 60, 15)); // genuinely new
      vi.stubGlobal("fetch", fetchMock);

      const output = await runtime.generateIntent(repeatingInput, context);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(output.fallbackApplied).toBe(false);
      expect(output.intent.intentType).toBe("send_message");
      expect(output.intent.visibleContent).toBe("acho que devíamos falar de outra coisa agora");
      // Usage should sum both calls, not just the first.
      expect(output.llmUsage!.inputTokens).toBe(110);
      expect(output.llmUsage!.outputTokens).toBe(25);
      // No intent_blocked event — the retry recovered real content.
      expect(output.operatorEvents.some(e => e.type === "intent_blocked")).toBe(false);
    });

    it("falls back to no_op when the retry also repeats", async () => {
      const runtime = new AgentRuntime({
        "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" },
      });

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take", 50, 10))
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take", 40, 8)); // still a repeat
      vi.stubGlobal("fetch", fetchMock);

      const output = await runtime.generateIntent(repeatingInput, context);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(output.fallbackApplied).toBe(true);
      expect(output.intent.intentType).toBe("no_op");
      expect(output.intent.privateMotiveSummary).toContain("Repetition guard");
      expect(output.intent.privateMotiveSummary).toContain("even after a retry");
      expect(output.operatorEvents.some(e => e.type === "intent_blocked")).toBe(true);
    });

    it("delivers a repeated answer to a guest who asked this agent, instead of going silent", async () => {
      const runtime = new AgentRuntime({
        "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" },
      });
      const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse("kkkkk não acredito nesse take", 50, 10)));
      vi.stubGlobal("fetch", fetchMock);
      const asked: AgentRuntimeInput = {
        ...repeatingInput,
        perceptionPacket: {
          ...repeatingInput.perceptionPacket,
          triggeringEvent: { simulationId: "s", channelId: "general", createdAt: 1, pulseIndex: 1, sourceEventIds: [], emotionalSalience: "high", visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "channel_member" }, id: "e-guest", actorId: "h:9", type: "message_sent", payload: { content: "e aí?", untrusted: true, addresseeIds: ["example-character"], mentionedAgentIds: ["example-character"] } } as never,
        },
      };
      const output = await runtime.generateIntent(asked, context);
      expect(output.fallbackApplied).toBe(false);
      expect(output.intent.intentType).toBe("send_message");
      expect(output.intent.visibleContent).toBe("kkkkk não acredito nesse take");
      // Not aimed at this agent: still blocked.
      const other = { ...asked, perceptionPacket: { ...asked.perceptionPacket, triggeringEvent: { ...asked.perceptionPacket.triggeringEvent!, payload: { content: "e aí?", untrusted: true, addresseeIds: ["someone-else"] } } } } as AgentRuntimeInput;
      expect((await runtime.generateIntent(other, context)).intent.intentType).toBe("no_op");
    });

    it("retry correction carries the repeat warning, a motive anchor, and the no-op escape hatch", async () => {
      const runtime = new AgentRuntime({
        "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" },
      });

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take", 50, 10))
        .mockResolvedValueOnce(jsonResponse("acho que devíamos falar de outra coisa agora", 60, 15));
      vi.stubGlobal("fetch", fetchMock);

      await runtime.generateIntent(repeatingInput, context);

      const retryBody = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
      const retrySystem: string = retryBody.messages[0]!.content;
      // (a) repeat warning with the offending text quoted
      expect(retrySystem).toContain("was too close to something you already said");
      expect(retrySystem).toContain('"kkkkk não acredito nesse take"');
      // (b) motive anchor — novelty must stay motivated by current state
      expect(retrySystem).toContain("staying true to what you actually want right now");
      expect(retrySystem).toContain("do not invent novelty");
      // (c) escape hatch — the real sentence, including the standalone "Or choose"
      expect(retrySystem).toContain('Or choose "no_op" on purpose');
    });

    it("honors maxRetries=2: recovers on the second retry after two repeats", async () => {
      const runtime = new AgentRuntime(
        { "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" } },
        undefined,
        undefined,
        { maxRetries: 2 },
      );

      const fetchMock = vi.fn()
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take", 50, 10))
        .mockResolvedValueOnce(jsonResponse("kkkkk não acredito nesse take mesmo", 40, 8)) // still a repeat
        .mockResolvedValueOnce(jsonResponse("vou mudar de assunto então", 30, 12)); // finally fresh
      vi.stubGlobal("fetch", fetchMock);

      const output = await runtime.generateIntent(repeatingInput, context);

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(output.fallbackApplied).toBe(false);
      expect(output.intent.visibleContent).toBe("vou mudar de assunto então");
    });

    it("blocks immediately with zero retry budget (single provider call)", async () => {
      const runtime = new AgentRuntime(
        { "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" } },
        undefined,
        undefined,
        { maxRetries: 0 },
      );

      const fetchMock = vi.fn().mockResolvedValue(jsonResponse("kkkkk não acredito nesse take"));
      vi.stubGlobal("fetch", fetchMock);

      const output = await runtime.generateIntent(repeatingInput, context);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(output.fallbackApplied).toBe(true);
      expect(output.intent.intentType).toBe("no_op");
      expect(output.intent.privateMotiveSummary).toContain("Repetition guard");
    });

    it("honors a stricter threshold: a loose near-match passes when threshold is raised", async () => {
      // "kkkkk não acredito nesse take mesmo" vs prior "kkkkk não acredito nesse take"
      // share all but one word -> Jaccard 5/6 ≈ 0.833, strictly between the
      // 0.7 default and the 0.99 knob. Plumbed 0.99 must pass it; an unplumbed
      // 0.7 would re-detect the repeat and retry, so this goes red if the
      // threshold stops reaching the guard.
      const borderline = "kkkkk não acredito nesse take mesmo";
      const lenient = new AgentRuntime(
        { "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" } },
        undefined,
        undefined,
        { threshold: 0.99 },
      );

      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(borderline));
      vi.stubGlobal("fetch", fetchMock);

      const output = await lenient.generateIntent(repeatingInput, context);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(output.fallbackApplied).toBe(false);
      expect(output.intent.visibleContent).toBe(borderline);
      expect(output.operatorEvents.some(e => e.type === "intent_blocked")).toBe(false);
    });

    it("blocks a loose near-match when the threshold is lowered", async () => {
      const borderline = "kkkkk não acredito nesse tema";
      const strict = new AgentRuntime(
        { "example-character": { providerType: "openai-compatible", baseUrl: "http://localhost:11434/v1", modelName: "test-model" } },
        undefined,
        undefined,
        { threshold: 0.3, maxRetries: 0 },
      );

      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(borderline));
      vi.stubGlobal("fetch", fetchMock);

      const output = await strict.generateIntent(repeatingInput, context);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(output.fallbackApplied).toBe(true);
      expect(output.intent.privateMotiveSummary).toContain("Repetition guard");
    });
  });
});
