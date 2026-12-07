import { describe, expect, it } from "vitest";
import type { AgentRuntimeInput, CommittedEvent, EngineStepResult } from "@perfectman/shared";
import { canonicalJson, diffValues } from "../e7-readiness/canonical.js";
import { forceConsultForAgent } from "../e7-readiness/forced-consult.js";
import { E7_NEUTRAL_MOOD_DESCRIPTION, neutralizeAcuteStateInput, unregisteredNeutralizationDiffs } from "../e7-readiness/neutralization.js";
import { changedPromptSections, evaluateManipulationGate, splitPromptSections } from "../e7-readiness/prompt-gates.js";
import { classifyE7Endpoint, externallyVisibleResponseEvents } from "../e7-readiness/endpoint.js";
import { E7FetchRecorder, summarizeHttpLedger } from "../e7-readiness/ledgers.js";
import { assignmentBalance, generateE7Assignment } from "../e7-readiness/assignment.js";
import { exactConstrainedHalfOrderPValue, exactSignFlipPValue, simulateClusteredPower, type E7PowerConfig } from "../e7-readiness/power.js";
import { generateThrowawayAssignment, runThrowawayMockRows, validateThrowawayMockRows } from "../e7-readiness/harness.js";
import { e7LiveLlmConfig, e7ServerPin, E7_SERVER_FLAGS, validatePinnedE7Props } from "../e7-readiness/live-server.js";

function acuteInput(): AgentRuntimeInput {
  return {
    simulationId: "s",
    agentId: "holder",
    personaConfig: {} as AgentRuntimeInput["personaConfig"],
    perceptionPacket: {
      agentId: "holder",
      triggeringEvent: null,
      visibleContextEvents: [],
      ownRecentUtterances: [],
      involvedPeople: [],
      relevantChannels: [],
      relevantMemories: [],
      translatedEmotionalState: {
        moodDescription: "A tight wave of dread is sitting in your chest.",
        socialContext: "The room feels socially dangerous.",
        relationalFlavors: [{ targetAgentId: "speaker", description: "You feel wary of speaker." }],
        pressureDescriptions: ["You feel pulled to defend yourself."],
        inhibitionDescriptions: ["You fear sounding needy."],
      },
      availableActions: [],
      eventHandles: {},
    },
    emotionalState: {
      coreMood: { valence: -0.7, arousal: 0.8, stability: 0.2, energy: 0.4, circumplexAngle: 1, circumplexRadius: 0.8, momentumValence: -0.1, momentumArousal: 0.1 },
      socialEmotions: { jealousy: 0, envy: 0, humiliation: 0, pride: 0, shame: 0.4, affection: 0, resentment: 0.2, suspicion: 0.3, admiration: 0, contempt: 0, neediness: 0, socialAnxiety: 0.9, fearOfExclusion: 0.8, desireForStatus: 0, desireForIntimacy: 0 },
      relationalStates: new Map([["speaker", {
        targetAgentId: "speaker",
        trust: -0.2,
        affection: 0.1,
        resentment: 0.5,
        attraction: 0,
        suspicion: 0.7,
        admiration: 0,
        envy: 0,
        comfort: 0.1,
        threat: 0.8,
        curiosity: 0.2,
        desireForCloseness: 0.1,
        desireForDistance: 0.7,
        interactionCount: 3,
        lastInteractionAt: 1,
        lastPositiveAt: null,
        lastNegativeAt: 1,
      }]]),
    },
    activeMotivations: [{ description: "You want warmth because you feel low" } as AgentRuntimeInput["activeMotivations"][number]],
    activePressures: [{ type: "urge_to_defend_self" } as AgentRuntimeInput["activePressures"][number]],
    activeInhibitions: [{ reason: "You fear looking needy" } as AgentRuntimeInput["activeInhibitions"][number]],
    relevantMemories: [],
    availableActions: [],
    budgetPriority: "normal",
    triggeringReason: "attention_event",
    holdSuggested: true,
  };
}

function stepResult(agentId: string, needsLLM: boolean): EngineStepResult {
  const acute = acuteInput();
  return {
    visibleEvents: [],
    newEvents: [],
    attentionResults: {
      noticed: true,
      dueScore: 1,
      reasons: ["direct_mention"],
      needsLLM,
      triggeringReason: "attention_event",
    },
    perceptionPacket: acute.perceptionPacket,
    interpretations: [],
    emotionDelta: {
      coreMoodDelta: {},
      socialEmotionDeltas: {},
      relationalDeltas: new Map(),
      ruminationApplied: false,
    },
    updatedAgentState: {
      agentId,
      simulationId: "s",
      personaId: "persona",
      presence: "active",
      coreMood: acute.emotionalState.coreMood,
      socialEmotions: acute.emotionalState.socialEmotions,
      relationalStates: acute.emotionalState.relationalStates,
      memories: [],
      initiativeAccumulators: [],
      lastProcessedEventId: null,
      lastActionAt: null,
      lastRuminationPulse: null,
      arrivalPulse: null,
      createdAt: 0,
      updatedAt: 0,
    },
    motivations: [{
      type: "comfort",
      strength: "weak",
      targetAgentIds: ["speaker"],
      description: "motive",
    }],
    pressures: [{
      id: "pressure-1",
      agentId,
      type: "urge_to_defend_self",
      targetAgentIds: ["speaker"],
      intensity: "medium",
      sourceEventIds: [],
      sourceMotivations: [],
      sourceEmotions: [],
      visibilityPreference: "either",
      decayRate: 0.1,
    }],
    inhibitions: [{
      id: "inhibition-1",
      agentId,
      type: "fear_of_looking_needy",
      strength: "medium",
      reason: "fear",
    }],
    actionEmotions: {
      defensiveness: 0,
      warmth: 0,
      jealousInspection: 0,
      shameWithdrawal: 0,
      resentfulColdness: 0,
      curiousApproach: 0,
      anxiousOverreach: 0,
      pridefulPerformance: 0,
      vulnerableRetreat: 0,
      contemptuousDismissal: 0,
      strategicPatience: 0,
      impulsiveProvocation: 0,
      comfortSeeking: 0,
      dominanceAssertion: 0,
      repairImpulse: 0,
    },
    decision: {
      needsLLM,
      outcome: "act",
      initiativeProceed: false,
      privateMotiveSeed: "seed",
    },
    availableActions: [],
    initiativeCandidates: [],
    memoryProposals: [],
    noOpRecord: null,
    operatorMetrics: {
      pulseIndex: 0,
      pulseDurationMs: 0,
      agentsCalled: 1,
      eventsCommitted: 0,
      llmCallsMade: 0,
      budgetUsedPercent: 0,
    },
  };
}

function event(type: CommittedEvent["type"], actorId: string, overrides: Partial<CommittedEvent> = {}): CommittedEvent {
  return {
    id: `${type}-1`,
    simulationId: "s",
    channelId: "ch",
    actorId,
    type,
    payload: {},
    sourceIntentId: "intent-1",
    sourceEventIds: [],
    emotionalSalience: "low",
    visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "public" },
    createdAt: 1,
    pulseIndex: 0,
    ...overrides,
  };
}

describe("e7 readiness forced consult wrapper", () => {
  it("changes exactly decision.needsLLM and records the original value", () => {
    const before = stepResult("holder", false);
    const { stepResult: after, record } = forceConsultForAgent(before, "holder", "holder");
    expect(after.decision.needsLLM).toBe(true);
    expect(before.decision.needsLLM).toBe(false);
    expect(record.originalNeedsLLM).toBe(false);
    expect(record.onlyNeedsLlmChanged).toBe(true);
    expect(diffValues(before, after).map((diff) => diff.path)).toEqual(["decision.needsLLM"]);
  });

  it("forces every non-holder off without touching the rest of the step", () => {
    const before = stepResult("speaker", true);
    const { stepResult: after, record } = forceConsultForAgent(before, "speaker", "holder");
    expect(after.decision.needsLLM).toBe(false);
    expect(record.onlyNeedsLlmChanged).toBe(true);
  });
});

describe("e7 readiness neutralization", () => {
  it("clears motivations and every registered dynamic state-derived channel without unregistered diffs", () => {
    const production = acuteInput();
    const neutral = neutralizeAcuteStateInput(production);
    expect(neutral.activeMotivations).toEqual([]);
    expect(neutral.activePressures).toEqual([]);
    expect(neutral.activeInhibitions).toEqual([]);
    expect(neutral.holdSuggested).toBeUndefined();
    expect(neutral.perceptionPacket.translatedEmotionalState.moodDescription).toBe(E7_NEUTRAL_MOOD_DESCRIPTION);
    expect(unregisteredNeutralizationDiffs(production, neutral)).toEqual([]);
  });
});

describe("e7 renderer-aware prompt manipulation gates", () => {
  const productionPrompt = {
    system: "<persona>\npersona\n</persona>\n\n<output_contract>\ncontract\n</output_contract>",
    user: "<social>\nThe room feels dangerous.\n</social>\n\n<emotional_state>\ndread\n</emotional_state>\n\n<pressures>\n- Motivation (weak): You want warmth because you feel low\n</pressures>\n\n<actions>\nactions\n</actions>\n\n<decision>\ndecide\n</decision>",
  };
  const neutralPrompt = {
    system: productionPrompt.system,
    user: "<social>\nThe social environment is quiet. No unusual signals stand out.\n</social>\n\n<emotional_state>\neven\n</emotional_state>\n\n<pressures>\nYou feel no strong immediate conversational urges.\n</pressures>\n\n<actions>\nactions\n</actions>\n\n<decision>\ndecide\n</decision>",
  };

  it("splits renderer containers and limits realized differences to registered sections", () => {
    expect(Object.keys(splitPromptSections(productionPrompt.user))).toEqual(["social", "emotional_state", "pressures", "actions", "decision"]);
    const neutralInput = neutralizeAcuteStateInput(acuteInput());
    const result = evaluateManipulationGate({ productionInput: acuteInput(), neutralInput, productionPrompt, neutralPrompt });
    expect(result.pass).toBe(true);
    expect(changedPromptSections(productionPrompt, neutralPrompt)).toEqual(["user.emotional_state", "user.pressures", "user.social"]);
  });

  it("fails closed on leaked dynamic motivation text and on unregistered prompt-section differences", () => {
    const leaky = { ...neutralPrompt, user: neutralPrompt.user.replace("even", "even\nMotivation (weak): You want warmth because you feel low") };
    const neutralInput = neutralizeAcuteStateInput(acuteInput());
    const leakResult = evaluateManipulationGate({ productionInput: acuteInput(), neutralInput, productionPrompt, neutralPrompt: leaky });
    expect(leakResult.pass).toBe(false);
    expect(leakResult.failures.join(" ")).toContain("leak");
    const wrongSection = { ...neutralPrompt, system: productionPrompt.system.replace("persona", "persona changed") };
    const sectionResult = evaluateManipulationGate({ productionInput: acuteInput(), neutralInput, productionPrompt, neutralPrompt: wrongSection });
    expect(sectionResult.pass).toBe(false);
    expect(sectionResult.unregisteredPromptSections).toContain("<invalid-prompt-container-coverage>");
  });
});

describe("e7 frozen endpoint classifier", () => {
  const members = { ch: ["holder", "speaker"], private: ["holder", "speaker"] };

  it("counts reactions and other registered outward actions visible to another agent", () => {
    const reaction = event("reaction_sent", "holder");
    expect(externallyVisibleResponseEvents([reaction], "holder", members)).toHaveLength(1);
    const typing = event("typing_started", "holder");
    expect(externallyVisibleResponseEvents([typing], "holder", members)).toHaveLength(1);
  });

  it("does not count seed events, operator-only events, or spectator-only hints", () => {
    const seed = event("message_sent", "holder", { sourceIntentId: undefined, visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "scenario_seed" } });
    const operator = event("body_action_committed" as CommittedEvent["type"], "holder", { visibility: { visibleToAgents: [], visibleToSpectators: false, visibleToOperators: true, visibilityReason: "operator_only" } });
    const hint = event("intent_delayed", "holder", { visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "spectator_hint" } });
    expect(externallyVisibleResponseEvents([seed, operator, hint], "holder", members)).toHaveLength(0);
  });

  it("separates visible, chosen, repetition, parse, and provider no-visible outcomes", () => {
    const visible = classifyE7Endpoint({ events: [event("reaction_sent", "holder")], operatorEvents: [], holderId: "holder", channelMembersById: members });
    expect(visible.holderNoVisibleResponse).toBe(0);
    expect(visible.systemOutcome).toBe("visible_response_committed");

    const repetition = classifyE7Endpoint({ events: [event("repetition_blocked", "holder")], operatorEvents: [], holderId: "holder", channelMembersById: members });
    expect(repetition.systemOutcome).toBe("repetition_blocked_no_visible_response");

    const parse = classifyE7Endpoint({
      events: [event("private_motive_summary", "holder", { payload: { summary: "Fallback applied: no JSON" } })],
      operatorEvents: [],
      holderId: "holder",
      channelMembersById: members,
    });
    expect(parse.systemOutcome).toBe("parse_or_target_fallback_no_visible_response");

    const provider = classifyE7Endpoint({
      events: [],
      operatorEvents: [{ type: "llm_failure", simulationId: "s", agentId: "holder", pulseIndex: 0, detail: "LLM provider execution failed for agent holder: down", createdAt: 1 }],
      holderId: "holder",
      channelMembersById: members,
    });
    expect(provider.systemOutcome).toBe("provider_failure_no_visible_response");

    const chosen = classifyE7Endpoint({
      events: [event("no_op_recorded", "holder", { payload: { privateMotiveSummary: "I do not want to answer yet." } })],
      operatorEvents: [],
      holderId: "holder",
      channelMembersById: members,
    });
    expect(chosen.systemOutcome).toBe("chosen_no_visible_response");
  });
});

describe("e7 byte-pinned constrained assignment and power simulator", () => {
  it("balances arms and first order exactly and regenerates byte-identically", () => {
    const scenes = [
      { sceneId: "s1", holderId: "h1", speakerId: "h2", scenarioSha256: "a" },
      { sceneId: "s2", holderId: "h2", speakerId: "h1", scenarioSha256: "b" },
    ];
    const first = generateE7Assignment({ scenes, replicatesPerScene: 1, seed: 7, protocolSha256: "p" });
    const second = generateE7Assignment({ scenes, replicatesPerScene: 1, seed: 7, protocolSha256: "p" });
    expect(first).toEqual(second);
    expect(assignmentBalance(first)).toMatchObject({ pairs: 2, visibleFirstPairs: 1, neutralFirstPairs: 1, exactPairBalance: true, exactGlobalOrderBalance: true });
  });

  it("computes exact tie-aware sign-flip probabilities and a reproducible clustered power artifact", () => {
    expect(exactSignFlipPValue(0, 0)).toBe(1);
    expect(exactSignFlipPValue(10, 0)).toBeLessThan(0.01);
    const config: E7PowerConfig = {
      seed: 1, trials: 20, pairs: 4, scenes: 2, holders: 2, replicatesPerScene: 2,
      alpha: 0.05, baselineVisibleResponseProbability: 0.5, minimumEffectOfInterest: 0.2,
      effectScale: "probability-additive", sceneSpread: 0.1, holderSpread: 0.1, pairSpread: 0.1, orderInterference: 0.02,
      modelSeedPolicy: "row-specific-derived", replicateLatentSharing: 0.5,
    };
    expect(simulateClusteredPower(config)).toEqual(simulateClusteredPower(config));
  });
});

describe("e7 fetch-level transport ledger", () => {
  it("records inference and control-plane requests separately and refuses a fifth inference request before transmission", async () => {
    let transmitted = 0;
    const baseFetch = (async () => {
      transmitted++;
      return new Response(JSON.stringify({ model: "m", usage: { prompt_tokens: 1 }, choices: [] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const recorder = new E7FetchRecorder({ rowKey: "row", cap: 4, baseFetch });
    const body = JSON.stringify({ response_format: { type: "json_schema", json_schema: { schema: {} } } });
    for (let i = 0; i < 4; i++) await recorder.fetch("http://127.0.0.1:1/v1/chat/completions", { method: "POST", body });
    await recorder.fetch("http://127.0.0.1:1/props");
    await expect(recorder.fetch("http://127.0.0.1:1/v1/chat/completions", { method: "POST", body })).rejects.toThrow("cap");
    expect(transmitted).toBe(5);
    const summary = summarizeHttpLedger(recorder.entries);
    expect(summary.inference).toBe(5);
    expect(summary.controlPlane).toBe(1);
    expect(summary.capRefusals).toBe(1);
    expect(summary.sequenceContiguous).toBe(true);
    expect(recorder.entries.at(-1)?.transmitted).toBe(false);
  });
});

describe("e7 server pin", () => {
  it("pins the no-cross-row-cache policy and implementation hash without fabricating a model hash", () => {
    const pin = e7ServerPin(process.cwd().replace(/\/packages\/eval$/, ""));
    expect(pin.implementation).toBe("e7-llama-server-v2");
    expect(pin.scriptSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.flags).toEqual(E7_SERVER_FLAGS);
    expect(pin.modelArtifactPolicy).toContain("future freeze");
    expect(pin.externalProvenance).toContain("not independent");
  });
});

describe("e7 throwaway mock wiring harness", () => {
  it("runs exact one-pulse forced rows and passes all readiness gates as non-causal regression pins", async () => {
    const assignment = generateThrowawayAssignment("0".repeat(64));
    const rows = await runThrowawayMockRows(assignment);
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.label).toBe("wiring-regression-pin-only");
      expect(row.causalEvidence).toBe(false);
      expect(row.schedulerConsults).toEqual({ holder: 1, speaker: 0, total: 1 });
      expect(row.pulseResults).toBe(1);
    }
    const validation = validateThrowawayMockRows(rows, assignment);
    expect(validation.gates.filter((gate) => !gate.pass)).toEqual([]);
    expect(validation.pass).toBe(true);
  }, 20_000);
});


describe("e7 corrective structural pins", () => {
  it("uses the exact constrained half-order null rather than independent sign flips", () => {
    expect(exactConstrainedHalfOrderPValue({ positiveVisibleFirst: 0, positiveNeutralFirst: 0, negativeVisibleFirst: 0, negativeNeutralFirst: 0, tied: 4 })).toBe(1);
    expect(() => exactConstrainedHalfOrderPValue({ positiveVisibleFirst: 1, positiveNeutralFirst: 0, negativeVisibleFirst: 0, negativeNeutralFirst: 0, tied: 0 })).toThrow("even pair count");
    const symmetric = exactConstrainedHalfOrderPValue({ positiveVisibleFirst: 1, positiveNeutralFirst: 1, negativeVisibleFirst: 1, negativeNeutralFirst: 1, tied: 0 });
    expect(symmetric).toBeCloseTo(1, 12);
    const oriented = exactConstrainedHalfOrderPValue({ positiveVisibleFirst: 3, positiveNeutralFirst: 3, negativeVisibleFirst: 0, negativeNeutralFirst: 0, tied: 0 });
    expect(oriented).toBeGreaterThan(0);
    expect(oriented).toBeLessThan(0.2);
  });

  it("derives a distinct pre-outcome model seed for every assignment row", () => {
    const assignment = generateThrowawayAssignment("0".repeat(64));
    expect(assignment.rows).toHaveLength(4);
    expect(new Set(assignment.rows.map((row) => row.modelSeed)).size).toBe(4);
    expect(assignment.randomization.modelSeedPolicy).toContain("row-specific deterministic sha256");
  });

  it("counts visible embodied events without requiring sourceIntentId and rejects spectator-only visibility", () => {
    const members = { ch: ["holder", "speaker"] };
    const embodied = event("moved_room", "holder", {
      sourceIntentId: undefined,
      visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "body" },
    });
    expect(externallyVisibleResponseEvents([embodied], "holder", members)).toHaveLength(1);
    const classified = classifyE7Endpoint({ events: [embodied], operatorEvents: [], holderId: "holder", channelMembersById: members });
    expect(classified.visibleResponseLinkage).toEqual(["unlinked_runtime_visible_event"]);
    const spectatorOnly = event("moved_room", "holder", {
      visibility: { visibleToAgents: ["holder"], visibleToSpectators: true, visibleToOperators: true, visibilityReason: "body" },
    });
    expect(externallyVisibleResponseEvents([spectatorOnly], "holder", members)).toHaveLength(0);
  });

  it("omits native-only think/options fields and rejects unsupported live sampling fields", () => {
    const base = {
      providerType: "ollama",
      modelName: "m",
      maxInputTokens: 4096,
      maxOutputTokens: 128,
      temperature: 0.2,
      timeoutMs: 1,
      retryCount: 0,
      extraBody: { think: false, options: { num_ctx: 1 }, top_p: 0.9 },
    } as never;
    const out = e7LiveLlmConfig(base, { baseUrl: "http://127.0.0.1:1", modelName: "m", rowModelSeed: 123 });
    expect(out.extraBody).toEqual({ top_p: 0.9, seed: 123 });
    const bad = { ...(base as object), extraBody: { unsupported_future_field: 1 } } as never;
    expect(() => e7LiveLlmConfig(bad, { baseUrl: "http://127.0.0.1:1", modelName: "m", rowModelSeed: 1 })).toThrow("unsupported server request field");
  });

  it("validates the truthful forced embedded-template props contract", () => {
    const root = process.cwd().replace(/\/packages\/eval$/, "");
    const pin = e7ServerPin(root);
    expect(() => validatePinnedE7Props({
      implementation: "e7-llama-server-v2",
      script_sha256: pin.scriptSha256,
      reset_granularity: "every_inference_request",
      cache_policy: pin.flags.cachePolicy,
      chat_template_policy: pin.flags.chatTemplatePolicy,
      chat_format: "chat_template.default",
      request_field_policy: { unknown_fields: "reject_http_400" },
      chat_template_sha256: "a".repeat(64),
      model_sha256: "b".repeat(64),
    }, root)).not.toThrow();
    expect(() => validatePinnedE7Props({ implementation: "e7-llama-server-v2" }, root)).toThrow();
  });

  it("hashes byte-identical stable canonical mock artifacts across repeated throwaway runs", async () => {
    const assignment = generateThrowawayAssignment("0".repeat(64));
    const first = await runThrowawayMockRows(assignment);
    const second = await runThrowawayMockRows(assignment);
    expect(first.map((row) => canonicalJson(row))).toEqual(second.map((row) => canonicalJson(row)));
    expect(first.every((row) => (row as { stableCanonicalArtifact?: boolean }).stableCanonicalArtifact === true)).toBe(true);
  }, 20_000);
});
