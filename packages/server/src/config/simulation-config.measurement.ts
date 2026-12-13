import type { AgentState, Memory, SocialEmotions } from "@perfectman/shared";
import { createId } from "@perfectman/shared";
import {
  AgentConfigRegistry,
  type ConfiguredAgent,
} from "../agent/agent-config-registry.js";
import { MeasurementAgentRuntime } from "../agent/agent-runtime.core.js";
import { llmBudget, type LLMBudgetTracker } from "../llm/llm-budget.js";
import type { LLMBudget } from "../simulation/pulse-scheduler.js";
import { inflatePersonaConfig } from "./simulation-config.parse.js";
import {
  InMemoryAgentStateRepository,
  InMemoryChannelRepository,
  InMemoryEventRepository,
  InMemorySimulationRepository,
} from "../simulation/in-memory-stores.js";
import {
  SimulationRuntime,
  type SimulationRuntimeConfig,
  type SimulationRuntimeRepositories,
} from "../simulation/simulation-runtime.js";
import type { IDeliveryGateway } from "../simulation/scheduler-contracts.js";
import { CompositeDeliveryGateway } from "../delivery/composite-delivery-gateway.js";
import { MockDeliveryGateway } from "../delivery/mock-delivery-gateway.js";
import type {
  AgentConfig,
  ConfiguredSimulationHandle,
  GatewayRuntimeMetadata,
  SimulationAppConfig,
} from "./simulation-config.types.js";

const ZERO_SOCIAL: SocialEmotions = {
  jealousy: 0,
  envy: 0,
  humiliation: 0,
  pride: 0,
  shame: 0,
  affection: 0,
  resentment: 0,
  suspicion: 0,
  admiration: 0,
  contempt: 0,
  neediness: 0,
  socialAnxiety: 0,
  fearOfExclusion: 0,
  desireForStatus: 0,
  desireForIntimacy: 0,
};

export type MeasurementSimulationBuildOptions = {
  agentRuntimeFactory?: (
    registry: AgentConfigRegistry,
  ) => SimulationRuntimeConfig["agentRuntime"];
  llmBudget?: LLMBudget;
  stepResolver?: SimulationRuntimeConfig["stepResolver"];
  attachExisting?: boolean;
  extraGateways?: Record<string, (meta: GatewayRuntimeMetadata) => IDeliveryGateway>;
};

/**
 * Measurement composition root: in-memory repositories, mock/explicitly
 * injected delivery gateways, provider-inverted agent runtime, and no
 * SQLite/Discord/stdout/HTML/hotel/goal-layer branches. Unsupported product
 * integrations are setup errors here rather than deferred dynamic imports.
 */
export async function buildMeasurementSimulation(
  config: SimulationAppConfig,
  options: MeasurementSimulationBuildOptions = {},
): Promise<ConfiguredSimulationHandle> {
  if (config.persistence.type !== "memory") {
    throw new Error(`measurement simulation supports only memory persistence, got ${config.persistence.type}`);
  }
  if (config.goalLayer?.enabled) {
    throw new Error("measurement simulation does not compose the goal-layer runtime");
  }
  if (config.debug?.stdoutDelivery) {
    throw new Error("measurement simulation does not compose stdout delivery");
  }

  const simulationId = config.simulation.id ?? createId();
  const repositories: SimulationRuntimeRepositories = {
    eventRepo: new InMemoryEventRepository(),
    agentStateRepo: new InMemoryAgentStateRepository(),
    simRepo: new InMemorySimulationRepository(),
    channelRepo: new InMemoryChannelRepository(),
  };
  const meta = buildMeasurementGatewayRuntimeMetadata(config, simulationId);
  const gateways: Record<string, IDeliveryGateway> = {};
  for (const gateway of config.deliveryGateways) {
    if (gateway.type !== "mock") {
      throw new Error(`measurement simulation supports only mock delivery gateways, got ${gateway.type}`);
    }
    gateways[gateway.id] = new MockDeliveryGateway(meta);
  }
  for (const [id, factory] of Object.entries(options.extraGateways ?? {})) {
    if (id in gateways) {
      throw new Error(`Injected gateway id "${id}" collides with a configured delivery gateway`);
    }
    gateways[id] = factory(meta);
  }
  if (Object.keys(gateways).length === 0) {
    throw new Error("measurement simulation requires at least one mock or injected delivery gateway");
  }

  const delivery = new CompositeDeliveryGateway(Object.values(gateways));
  const configuredAgents = config.agents.map<ConfiguredAgent>((agent) => ({
    id: agent.id,
    persona: inflatePersonaConfig(agent.persona),
    promptProfile: agent.promptProfile,
    llm: agent.llm,
  }));
  const registry = new AgentConfigRegistry(configuredAgents);
  const budget = options.llmBudget ?? llmBudget;
  if (!options.llmBudget) {
    llmBudget.registerLimits(simulationId, config.simulation.settings);
  }
  (budget as LLMBudgetTracker).reset(simulationId);

  const runtime = new SimulationRuntime({
    delivery,
    agentRuntime:
      options.agentRuntimeFactory?.(registry) ??
      new MeasurementAgentRuntime(undefined, registry),
    llmBudget: budget,
    repositories,
    ...(options.stepResolver ? { stepResolver: options.stepResolver } : {}),
  });

  const agentContexts = config.agents.map((agent) => ({
    id: agent.id,
    state: makeMeasurementAgentState(agent, simulationId),
    persona: registry.getPersona(agent.id),
    displayName: agent.promptProfile.displayName,
    ...(agent.promptProfile.responseDelayMs ? { responseDelayMs: agent.promptProfile.responseDelayMs } : {}),
  }));

  const simulation = await runtime.createSimulation({
    id: simulationId,
    name: config.simulation.name,
    seed: config.simulation.seed,
    settings: config.simulation.settings,
    agentContexts,
    channels: config.channels,
    attachExisting: options.attachExisting,
    ...(config.storyClock ? { storyClock: config.storyClock } : {}),
  });

  return {
    runtime,
    simulationId: simulation.id,
    gateways,
    repositories,
    budget: budget as LLMBudgetTracker,
    close(): Promise<void> {
      if (!options.llmBudget) llmBudget.forget(simulationId);
      return Promise.resolve();
    },
  };
}

function buildMeasurementGatewayRuntimeMetadata(
  config: SimulationAppConfig,
  simulationId: string,
): GatewayRuntimeMetadata {
  const agents: GatewayRuntimeMetadata["agents"] = {};
  for (const agent of config.agents) {
    agents[agent.id] = {
      name: agent.persona.name,
      archetype: agent.persona.archetype,
      ...(agent.persona.writingStyle ? { writingStyle: agent.persona.writingStyle } : {}),
      ...(agent.promptProfile.language ? { language: agent.promptProfile.language } : {}),
      ...(agent.promptProfile.messageLength ? { messageLength: agent.promptProfile.messageLength } : {}),
    };
  }
  const channels: GatewayRuntimeMetadata["channels"] = {};
  for (const channel of config.channels) {
    channels[channel.id] = { name: channel.name };
  }
  return {
    simulationId,
    simulationName: config.simulation.name,
    agents,
    channels,
    ...(config.storyClock ? { storyClock: config.storyClock } : {}),
    ...(config.look ? { look: config.look } : {}),
  };
}

function makeMeasurementAgentState(agent: AgentConfig, simulationId: string): AgentState {
  const now = Date.now();
  const SIM_EPOCH = 0;
  const persona = inflatePersonaConfig(agent.persona);
  return {
    agentId: agent.id,
    simulationId,
    personaId: persona.id,
    presence: agent.presence ?? "active",
    coreMood: agent.initialCoreMood ?? {
      valence: persona.baselineValence,
      arousal: persona.baselineArousal,
      stability: persona.baselineStability,
      energy: persona.baselineEnergy,
      circumplexAngle: 0,
      circumplexRadius: Math.min(
        1,
        Math.abs(persona.baselineValence) + persona.baselineArousal / 2,
      ),
      momentumValence: 0,
      momentumArousal: 0,
    },
    socialEmotions: agent.initialSocialEmotions ?? { ...ZERO_SOCIAL },
    relationalStates: new Map(Object.entries(agent.relationalStates ?? {})),
    memories: (agent.initialMemories ?? []).map((m): Memory => ({
      id: createId(),
      agentId: agent.id,
      simulationId,
      type: m.type,
      subjectAgentIds: m.subjectAgentIds,
      sourceEventIds: [],
      summary: m.summary,
      emotionalTone: m.emotionalTone,
      confidence: m.confidence ?? 0.8,
      intensity: m.intensity ?? 0,
      unresolved: false,
      createdAt: SIM_EPOCH,
      lastReinforcedAt: SIM_EPOCH,
    })),
    initiativeAccumulators: [],
    lastProcessedEventId: null,
    lastActionAt: null,
    lastRuminationPulse: null,
    arrivalPulse: agent.arrivalPulse ?? null,
    createdAt: now,
    updatedAt: now,
  };
}
