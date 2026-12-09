import type {
  AgentState,
  GoalLayerConfig,
  Memory,
  SocialEmotions,
} from "@perfectman/shared";
import { createId } from "@perfectman/shared";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  AgentConfigRegistry,
  type ConfiguredAgent,
} from "../agent/agent-config-registry.js";
import { AgentRuntime } from "../agent/agent-runtime.js";
import { hotelBudgetRegistration, llmBudget, type LLMBudgetTracker } from "../llm/llm-budget.js";
import type { HotelSimulationOptions } from "../simulation/hotel-options.js";
import { inflatePersonaConfig } from "./simulation-config.parse.js";
import {
  InMemoryAgentStateRepository,
  InMemoryChannelRepository,
  InMemoryEventRepository,
  InMemorySimulationRepository,
} from "../simulation/in-memory-stores.js";
// SQLite is loaded on demand (`persistence.type === "sqlite"`), so an in-memory
// run, such as a hotel run, never loads better-sqlite3.
import type { DB } from "../persistence/sqlite/database.js";
import {
  SimulationRuntime,
  type SimulationRuntimeRepositories,
} from "../simulation/simulation-runtime.js";
import { ChannelRegistry } from "../simulation/channel-registry.js";
import { GoalRegistry } from "../simulation/world/goal-registry.js";
import {
  WorldEvaluator,
  resolveGoalLayerConfig,
  type GoalLayerRuntime,
  type GoalRegistryPersister,
} from "../simulation/world/world-evaluator.js";
import type { IDeliveryGateway } from "../simulation/scheduler-contracts.js";
// Direct module imports, not the `delivery/` barrel: the barrel also exports the
// Discord gateway, which would load discord.js at init (hotel-package.md 19.1).
import { CompositeDeliveryGateway } from "../delivery/composite-delivery-gateway.js";
import { HtmlSnapshotGateway } from "../delivery/html-snapshot-gateway.js";
import { MockDeliveryGateway } from "../delivery/mock-delivery-gateway.js";
import { StdoutDeliveryGateway } from "../delivery/stdout-delivery-gateway.js";
import type {
  AgentConfig,
  BuildConfiguredSimulationOptions,
  ConfiguredSimulationHandle,
  DebugConfig,
  DeliveryGatewayConfig,
  GatewayRuntimeMetadata,
  PersistenceConfig,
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

export async function buildConfiguredSimulation(
  config: SimulationAppConfig,
  options: BuildConfiguredSimulationOptions = {},
): Promise<ConfiguredSimulationHandle> {
  const simulationId = config.simulation.id ?? createId();
  const persistence = await createRepositories(config.persistence, options.hotel);
  const meta = buildGatewayRuntimeMetadata(config, simulationId);
  const gateways = await createGateways(config, meta);
  for (const [id, factory] of Object.entries(options.extraGateways ?? {})) {
    if (id in gateways) {
      throw new Error(`Injected gateway id "${id}" collides with a configured delivery gateway`);
    }
    gateways[id] = factory(meta);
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
    // Per-simulation registration on the shared tracker; a hotel run is warn-only.
    llmBudget.registerLimits(
      simulationId,
      options.hotel ? hotelBudgetRegistration(options.hotel.budget) : config.simulation.settings,
    );
  }
  // Fresh simulation, fresh rate windows (#147): the shared singleton keeps
  // usage keyed by simulationId across builds in one process (CLI reruns,
  // back-to-back eval runs, restart tests re-attaching the same id), so a
  // new build must not inherit another run's wall-clock usage. Limits are
  // kept — reset() only clears recorded calls/tokens.
  (budget as LLMBudgetTracker).reset(simulationId);

  const runtime = new SimulationRuntime({
    delivery,
    agentRuntime:
      options.agentRuntimeFactory?.(registry) ??
      new AgentRuntime(undefined, registry),
    llmBudget: budget,
    repositories: persistence.repositories,
    ...(options.stepResolver ? { stepResolver: options.stepResolver } : {}),
  });

  const goalLayer = config.goalLayer?.enabled
    ? await buildGoalLayerRuntime(
        config.goalLayer,
        simulationId,
        persistence.repositories,
        configuredAgents,
        // The goal client routes through canCall/recordUsage, which live on
        // the tracker (the singleton and the injected test seam are both
        // LLMBudgetTracker instances typed as the minimal getPriority seam).
        budget as LLMBudgetTracker,
      )
    : undefined;

  const agentContexts = config.agents.map((agent) => ({
    id: agent.id,
    state: makeAgentState(agent, simulationId),
    persona: registry.getPersona(agent.id),
    // The name the room addresses this agent by: the prompt profile's (a
    // scene re-skin lands there), which mention parsing must match.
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
    ...(goalLayer ? { goalLayer } : {}),
    ...(config.storyClock ? { storyClock: config.storyClock } : {}),
    ...(options.hotel ? { hotel: options.hotel } : {}),
  });

  return {
    runtime,
    simulationId: simulation.id,
    gateways,
    repositories: persistence.repositories,
    budget: budget as LLMBudgetTracker,
    async close(): Promise<void> {
      if (!options.llmBudget) llmBudget.forget(simulationId);
      if (persistence.db) {
        const { closeDatabase } = await import("../persistence/sqlite/database.js");
        closeDatabase(persistence.db);
      }
    },
  };
}

/** The goal-registry persister rides the existing single repo-selection point
 *  (D-33): present only in the sqlite branch; memory stays byte-identical. */
type SimulationRepositoriesWithGoalRegistry = SimulationRuntimeRepositories & {
  goalRegistryRepo?: GoalRegistryPersister;
};

/**
 * Goal-layer runtime wiring: resolve defaults, rebuild the registry from the
 * committed log (empty for fresh sims), overlay the stored self-verdict
 * junction (sqlite mode), wire per-agent LLM configs + the shared budget into
 * the evaluator for llm mode, and hand the evaluator to the runtime for the
 * pulse hook.
 */
async function buildGoalLayerRuntime(
  parsed: GoalLayerConfig,
  simulationId: string,
  repositories: SimulationRepositoriesWithGoalRegistry,
  agents: ConfiguredAgent[],
  budget: LLMBudgetTracker,
): Promise<GoalLayerRuntime> {
  const config = resolveGoalLayerConfig(parsed);
  const log = await repositories.eventRepo.getCommittedThrough(
    simulationId,
    Number.MAX_SAFE_INTEGER,
  );
  const registry = new GoalRegistry(log);
  for (const entry of (await repositories.goalRegistryRepo?.loadSelfVerdicts(simulationId)) ?? []) {
    // Drop rows whose goal never re-emerged on this log (failed-append
    // reviews or older runs leave orphaned junction rows behind).
    if (!registry.getGoal(entry.goalId)) continue;
    registry.recordSelfVerdict(entry.goalId, entry.verdict, entry.source);
  }
  const evaluator = new WorldEvaluator(
    repositories.eventRepo,
    repositories.agentStateRepo,
    new ChannelRegistry(repositories.channelRepo),
    registry,
    config,
    {
      simulationId,
      llmConfigs: new Map(agents.map((agent) => [agent.id, agent.llm])),
      budget,
    },
    repositories.goalRegistryRepo,
  );
  return { config, evaluator };
}

async function createRepositories(
  config: PersistenceConfig,
  hotel?: HotelSimulationOptions,
): Promise<{
  repositories: SimulationRepositoriesWithGoalRegistry;
  db?: DB;
}> {
  if (config.type === "sqlite") {
    if (config.path !== ":memory:") {
      mkdirSync(dirname(config.path), { recursive: true });
    }
    const { openDatabase } = await import("../persistence/sqlite/database.js");
    const {
      SqliteAgentStateRepository,
      SqliteChannelRepository,
      SqliteEventRepository,
      SqliteGoalRegistryRepository,
      SqliteSimulationRepository,
    } = await import("../persistence/sqlite/index.js");
    const db = openDatabase(config.path);
    return {
      db,
      repositories: {
        eventRepo: new SqliteEventRepository(db),
        agentStateRepo: new SqliteAgentStateRepository(db),
        simRepo: new SqliteSimulationRepository(db),
        channelRepo: new SqliteChannelRepository(db),
        goalRegistryRepo: new SqliteGoalRegistryRepository(db),
      },
    };
  }

  return {
    repositories: {
      eventRepo: new InMemoryEventRepository(hotel?.eventRetention),
      agentStateRepo: new InMemoryAgentStateRepository(),
      simRepo: new InMemorySimulationRepository(),
      channelRepo: new InMemoryChannelRepository(),
    },
  };
}

type GatewayFactory = (
  cfg: DeliveryGatewayConfig,
  debug: DebugConfig | undefined,
  meta: GatewayRuntimeMetadata,
) => IDeliveryGateway | Promise<IDeliveryGateway>;

const GATEWAY_FACTORIES: Record<DeliveryGatewayConfig["type"], GatewayFactory> =
  {
    mock: (_cfg, _debug, meta) => new MockDeliveryGateway(meta),
    "html-snapshot": (cfg, _debug, meta) =>
      new HtmlSnapshotGateway(
        meta,
        (cfg as Extract<DeliveryGatewayConfig, { type: "html-snapshot" }>).outputPath,
      ),
    stdout: (cfg, debug, meta) =>
      new StdoutDeliveryGateway(
        (cfg as Extract<DeliveryGatewayConfig, { type: "stdout" }>).debug ??
          debug?.operatorEvents ??
          false,
        meta,
      ),
    discord: async (cfg) => {
      const discordCfg = cfg as Extract<DeliveryGatewayConfig, { type: "discord" }>;
      const { parseDiscordGatewayConfig, validateDiscordGatewayConfig } = await import(
        "../discord/discord-config.js"
      );
      const parsed = parseDiscordGatewayConfig({
        guildId: discordCfg.guildId,
        managerBotTokenEnv: discordCfg.managerBotTokenEnv,
        personaBots: discordCfg.personaBots,
        setupMode: discordCfg.setupMode,
      });
      validateDiscordGatewayConfig(parsed);

      const { BotRegistry } = await import("../discord/bot-registry.js");
      const { DiscordJsGuildAdapter } = await import("../discord/discord-guild-adapter.js");
      const { ChannelMap } = await import("../discord/channel-map.js");
      const { DiscordRoleManager } = await import("../discord/role-manager.js");
      const { DiscordRateLimiter } = await import("../discord/discord-rate-limiter.js");
      const { DiscordDeliveryGateway } = await import("../discord/discord-gateway.js");

      const registry = new BotRegistry(parsed.guildId);
      for (const bot of parsed.personaBots) {
        await registry.startPersonaBot(bot.agentId, bot.token);
      }
      if (parsed.managerBotToken) {
        await registry.startManagerBot(parsed.managerBotToken);
      }

      const managerOrFirst = (() => {
        try { return registry.getManagerBot(); }
        catch { return registry.get(parsed.personaBots[0]!.agentId); }
      })();

      const managerGuildPort = new DiscordJsGuildAdapter(managerOrFirst.guild);
      const guildPortByAgent = new Map(
        registry.allAgentIds().map((id) => [
          id,
          new DiscordJsGuildAdapter(registry.get(id).guild),
        ]),
      );

      const channelMap = new ChannelMap();
      const botUserIdByAgentId = new Map(
        registry.allAgentIds().map((id) => [id, registry.getUserId(id)]),
      );
      const roleManager = new DiscordRoleManager({
        guild: managerGuildPort,
        channelMap,
        botUserIdByAgentId,
        discordGuildId: parsed.guildId,
      });

      return new DiscordDeliveryGateway({
        simulationId: discordCfg.id,
        config: parsed,
        botRegistry: registry,
        managerGuildPort,
        guildPortByAgent,
        channelMap,
        roleManager,
        rateLimiter: new DiscordRateLimiter(),
      });
    },
  };

function buildGatewayRuntimeMetadata(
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

async function createGateways(
  config: SimulationAppConfig,
  meta: GatewayRuntimeMetadata,
): Promise<Record<string, IDeliveryGateway>> {
  const result: Record<string, IDeliveryGateway> = {};
  for (const gateway of config.deliveryGateways) {
    result[gateway.id] = await GATEWAY_FACTORIES[gateway.type](
      gateway,
      config.debug,
      meta,
    );
  }
  if (
    config.debug?.stdoutDelivery &&
    !config.deliveryGateways.some((g) => g.type === "stdout")
  ) {
    result["stdout-debug"] = new StdoutDeliveryGateway(
      config.debug.operatorEvents ?? false,
    );
  }
  return result;
}

function makeAgentState(agent: AgentConfig, simulationId: string): AgentState {
  const now = Date.now();
  // Simulated-clock epoch: PulseScheduler starts simTime at 0 and advances it by
  // pulseIntervalMs per pulse. Memory ages are read against that clock.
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
      // Memory timestamps live on the simulated clock (PulseScheduler.simTime,
      // which starts at 0), not wall-clock time: decay and eviction measure age
      // in pulses off that clock. A seeded memory predates pulse 1, so it is
      // stamped at the simulated epoch.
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

