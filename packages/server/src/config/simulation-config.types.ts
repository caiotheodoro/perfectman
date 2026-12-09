import type { StoryClockConfig } from "../simulation/story-clock.js";
import type { SceneLook } from "@perfectman/shared";
import type {
  ChannelType,
  CoreMood,
  GoalLayerConfig,
  JudgeAppConfig,
  Memory,
  PersonaConfig,
  PresenceMode,
  RelationalState,
  SimulationSettings,
  SocialEmotions,
} from "@perfectman/shared";
import type { AgentConfigRegistry } from "../agent/agent-config-registry.js";
import type { PersonaPromptProfile } from "../agent/persona-prompt-profile.js";
import type { LLMConfig } from "../llm/llm-config.js";
import type { LLMBudgetTracker } from "../llm/llm-budget.js";
import type {
  SimulationRuntime,
  SimulationRuntimeConfig,
  SimulationRuntimeRepositories,
} from "../simulation/simulation-runtime.js";
import type { IDeliveryGateway } from "../simulation/scheduler-contracts.js";
import type { HotelSimulationOptions } from "../simulation/hotel-options.js";
import type {
  AgentRuntime as SchedulerAgentRuntime,
  LLMBudget,
} from "../simulation/pulse-scheduler.js";

export type SimulationAppConfig = {
  simulation: {
    id?: string;
    name: string;
    seed: number;
    settings: SimulationSettings;
  };
  persistence: PersistenceConfig;
  debug?: DebugConfig;
  deliveryGateways: DeliveryGatewayConfig[];
  channels: InitialChannelConfig[];
  agents: AgentConfig[];
  /** Optional judge section — the same file describes agents AND judge. */
  judge?: JudgeAppConfig;
  /** Optional goal-layer section — emergent goal review, verdicts, ending gate. */
  goalLayer?: GoalLayerConfig;
  /** Optional scene clock shown to the characters; presentation only. */
  storyClock?: StoryClockConfig;
  /** Optional place, props and side rooms the viewer draws; presentation only. */
  look?: SceneLook;
  /** If set, a synthetic host message is injected into the default channel before pulse 0. */
  hostStartingMessage?: string;
};

export type PersistenceConfig =
  | { type: "memory" }
  | { type: "sqlite"; path: string };

export type DebugConfig = {
  operatorEvents?: boolean;
  pulseMetrics?: boolean;
  stdoutDelivery?: boolean;
};

export type DeliveryGatewayConfig =
  | { id: string; type: "mock" }
  | { id: string; type: "stdout"; debug?: boolean }
  | { id: string; type: "html-snapshot"; outputPath: string }
  | {
      id: string;
      type: "discord";
      guildId: string;
      personaBots: Array<{ agentId: string; tokenEnv: string }>;
      managerBotTokenEnv?: string;
      setupMode?: "readonly_existing" | "manage_channels";
    };

/** Construction-time runtime metadata (US-003 / FR-004): the stream carries ids only. */
export type GatewayRuntimeMetadata = {
  simulationId: string;
  simulationName: string;
  agents: Record<
    string,
    {
      name: string;
      archetype: string;
      /** How the person writes and how much, for lettering and posture; absent when the persona does not say. */
      writingStyle?: string;
      language?: string;
      messageLength?: PersonaPromptProfile["messageLength"];
    }
  >;
  channels: Record<string, { name: string }>;
  /** Scene clock and look, so a replay can light and draw the place without the config. */
  storyClock?: StoryClockConfig;
  look?: SceneLook;
};

export type InitialChannelConfig = {
  id: string;
  type: ChannelType;
  name: string;
  memberAgentIds: string[];
  default?: boolean;
  createdBy?: string;
  spectatorVisible?: boolean;
  operatorVisible?: boolean;
  createdForMotives?: string[];
};

export type InitialMemory = Pick<Memory, "type" | "subjectAgentIds" | "summary" | "emotionalTone"> & {
  confidence?: number;
  intensity?: number;
};

export type AgentConfig = {
  id: string;
  presence?: PresenceMode;
  persona: ConfigPersona;
  promptProfile: PersonaPromptProfile;
  llm: LLMConfig;
  initialCoreMood?: CoreMood;
  initialSocialEmotions?: SocialEmotions;
  relationalStates?: Record<string, RelationalState>;
  arrivalPulse?: number | null;
  initialMemories?: InitialMemory[];
};

export type ConfiguredSimulationHandle = {
  runtime: SimulationRuntime;
  simulationId: string;
  gateways: Record<string, IDeliveryGateway>;
  repositories: SimulationRuntimeRepositories;
  /** The tracker this simulation's calls are metered on (warnings, usage and latency percentiles). */
  budget: LLMBudgetTracker;
  close(): Promise<void>;
};

export type BuildConfiguredSimulationOptions = {
  agentRuntimeFactory?: (
    registry: AgentConfigRegistry,
  ) => SchedulerAgentRuntime;
  llmBudget?: LLMBudget;
  /**
   * Replaces the engine step of every pulse. The behavior tests use it to run
   * the engine with one stage switched off; absent, nothing about the build changes.
   */
  stepResolver?: SimulationRuntimeConfig["stepResolver"];
  /** Restart resume: attach to an existing simulations row instead of
   *  inserting (a fixed-id create against a surviving row without this flag
   *  keeps the loud PK failure). */
  attachExisting?: boolean;
  /**
   * Gateways the caller constructs and owns, merged in alongside the
   * configured ones. A factory rather than an instance because a gateway needs
   * `GatewayRuntimeMetadata`, which is derived here.
   *
   * This exists for gateways that have no file representation — a live SSE
   * connection cannot be named in `config/index.json` — so they stay out of the
   * `DeliveryGatewayConfig` union that file-based configs are parsed against.
   */
  extraGateways?: Record<string, (meta: GatewayRuntimeMetadata) => IDeliveryGateway>;
  /**
   * Hotel mode (ADR-0020 to 0024): split pulses, room speech arbiter, bounded
   * event reads and a body source. Absent, nothing about the build changes.
   */
  hotel?: HotelSimulationOptions;
};

export type ConfigPersona = Pick<
  PersonaConfig,
  "id" | "name" | "archetype" | "writingStyle" | "styleExamples"
>;
