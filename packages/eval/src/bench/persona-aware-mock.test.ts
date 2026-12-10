import { describe, expect, it } from "vitest";
import { ALL_PERSONAS, type AgentRuntimeInput, type PersonaPack } from "@perfectman/shared";
import type { AgentRuntimeContext, BuiltPrompt } from "@perfectman/server";
import { PersonaAwareMockProvider } from "./persona-aware-mock.js";

const PROMPT: BuiltPrompt = {
  system: "sys",
  user: "user",
  inputTokensEstimate: 10,
  purpose: "action_intent",
  version: "v1",
  templateVersion: "t1",
};

function makePack(): PersonaPack {
  return {
    personaId: "dario",
    displayName: "Dario",
    archetype: "observer",
    identityFrame: "x",
    voiceGuidelines: [],
    styleExamples: ["first style", "second style", "third style", "fourth style", "fifth style", "sixth style"],
    relationshipBiases: {},
    language: "pt-BR",
    memorySeeds: [],
    pendingIntentions: [],
    socialTheory: [],
    edgeProfile: {
      chaosCap: "medium",
      impulseBehaviors: [],
      triggers: [],
      maskTells: [],
      privateMotiveLexicon: ["motive one", "motive two", "motive three", "motive four", "motive five", "motive six"],
      hardLimits: [],
    },
    presenceProfile: {
      responseDelayMs: [2000, 15000],
      silenceTolerancePulses: 6,
      messageLength: "short",
      punctuationTells: [],
    },
    sampling: { temperature: 0.7, repetitionPenalty: 1.1, topP: 0.9, maxTokens: 256 },
  };
}

function makeInput(agentId: string): AgentRuntimeInput {
  return {
    simulationId: "sim-1",
    agentId,
    personaConfig: ALL_PERSONAS[0]!,
    perceptionPacket: {
      agentId,
      triggeringEvent: null,
      visibleContextEvents: [],
      eventHandles: {},
      ownRecentUtterances: [],
      involvedPeople: [],
      relevantChannels: [],
      relevantMemories: [],
      translatedEmotionalState: {
        moodDescription: "Neutral.",
        socialContext: "Calm.",
        relationalFlavors: [],
        pressureDescriptions: [],
        inhibitionDescriptions: [],
      },
      availableActions: [],
    },
    emotionalState: {
      coreMood: {
        valence: 0,
        arousal: 0,
        stability: 0.5,
        energy: 0.5,
        circumplexAngle: 0,
        circumplexRadius: 0,
        momentumValence: 0,
        momentumArousal: 0,
      },
      socialEmotions: {
        jealousy: 0, envy: 0, humiliation: 0, pride: 0, shame: 0, affection: 0,
        resentment: 0, suspicion: 0, admiration: 0, contempt: 0, neediness: 0,
        socialAnxiety: 0, fearOfExclusion: 0, desireForStatus: 0, desireForIntimacy: 0,
      },
      relationalStates: new Map(),
    },
    activeMotivations: [],
    activePressures: [],
    activeInhibitions: [],
    relevantMemories: [],
    availableActions: [
      { intentType: "send_message", channelTargets: ["general"], personTargets: [], blocked: false },
    ],
    budgetPriority: "normal",
    triggeringReason: "cold_start",
  };
}

type RngDependentIntent = {
  intentType?: unknown;
  visibleContent?: unknown;
  privateMotiveSummary?: unknown;
};

function rngDependentFields(content: string): RngDependentIntent {
  const intent = JSON.parse(content) as RngDependentIntent;
  return {
    intentType: intent.intentType,
    visibleContent: intent.visibleContent,
    privateMotiveSummary: intent.privateMotiveSummary,
  };
}

async function drawPulses(agentId: string): Promise<RngDependentIntent[]> {
  const provider = new PersonaAwareMockProvider(makePack(), 42);
  const draws: RngDependentIntent[] = [];
  for (let pulseIndex = 0; pulseIndex < 24; pulseIndex++) {
    const context: AgentRuntimeContext = { pulseIndex, now: 0 };
    const result = await provider.generateIntent(makeInput(agentId), context, PROMPT);
    draws.push(rngDependentFields(result.content));
  }
  return draws;
}

describe("PersonaAwareMockProvider dice keying", () => {
  it("agents with equal-length ids draw different streams in the same pulse", async () => {
    const dario = await drawPulses("dario");
    const tomas = await drawPulses("tomas");

    // The compared fields exclude id and wall-clock metadata. Under length-only keying
    // these fields were identical on every pulse because both ids have five letters.
    expect(dario).not.toEqual(tomas);
  });

  it("a draw depends on the whole id, not its length", async () => {
    const vasco = await drawPulses("vasco");
    const vasci = await drawPulses("vasci");

    expect(vasco).not.toEqual(vasci);
  });
});
