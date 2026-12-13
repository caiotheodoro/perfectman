/**
 * Measurement-only eval surface.
 *
 * Importing this subpath excludes the broad eval barrel, video/browser/drama
 * probe facades, and the legacy provider fallback. It exposes the provider-
 * inverted measurement scenario runner and deterministic core probes as
 * machinery-only runtime exports. A measurement row receives witness/model
 * execution explicitly from the host-controlled workload harness; this module
 * resolves no ambient credentials, endpoints, seeds, or transports.
 */

export const EVAL_MEASUREMENT_SURFACE = Object.freeze({
  kind: "perfectman-eval-measurement-surface",
  schemaVersion: 1,
  artifactStatus: "machinery-only-non-evidence",
} as const);

// Re-export the authoritative shared runtime union through the measurement
// surface so consumers do not duplicate or drift from operator-event truth.
export { OPERATOR_EVENT_TYPES } from "@perfectman/shared/operator";
export type {
  RoleplayScenario,
  ScenarioPersonaBundle,
  PersonaConfig,
  PersonaPack,
  CommittedEvent,
  AgentState,
} from "@perfectman/shared";
export type { EngineAblation } from "@perfectman/engine";
export {
  MeasurementScenarioRunner,
  countFallbacks,
  countHoldConsults,
  personaBundleResolver,
  personaRegistryResolver,
  scenarioToConfig,
} from "./run/measurement-scenario-runner.js";
export type {
  HoldConsultCounts,
  LlmFailureRecord,
  RunnerOpts,
  RunnerPersonaRegistry,
  ScenarioPersonaResolution,
  ScenarioPersonaResolver,
  ScenarioRunArtifact,
} from "./run/measurement-scenario-runner.js";
export { eventsToBehavioral } from "./probes/adapter.js";
export { runAllProbes } from "./probes/core.js";
// Deliberately exported only as an explicit machinery-only mock fixture capability.
// MeasurementScenarioRunner never selects it implicitly; a fixture host must pass it itself.
export { measurementPersonaAwareProviderFactory } from "./bench/persona-aware-mock-core.js";
export type {
  BehavioralEvent,
  BehavioralEventKind,
  ProbeBound,
  ProbeInput,
  ProbeResult,
} from "./probes/types.js";
export type { SignalOutcome } from "./run/signal-checker.js";
