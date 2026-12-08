import { describe, it, expect, vi } from "vitest";
import {
  isEngineAuthoredMotive,
  type AgentRuntimeInput,
  type LLMProviderResult,
} from "@perfectman/shared";
import type { LLMConfig } from "../../llm/llm-config.js";
import { ActionIntentStep, inputHasHumanPresence, nonLocalProviderEgress } from "../action-intent-step.js";
import { llmSurfaceRegistry } from "../index.js";
import type { StepRunContext } from "../llm-step.js";
import { PromptBuilder } from "../../prompt-builder.js";
import { EXAMPLE_PROMPT_PROFILE } from "../../persona-prompt-profile.js";
import {
  makeAgentRuntimeInput,
  makeContextEvent,
  makeContextMemory,
} from "../../__tests__/agent-input-test-helpers.js";
import { makeEvent, replyIntentJson, reactIntentJson } from "../../../__tests__/fixtures.js";

function jsonResponse(content: string, promptTokens = 50, completionTokens = 10): LLMProviderResult {
  return {
    content,
    usage: { inputTokens: promptTokens, outputTokens: completionTokens },
    latencyMs: 5,
    model: "mock-model",
    requestedModel: "mock-model",
    routedModel: "mock-model",
    fallbackAttempts: 0,
  };
}

const REPEAT_TEXT = "kkkk sou eu de novo";

function makeInput(overrides: Partial<AgentRuntimeInput> = {}): AgentRuntimeInput {
  return {
    simulationId: "sim-1",
    agentId: "agent-a",
    budgetPriority: "normal",
    availableActions: [
      { intentType: "no_op" as const, channelTargets: [], personTargets: [], blocked: false },
      {
        intentType: "send_message" as const,
        channelTargets: ["general"],
        personTargets: [],
        blocked: false,
      },
    ],
    perceptionPacket: {
      agentId: "agent-a",
      triggeringEvent: null,
      visibleContextEvents: [],
      eventHandles: {},
      ownRecentUtterances: [REPEAT_TEXT],
      involvedPeople: [],
      relevantChannels: ["general"],
      relevantMemories: [],
      translatedEmotionalState: {
        moodDescription: "Feeling neutral.",
        socialContext: "Calm.",
        relationalFlavors: [],
        pressureDescriptions: [],
        inhibitionDescriptions: [],
      },
      availableActions: [],
    },
    ...overrides,
  };
}

function sendMessageJson(visibleContent: string): string {
  return JSON.stringify({
    intentType: "send_message",
    channelTarget: "general",
    visibleContent,
    privateMotiveSummary: "A real reason.",
    emotionDrivers: [],
    motivationDrivers: [],
  });
}

const llmConfig = {
  providerType: "mock",
  modelName: "mock-model",
  baseUrl: "http://localhost",
  temperature: 1,
  maxOutputTokens: 256,
  timeoutMs: 5000,
  retryCount: 0,
  responseFormatJson: true,
} as LLMConfig;

const prompt = {
  system: "sys",
  user: "user",
  inputTokensEstimate: 25,
  purpose: "action_intent" as const,
  version: "v-test",
};

function runStep(
  provider: { generateIntent: unknown },
  input: AgentRuntimeInput = makeInput(),
  promptOverride: StepRunContext["prompt"] = prompt,
): Promise<ReturnType<ActionIntentStep["execute"]>> {
  const step = new ActionIntentStep();
  const ctx: StepRunContext = {
    now: 1000,
    pulseIndex: 3,
    provider: provider as StepRunContext["provider"],
    llmConfig,
    profile: {} as StepRunContext["profile"],
    prompt: promptOverride,
  };
  return step.execute(input, ctx);
}

describe("ActionIntentStep", () => {
  it("is registered for the action_intent purpose with a stable label", () => {
    const step = new ActionIntentStep();
    expect(step.purpose).toBe("action_intent");
    expect(step.label).toBe("action_intent");
  });

  it("registry exposes only implemented surfaces and each entry conforms to LLMStep", () => {
    // Fail-closed: adding a new prompt purpose must be an explicit registry entry.
    expect(Object.keys(llmSurfaceRegistry).sort()).toEqual(["action_intent"]);
    for (const step of Object.values(llmSurfaceRegistry)) {
      expect(typeof step.purpose).toBe("string");
      expect(typeof step.label).toBe("string");
      expect(typeof step.render).toBe("function");
      expect(typeof step.gate).toBe("function");
      expect(typeof step.execute).toBe("function");
    }
  });

  it("returns ok with a composed intent and no fallback on a valid model answer", async () => {
    const outcome = await runStep({
      generateIntent: vi.fn().mockResolvedValue(
        jsonResponse(
          JSON.stringify({ intentType: "no_op", privateMotiveSummary: "Staying quiet.", emotionDrivers: [], motivationDrivers: [] }),
        ),
      ),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(false);
    expect(outcome.value.intent.intentType).toBe("no_op");
    expect(outcome.value.llmUsage?.inputTokens).toBe(50);
  });

  it("records a prompt_trimmed operator event when the built prompt carries a trim", async () => {
    const trimmedPrompt = {
      ...prompt,
      trim: {
        maxInputTokens: 2048,
        rawInputTokensEstimate: 3041,
        finalInputTokensEstimate: 2040,
        droppedEvents: 5,
        droppedMemories: 2,
        droppedUtterances: 0,
        droppedInputTokensEstimate: 1001,
        withinCap: true,
        phase: "assembly" as const,
      },
    };
    const outcome = await runStep(
      {
        generateIntent: vi.fn().mockResolvedValue(
          jsonResponse(
            JSON.stringify({ intentType: "no_op", privateMotiveSummary: "Quiet.", emotionDrivers: [], motivationDrivers: [] }),
          ),
        ),
      },
      makeInput(),
      trimmedPrompt,
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const trimEvent = outcome.value.operatorEvents.find((e) => e.type === "prompt_trimmed");
    expect(trimEvent).toBeDefined();
    expect(trimEvent!.pulseIndex).toBe(3);
    expect(trimEvent!.data).toMatchObject({ droppedEvents: 5, droppedMemories: 2, maxInputTokens: 2048 });
    expect(trimEvent!.detail).toContain("exceeded maxInputTokens");
  });

  it("emits no prompt_trimmed operator event when the prompt was not trimmed", async () => {
    const outcome = await runStep({
      generateIntent: vi.fn().mockResolvedValue(
        jsonResponse(
          JSON.stringify({ intentType: "no_op", privateMotiveSummary: "Quiet.", emotionDrivers: [], motivationDrivers: [] }),
        ),
      ),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.operatorEvents.some((e) => e.type === "prompt_trimmed")).toBe(false);
  });

  it("returns a typed failure outcome with a fallback intent when the provider throws", async () => {
    const outcome = await runStep({
      generateIntent: vi.fn().mockRejectedValue(new Error("connection reset")),
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.fallback.fallbackApplied).toBe(true);
    expect(outcome.fallback.intent.intentType).toBe("no_op");
    const failure = outcome.fallback.operatorEvents.find((e) => e.type === "llm_failure");
    expect(failure?.detail).toContain("connection reset");
  });

  it("carries an in-band parse fallback (controlled disposition, not a thrown error)", async () => {
    const outcome = await runStep({
      generateIntent: vi.fn().mockResolvedValue(jsonResponse("not json at all")),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(true);
    expect(outcome.value.intent.intentType).toBe("no_op");
    expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(true);
  });

  it("recovers from a repeated first answer via a single retry that returns new content", async () => {
    const provider = {
      generateIntent: vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT), 50, 10))
        .mockResolvedValueOnce(jsonResponse(sendMessageJson("falando de outra coisa agora"), 60, 15)),
    };
    const outcome = await runStep(provider);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(false);
    expect(outcome.value.intent.visibleContent).toBe("falando de outra coisa agora");
    // Both calls' tokens are summed in budget + telemetry alike.
    expect(outcome.value.llmUsage?.inputTokens).toBe(110);
    expect(outcome.value.llmUsage?.outputTokens).toBe(25);
    // latency is also aggregated across main+retry
    expect(outcome.value.llmUsage?.latencyMs).toBe(10);
    const telemetry = outcome.value.operatorEvents.find((e) => e.type === "pulse_metrics");
    expect(telemetry?.data?.inputTokens).toBe(110);
    expect(telemetry?.data?.outputTokens).toBe(25);
    expect(provider.generateIntent).toHaveBeenCalledTimes(2);
  });

  it("blocks with intent_blocked (no llm_failure) when the retry still repeats", async () => {
    const provider = {
      generateIntent: vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT)))
        .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT))),
    };
    const outcome = await runStep(provider);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(true);
    expect(outcome.value.operatorEvents.some((e) => e.type === "intent_blocked")).toBe(true);
    expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(false);
  });

  it("reports llm_failure (not intent_blocked) when the retry returns unparseable content", async () => {
    const provider = {
      generateIntent: vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT)))
        .mockResolvedValueOnce(jsonResponse("not json at all")),
    };
    const outcome = await runStep(provider);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(true);
    expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(true);
    expect(outcome.value.operatorEvents.some((e) => e.type === "intent_blocked")).toBe(false);
  });

  it("reports llm_failure (not intent_blocked) when the retry provider call throws", async () => {
    const provider = {
      generateIntent: vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT)))
        .mockRejectedValueOnce(new Error("retry blew up")),
    };
    const outcome = await runStep(provider);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.fallbackApplied).toBe(true);
    const failure = outcome.value.operatorEvents.find((e) => e.type === "llm_failure");
    expect(failure).toBeDefined();
    expect(outcome.value.operatorEvents.some((e) => e.type === "intent_blocked")).toBe(false);
  });

  describe("reply/reaction target resolution", () => {
    const trigger = makeEvent({ id: "evt_trigger", actorId: "agent-peer" });

    function targetInput(overrides: Partial<AgentRuntimeInput["perceptionPacket"]> = {}): AgentRuntimeInput {
      const base = makeInput({
        availableActions: [
          { intentType: "no_op", channelTargets: [], personTargets: [], blocked: false },
          { intentType: "send_message", channelTargets: ["general"], personTargets: [], blocked: false },
          { intentType: "reply_to_message", channelTargets: ["general"], personTargets: ["agent-peer"], blocked: false },
          { intentType: "react", channelTargets: ["general"], personTargets: [], blocked: false },
        ],
      });
      return {
        ...base,
        perceptionPacket: {
          ...base.perceptionPacket,
          ownRecentUtterances: [],
          triggeringEvent: trigger,
          visibleContextEvents: [trigger],
          eventHandles: { e1: "evt_trigger" },
          ...overrides,
        },
      };
    }

    it("commits a valid-handle reply with the real event id and resolved actor, no retry", async () => {
      const provider = { generateIntent: vi.fn().mockResolvedValue(jsonResponse(replyIntentJson("e1"))) };
      const outcome = await runStep(provider, targetInput());

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.fallbackApplied).toBe(false);
      expect(outcome.value.intent.intentType).toBe("reply_to_message");
      expect(outcome.value.intent.replyToEventId).toBe("evt_trigger");
      expect(outcome.value.intent.replyToActorId).toBe("agent-peer");
      expect(provider.generateIntent).toHaveBeenCalledTimes(1);
    });

    it("retries exactly once with a correction note naming the bad handle, then accepts a corrected handle", async () => {
      const provider = {
        generateIntent: vi
          .fn()
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("laras-message")))
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("e1"))),
      };
      const outcome = await runStep(provider, targetInput());

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(provider.generateIntent).toHaveBeenCalledTimes(2);
      const retryPrompt = provider.generateIntent.mock.calls[1]![2] as { system: string };
      expect(retryPrompt.system).toContain("laras-message");
      expect(retryPrompt.system).toContain("e1");
      expect(retryPrompt.system).toContain("send_message");
      expect(outcome.value.fallbackApplied).toBe(false);
      expect(outcome.value.intent.replyToEventId).toBe("evt_trigger");
      expect(outcome.value.intent.replyToActorId).toBe("agent-peer");
    });

    it("falls to the triggering-event floor after one failed retry (no empty target committed)", async () => {
      const provider = {
        generateIntent: vi
          .fn()
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("bogus-1")))
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("bogus-2"))),
      };
      const outcome = await runStep(provider, targetInput());

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(provider.generateIntent).toHaveBeenCalledTimes(2);
      expect(outcome.value.intent.intentType).toBe("reply_to_message");
      expect(outcome.value.intent.replyToEventId).toBe("evt_trigger");
      expect(outcome.value.intent.replyToActorId).toBe("agent-peer");
      expect(outcome.value.fallbackApplied).toBe(false);

      const floorEvent = outcome.value.operatorEvents.find((e) => e.type === "target_resolution_floored");
      expect(floorEvent).toBeDefined();
      // Telemetry describes the floored intent — the model's final answer —
      // so the second bad handle is the one reported.
      expect(floorEvent!.detail).toContain("bogus-2");
      expect(floorEvent!.data).toMatchObject({
        field: "replyToEventId",
        badHandle: "bogus-2",
        outcome: "triggering_or_visible_event",
        resolvedEventId: "evt_trigger",
      });
      expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(false);
    });

    it("blocks the retry instead of committing when a corrected handle comes back with near-duplicate content", async () => {
      const provider = {
        generateIntent: vi
          .fn()
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("laras-message")))
          .mockResolvedValueOnce(jsonResponse(replyIntentJson("e1", { visibleContent: REPEAT_TEXT }))),
      };
      const outcome = await runStep(provider, targetInput({ ownRecentUtterances: [REPEAT_TEXT] }));

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(provider.generateIntent).toHaveBeenCalledTimes(2);
      expect(outcome.value.fallbackApplied).toBe(true);
      expect(outcome.value.intent.intentType).toBe("no_op");
      expect(outcome.value.intent.replyToEventId).toBeUndefined();
      expect(outcome.value.operatorEvents.some((e) => e.type === "intent_blocked")).toBe(true);
      expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(false);
    });

    it("drops a reaction with an unresolvable target and no triggering event / visible message", async () => {
      const provider = { generateIntent: vi.fn().mockResolvedValue(jsonResponse(reactIntentJson("some-slug"))) };
      const outcome = await runStep(
        provider,
        targetInput({ triggeringEvent: null, visibleContextEvents: [], eventHandles: {} }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.intent.intentType).toBe("no_op");
      expect(outcome.value.intent.targetEventId).toBeUndefined();
      expect(outcome.value.fallbackApplied).toBe(true);
      expect(outcome.value.operatorEvents.some((e) => e.type === "llm_failure")).toBe(true);
    });

    it("downgrades a reply to send_message when there is no event to target", async () => {
      const provider = { generateIntent: vi.fn().mockResolvedValue(jsonResponse(replyIntentJson("nope"))) };
      const outcome = await runStep(
        provider,
        targetInput({ triggeringEvent: null, visibleContextEvents: [], eventHandles: {} }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.value.intent.intentType).toBe("send_message");
      expect(outcome.value.intent.replyToEventId).toBeUndefined();
      expect(outcome.value.intent.visibleContent).toBe("yes I did");

      const floorEvent = outcome.value.operatorEvents.find((e) => e.type === "target_resolution_floored");
      expect(floorEvent).toBeDefined();
      expect(floorEvent!.data).toMatchObject({
        field: "replyToEventId",
        badHandle: "nope",
        outcome: "downgraded_to_send_message",
      });
      expect(floorEvent!.data?.resolvedEventId).toBeUndefined();
    });
  });
});

function heavyInput(): AgentRuntimeInput {
  return makeAgentRuntimeInput({
    simulationId: "sim-cap",
    visibleContextEvents: Array.from({ length: 6 }, (_, i) => makeContextEvent(i, "sim-cap")),
    ownRecentUtterances: [REPEAT_TEXT],
    relevantMemories: Array.from({ length: 4 }, (_, i) => makeContextMemory(i, "sim-cap")),
  });
}

function cappedCtx(
  provider: { generateIntent: unknown },
  cap: number,
  prompt: StepRunContext["prompt"],
  pulseIndex: number,
): StepRunContext {
  return {
    now: 1000,
    pulseIndex,
    provider: provider as StepRunContext["provider"],
    llmConfig: { ...llmConfig, maxInputTokens: cap } as LLMConfig,
    profile: EXAMPLE_PROMPT_PROFILE,
    prompt,
  };
}

describe("ActionIntentStep maxInputTokens cap on reachable over-cap paths", () => {
  it("re-trims the repetition-retry prompt back under the cap and logs it as a retry-phase trim", async () => {
    const input = heavyInput();
    const raw = PromptBuilder.build(input, EXAMPLE_PROMPT_PROFILE, "action_intent");
    // Cap the base render fits, but the appended correction note would not.
    const cap = raw.inputTokensEstimate + 40;
    const basePrompt = PromptBuilder.build(input, EXAMPLE_PROMPT_PROFILE, "action_intent", cap);
    expect(basePrompt.trim).toBeUndefined();

    const generateIntent = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(sendMessageJson(REPEAT_TEXT), 50, 10))
      .mockResolvedValueOnce(jsonResponse(sendMessageJson("a genuinely different line now"), 55, 12));
    const outcome = await new ActionIntentStep().execute(
      input,
      cappedCtx({ generateIntent }, cap, basePrompt, 7),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(generateIntent).toHaveBeenCalledTimes(2);

    const retryArg = generateIntent.mock.calls[1]![2] as {
      system: string;
      user: string;
      inputTokensEstimate: number;
    };
    expect(retryArg.inputTokensEstimate).toBeLessThanOrEqual(cap);
    expect(Math.ceil((retryArg.system.length + retryArg.user.length) / 4)).toBeLessThanOrEqual(cap);

    const trimEvents = outcome.value.operatorEvents.filter((e) => e.type === "prompt_trimmed");
    expect(trimEvents).toHaveLength(1);
    expect(trimEvents[0]!.data).toMatchObject({ phase: "repetition_retry", withinCap: true });
    expect(trimEvents[0]!.data!.finalInputTokensEstimate as number).toBeLessThanOrEqual(cap);
  });

  it("logs the trim that happened when the budget gate blocks the call before execute()", () => {
    const input = { ...heavyInput(), budgetPriority: "blocked" as const };
    const tightCap = Math.floor(
      PromptBuilder.build(input, EXAMPLE_PROMPT_PROFILE, "action_intent").inputTokensEstimate * 0.7,
    );
    const trimmedPrompt = PromptBuilder.build(input, EXAMPLE_PROMPT_PROFILE, "action_intent", tightCap);
    expect(trimmedPrompt.trim).toBeDefined();

    const outcome = new ActionIntentStep().gate(
      input,
      cappedCtx({ generateIntent: vi.fn() }, tightCap, trimmedPrompt, 9),
    );

    expect(outcome).toBeDefined();
    expect(outcome!.ok).toBe(false);
    if (outcome!.ok) return;
    const types = outcome!.fallback.operatorEvents.map((e) => e.type);
    expect(types).toContain("prompt_trimmed");
    expect(types).toContain("llm_budget_exceeded");
  });
});


describe("provider egress locality", () => {
  it("treats only loopback as local; RFC1918 and container-host aliases are egress", () => {
    const cfg = (baseUrl?: string): LLMConfig => ({ providerType: "openai-compatible", ...(baseUrl ? { baseUrl } : {}), modelName: "m", maxInputTokens: 1000, maxOutputTokens: 100, temperature: 0, timeoutMs: 1000, retryCount: 0 });
    expect(nonLocalProviderEgress(cfg("http://127.0.0.1:8080"))).toBe(false);
    expect(nonLocalProviderEgress(cfg("http://localhost:8080"))).toBe(false);
    expect(nonLocalProviderEgress(cfg("http://[::1]:8080"))).toBe(false);
    expect(nonLocalProviderEgress(cfg("http://192.168.1.10:8080"))).toBe(true);
    expect(nonLocalProviderEgress(cfg("http://10.0.0.8:8080"))).toBe(true);
    expect(nonLocalProviderEgress(cfg("http://host.docker.internal:8080"))).toBe(true);
    expect(nonLocalProviderEgress(cfg())).toBe(true);
  });
});


describe("persona provenance execution gates", () => {
  const humanInput = (): AgentRuntimeInput => {
    const human = {
      ...makeContextEvent(99),
      actorId: "h:9",
      payload: { content: "hello", untrusted: true, senderKind: "guest", senderName: "Sam", mentionedAgentIds: [], addresseeIds: [], hearing: {}, speakerTile: [1, 1], mode: "say" },
    } as AgentRuntimeInput["perceptionPacket"]["triggeringEvent"];
    return makeInput({ perceptionPacket: { ...makeInput().perceptionPacket, triggeringEvent: human } });
  };
  const openaiLocal: LLMConfig = { ...llmConfig, providerType: "openai-compatible", baseUrl: "http://127.0.0.1:8080/v1" };
  const executeWith = async (profile: StepRunContext["profile"], input: AgentRuntimeInput, provider = { generateIntent: vi.fn().mockResolvedValue(jsonResponse(JSON.stringify({ intentType: "no_op", privateMotiveSummary: "Quiet.", emotionDrivers: [], motivationDrivers: [] }))) }) => {
    const step = new ActionIntentStep();
    return { provider, outcome: await step.execute(input, { now: 1000, pulseIndex: 3, provider: provider as StepRunContext["provider"], llmConfig: openaiLocal, profile, prompt }) };
  };

  it("detects human presence from ingested human events and from non-trimmable occupancy facts", () => {
    expect(inputHasHumanPresence(humanInput())).toBe(true);
    expect(inputHasHumanPresence(makeInput())).toBe(false);
    const quiet = makeInput();
    quiet.humanOccupancy = { source: "space_room_occupants", present: true, humanCount: 1, observedAt: 1000 };
    expect(inputHasHumanPresence(quiet)).toBe(true);
  });

  it.each(["unknown", "withdrawn"] as const)("blocks a real loopback provider when research-local consent is %s even with no human present", async (consentStatus) => {
    const provenance = {
      ...EXAMPLE_PROMPT_PROFILE.provenance!,
      sourceRefs: [{ kind: "interview" as const, ref: "synthetic-test-source", consentScope: "research_local" as const, consentStatus }],
    };
    const { outcome, provider } = await executeWith({ ...EXAMPLE_PROMPT_PROFILE, provenance }, makeInput());
    expect(provider.generateIntent).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.fallback?.operatorEvents?.[0]?.data).toMatchObject({ mode: "research_local" });
      expect(isEngineAuthoredMotive(outcome.fallback?.intent.privateMotiveSummary ?? "")).toBe(true);
    }
  });

  it("blocks a real provider in a human-present deployment when provenance is missing", async () => {
    const profile = { ...EXAMPLE_PROMPT_PROFILE, provenance: undefined };
    const { outcome, provider } = await executeWith(profile, humanInput());
    expect(provider.generateIntent).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.fallback?.operatorEvents?.[0]).toMatchObject({ type: "persona_provenance_blocked" });
      expect(outcome.fallback?.operatorEvents?.[0]?.data).toMatchObject({ mode: "human_deployment" });
    }
  });

  it("permits a fully synthetic deployment-cleared persona for a loopback provider even with humans present", async () => {
    const { outcome, provider } = await executeWith(EXAMPLE_PROMPT_PROFILE, humanInput());
    expect(provider.generateIntent).toHaveBeenCalledOnce();
    expect(outcome.ok).toBe(true);
  });

  it("blocks a mismatched provenance ledger rather than letting it launder a different profile", async () => {
    const provenance = { ...EXAMPLE_PROMPT_PROFILE.provenance!, personaId: "someone-else" };
    const profile = { ...EXAMPLE_PROMPT_PROFILE, provenance };
    const { outcome, provider } = await executeWith(profile, humanInput());
    expect(provider.generateIntent).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(String(outcome.fallback?.operatorEvents?.[0]?.data?.["reason"])).toContain("someone-else");
  });

  it("blocks non-local provider egress before invocation for a persona not cleared to leave the machine", async () => {
    const provenance = { ...EXAMPLE_PROMPT_PROFILE.provenance!, permissions: { ...EXAMPLE_PROMPT_PROFILE.provenance!.permissions, mayUseInHumanDeployment: false } };
    const profile = { ...EXAMPLE_PROMPT_PROFILE, provenance };
    const provider = { generateIntent: vi.fn() };
    const step = new ActionIntentStep();
    const outcome = await step.execute(makeInput(), {
      now: 1000,
      pulseIndex: 3,
      provider: provider as StepRunContext["provider"],
      llmConfig: { ...openaiLocal, baseUrl: "http://10.0.0.8:8080/v1" },
      profile,
      prompt,
    });
    expect(provider.generateIntent).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.fallback?.operatorEvents?.[0]?.data).toMatchObject({ mode: "provider_egress" });
  });
});
