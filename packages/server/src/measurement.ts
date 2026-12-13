/**
 * Measurement-only server surface.
 *
 * Importing this subpath excludes the product composition root, provider SDK
 * transports, persistence, Discord, HTTP, hotel facade/connectivity, and
 * browser machinery. It is not yet a claim that every hotel-conditioned
 * cognition string/helper has been extracted: a small residual set of embedded
 * hotel prompt/arbitration modules remains reachable through the measurement
 * runtime and is inventoried explicitly by the closure checker.
 *
 * Runtime exports are the provider-inverted measurement runtime and memory/mock
 * composition helpers. They implement no provider fallback and resolve no
 * ambient credentials or endpoints; executable model access must arrive as an
 * explicit host capability.
 */

export const SERVER_MEASUREMENT_SURFACE = Object.freeze({
  kind: "perfectman-server-measurement-surface",
  schemaVersion: 1,
  artifactStatus: "machinery-only-non-evidence",
} as const);

export { MeasurementAgentRuntime } from "./agent/agent-runtime.core.js";
export { AgentConfigRegistry } from "./agent/agent-config-registry.js";
export type { ConfiguredAgent } from "./agent/agent-config-registry.js";
export { ENGINE_MOTIVE_PREFIXES, isEngineAuthoredMotive } from "./agent/engine-motive.js";
export { personaPackToProfile } from "./agent/persona-loader.js";
export {
  isNearRepeat,
  normalizeWords,
  REPETITION_SIMILARITY_THRESHOLD,
  similarity,
} from "./agent/repetition-guard.js";
export { llmBudget } from "./llm/llm-budget.js";
export type { LLMBudgetTracker } from "./llm/llm-budget.js";
export { MockDeliveryGateway } from "./delivery/mock-delivery-gateway.js";
export {
  buildMeasurementSimulation,
  type MeasurementSimulationBuildOptions,
} from "./config/simulation-config.measurement.js";
export type { LLMConfig } from "./llm/llm-config.js";
export type { LLMProvider, LLMProviderResult } from "./llm/llm-provider.js";
export type {
  AgentRuntimeContext,
  AgentRuntimeOutput,
  BuiltPrompt,
  PromptImage,
  PromptTrim,
} from "./agent/agent-runtime.types.js";
export type {
  PersonaPromptProfile,
  PersonaStyleExamples,
  RelationshipPromptBias,
} from "./agent/persona-prompt-profile.js";
export type { RepetitionPolicy } from "./agent/repetition-guard.js";
export type {
  AgentConfig,
  ConfiguredSimulationHandle,
  SimulationAppConfig,
} from "./config/simulation-config.types.js";
