/**
 * MeasurementScenarioRunner — runs a RoleplayScenario against the real pipeline
 * (engine → AgentRuntime → scheduler → resolver → projections) and collects
 * the artifacts the benchmark scores: events, agent states, LLM call counts,
 * fallbacks, probe results, and expected-signal outcomes.
 */

import { runEngineStep,type EngineAblation } from "@perfectman/engine";
import type {
AgentConfig,
LLMConfig,
LLMProvider,
PersonaPromptProfile,
RepetitionPolicy,
SimulationAppConfig
} from "@perfectman/server/measurement";
import {
AgentConfigRegistry,
MeasurementAgentRuntime,
MockDeliveryGateway,
buildMeasurementSimulation,
isEngineAuthoredMotive,
llmBudget,
personaPackToProfile
} from "@perfectman/server/measurement";
import type { EngineSnapshot,EngineStepResult,OperatorEvent } from "@perfectman/shared";
import {
getPersonaById,
getPersonaPackById,
type AgentSeedSpec,
type AgentState,
type CommittedEvent,
type EventSeedSpec,
type Memory,
type PersonaConfig,
type PersonaPack,
type RoleplayScenario,
type ScenarioPersonaBundle,
} from "@perfectman/shared";
import { runAllProbes,type ProbeResult } from "../probes/core.js";
import { eventsToBehavioral as eventsToBehavioralAdapter } from "../probes/adapter.js";
import { checkExpectedSignals,type SignalOutcome } from "./signal-checker.js";


/** Exact persona data resolved for one scenario cast reference. */
export type ScenarioPersonaResolution = {
  persona: PersonaConfig;
  pack?: PersonaPack;
};

/**
 * Dependency-injected persona substrate. Resolution is exact and
 * fail-closed: a resolver may not rename, alias, or substitute a different
 * persona for the id the scenario wrote.
 */
export type ScenarioPersonaResolver = {
  id: string;
  resolve(personaId: string): ScenarioPersonaResolution | undefined;
};

export type RunnerPersonaRegistry = {
  configs: readonly PersonaConfig[];
  packs: readonly PersonaPack[];
};

export type ScenarioPersonaResolutionOptions = {
  personaResolver?: ScenarioPersonaResolver;
  /** Explicit config/pack registry for measurement runs. Unknown ids throw during exact resolution. */
  personas?: RunnerPersonaRegistry;
};

function requireBundleShape(bundle: ScenarioPersonaBundle): void {
  if (bundle.schemaVersion !== 1) throw new Error(`persona bundle ${bundle.id} has unsupported schemaVersion ${String(bundle.schemaVersion)}`);
  if (!Array.isArray(bundle.personas)) throw new Error(`persona bundle ${bundle.id} has no personas array`);
  const seen = new Set<string>();
  for (const entry of bundle.personas) {
    const id = entry?.persona?.id;
    if (typeof id !== "string" || id.length === 0) throw new Error(`persona bundle ${bundle.id} has an entry with no persona.id`);
    if (seen.has(id)) throw new Error(`persona bundle ${bundle.id} duplicates persona id ${id}`);
    seen.add(id);
    if (entry.pack && entry.pack.personaId !== id) {
      throw new Error(`persona bundle ${bundle.id} pack ${entry.pack.personaId} is attached to persona ${id}`);
    }
  }
}

/** Exact resolver over an explicit measurement bundle. Unknown ids resolve to undefined; the runner turns that into a hard error. */
export function personaBundleResolver(bundle: ScenarioPersonaBundle): ScenarioPersonaResolver {
  requireBundleShape(bundle);
  const entries = new Map(bundle.personas.map((entry) => [entry.persona.id, entry]));
  return {
    id: `bundle:${bundle.id}`,
    resolve: (personaId) => entries.get(personaId),
  };
}

/**
 * The legacy bench's canonical substrate, named explicitly at the call site.
 * It is exact-only: the historical first-persona substitution is not part of
 * this resolver. Every registered legacy scenario already references a
 * canonical id, so exact resolution preserves the bench's reachable semantics
 * while removing the silent contamination path.
 */
export function canonicalPersonaResolver(): ScenarioPersonaResolver {
  return {
    id: "canonical-exact-v1",
    resolve: (personaId) => {
      const persona = getPersonaById(personaId);
      if (!persona) return undefined;
      const pack = getPersonaPackById(personaId);
      return { persona, ...(pack ? { pack } : {}) };
    },
  };
}

/** Exact resolver over a caller-supplied config/pack registry. */
export function personaRegistryResolver(registry: RunnerPersonaRegistry): ScenarioPersonaResolver {
  const configs = new Map<string, PersonaConfig>();
  for (const persona of registry.configs) {
    if (configs.has(persona.id)) throw new Error(`persona registry duplicates config id ${persona.id}`);
    configs.set(persona.id, persona);
  }
  const packs = new Map<string, PersonaPack>();
  for (const pack of registry.packs) {
    if (packs.has(pack.personaId)) throw new Error(`persona registry duplicates pack id ${pack.personaId}`);
    if (!configs.has(pack.personaId)) throw new Error(`persona registry pack ${pack.personaId} has no matching config`);
    packs.set(pack.personaId, pack);
  }
  for (const persona of registry.configs) {
    if (!packs.has(persona.id)) {
      throw new Error(`persona registry config ${persona.id} has no matching pack; explicit registries are one-to-one and fail closed even in mock mode`);
    }
  }
  return {
    id: "runner-persona-registry-v1",
    resolve: (personaId) => {
      const persona = configs.get(personaId);
      if (!persona) return undefined;
      const pack = packs.get(personaId);
      return { persona, ...(pack ? { pack } : {}) };
    },
  };
}

function defaultPersonaResolver(scenario: RoleplayScenario): ScenarioPersonaResolver {
  return scenario.personaBundle ? personaBundleResolver(scenario.personaBundle) : canonicalPersonaResolver();
}

function choosePersonaResolver(scenario: RoleplayScenario, opts: ScenarioPersonaResolutionOptions): ScenarioPersonaResolver {
  if (opts.personas && opts.personaResolver) {
    throw new Error("pass either RunnerOpts.personas or RunnerOpts.personaResolver, not both");
  }
  if (opts.personas) return personaRegistryResolver(opts.personas);
  return opts.personaResolver ?? defaultPersonaResolver(scenario);
}

function requireScenarioPersona(
  resolver: ScenarioPersonaResolver,
  scenario: RoleplayScenario,
  spec: Pick<AgentSeedSpec, "agentId" | "personaId">,
): ScenarioPersonaResolution {
  const resolved = resolver.resolve(spec.personaId);
  if (!resolved) {
    throw new Error(
      `Unknown persona "${spec.personaId}" for agent "${spec.agentId}" in scenario "${scenario.id}" under resolver ${resolver.id}; persona resolution is fail-closed and no canonical substitute was applied`,
    );
  }
  if (resolved.persona.id !== spec.personaId) {
    throw new Error(
      `Persona resolver ${resolver.id} substituted "${resolved.persona.id}" for requested persona "${spec.personaId}" in scenario "${scenario.id}"; exact ids are required`,
    );
  }
  if (resolved.pack && resolved.pack.personaId !== spec.personaId) {
    throw new Error(
      `Persona resolver ${resolver.id} attached pack "${resolved.pack.personaId}" to requested persona "${spec.personaId}" in scenario "${scenario.id}"`,
    );
  }
  return resolved;
}

/**
 * `buildConfiguredSimulation` inflates config personas through the canonical
 * registry before it invokes the runtime factory. The factory is the one seam
 * that runs before agent contexts are captured, so reinstall the scenario's
 * exact resolved objects on the mutable configured-agent records there. For
 * canonical ids these are the same calibration values the bench already used;
 * for an explicit measurement bundle this is what prevents a silent default
 * calibration substitution inside server config inflation.
 */
function installResolvedPersonas(
  registry: AgentConfigRegistry,
  scenario: RoleplayScenario,
  personaResolver: ScenarioPersonaResolver,
): void {
  const specs = new Map(scenario.agents.map((spec) => [spec.agentId, spec]));
  for (const configured of registry.list()) {
    const spec = specs.get(configured.id);
    if (!spec) throw new Error(`configured agent ${configured.id} is absent from scenario ${scenario.id}`);
    configured.persona = requireScenarioPersona(personaResolver, scenario, spec).persona;
  }
}

export type RunnerOpts = {
  /** Explicit provider capability. There is no implicit mock/local provider fallback. */
  providerFactory?: (llmConfig: LLMConfig, agentId: string) => LLMProvider;
  /** Explicit provider mode; omitting it is a setup error, not a silent mock selection. */
  llmMode?: "mock" | "local";
  pulseLimit?: number;
  /** Run every pulse with these engine stages switched off (the mechanism-off arm). */
  ablation?: EngineAblation;
  /**
   * Control arms only (scripts/ci/bench-control-arms.mjs): replaces what the engine step returned
   * before the runtime acts on it. The bench and the gate never set it.
   */
  stepWrap?: (result: EngineStepResult, snapshot: EngineSnapshot) => EngineStepResult;
  repetition?: RepetitionPolicy;
  /** Sampling seed for measurement witness calls; explicit in the row manifest. */
  seed?: number;
  /** Served/model artifact id for measurement witness requests. Never an endpoint or credential. */
  modelId?: string;
  /** Explicit persona substrate. Omitting it uses the scenario's embedded bundle when present, otherwise the exact canonical registry. */
  personaResolver?: ScenarioPersonaResolver;
  /** Persona registry for this run. Experiment 5 passes the clean-room set. Unknown ids throw. */
  personas?: RunnerPersonaRegistry;
};

export type ScenarioRunArtifact = {
  scenarioId: string;
  events: CommittedEvent[];
  agentStates: Map<string, AgentState>;
  llmCalls: Map<string, number>;
  fallbackCount: number;
  operatorFailures: number;
  /** Retries that fixed a guard violation on the first attempt — not a
   *  terminal failure, but not free either (see `llm_retry_recovered` in
   *  operator.types.ts). Optional so untyped test fixtures built before this
   *  field existed keep working. */
  recoveredFallbacks?: number;
  /** Committed no-op/guard records whose motive the engine wrote — the parse-failure cross-check for `fallbackCount`. */
  fallbackNoOps?: number;
  /** Operator events by type for the run (mock gateway only). */
  operatorEventCounts?: Partial<Record<OperatorEvent["type"], number>>;
  /** Every `llm_failure` / `llm_retry_recovered` with its detail and data (raw head, models) — the fallback forensics trail. */
  llmFailures?: LlmFailureRecord[];
  /** Memory proposals: committed `memory_written` events vs proposals the parser dropped as malformed. */
  memoryProposals?: { accepted: number; dropped: number };
  /** ADR-0017 hold consults: how many the model answered, how many it voiced (`no_op` with its own motive), how many it broke. */
  holdConsults?: HoldConsultCounts;
  /** `liveOnly` signals not evaluated because the run was in mock mode; never in `totalSignals`. */
  skippedSignals?: number;
  probeResults: ProbeResult[];
  signalResults: SignalOutcome[];
  passedSignals: number;
  totalSignals: number;
  latencyMs: number;
  pulseResults: number;
  /** Unique generation prompt versions observed across the run (attribution). */
  promptVersions: string[];
  /** Unique prompt template versions observed across the run (old-vs-new template comparison). */
  templateVersions: string[];
  /** Real provider wire-calls, including repetition-guard retries. */
  providerCalls?: number;
};

class TrackingRuntime {
  private readonly inner: MeasurementAgentRuntime;
  private readonly calls = new Map<string, number>();
  private readonly versions = new Set<string>();
  private readonly templateVersions = new Set<string>();
  private readonly providers = new Map<string, LLMProvider>();
  private readonly countedProviders = new Map<string, LLMProvider>();
  private providerCallsTotal = 0;

  constructor(
    registry: AgentConfigRegistry,
    factory: ((llmConfig: LLMConfig, agentId: string) => LLMProvider) | undefined,
    repetition?: RepetitionPolicy,
  ) {
    this.inner = new MeasurementAgentRuntime(
      undefined,
      registry,
      (llmConfig, agentId) => {
        // One provider instance per agent per scenario — per-call state
        // (channel caps, memory habits) must persist across pulses.
        let provider = this.providers.get(agentId);
        if (!provider) {
          // Injected factories override the single resolution site; without
          // one, the config's providerType routes through the factory.
          if (!factory) {
            throw new Error(`measurement scenario runner requires an explicit provider capability for agent ${agentId}; implicit provider resolution is forbidden`);
          }
          provider = factory(llmConfig, agentId);
          this.providers.set(agentId, provider);
        }
        // Per-turn `calls` counts generateIntent invocations, so a
        // repetition-guard retry is invisible there — but retries are the cost
        // side of the repetition policy, so wire calls are counted separately.
        let counted = this.countedProviders.get(agentId);
        if (!counted) {
          const inner = provider;
          counted = {
            generateIntent: (...providerArgs) => {
              this.providerCallsTotal++;
              return inner.generateIntent(...providerArgs);
            },
          };
          this.countedProviders.set(agentId, counted);
        }
        return counted;
      },
      repetition,
    );
  }

  providerCalls(): number {
    return this.providerCallsTotal;
  }

  async generateIntent(
    input: Parameters<MeasurementAgentRuntime["generateIntent"]>[0],
    context: Parameters<MeasurementAgentRuntime["generateIntent"]>[1],
  ): ReturnType<MeasurementAgentRuntime["generateIntent"]> {
    this.calls.set(input.agentId, (this.calls.get(input.agentId) ?? 0) + 1);
    const output = await this.inner.generateIntent(input, context);
    if (output.llmUsage?.promptVersion) this.versions.add(output.llmUsage.promptVersion);
    if (output.llmUsage?.promptTemplateVersion) this.templateVersions.add(output.llmUsage.promptTemplateVersion);
    return output;
  }

  callsFor(agentId: string): number {
    return this.calls.get(agentId) ?? 0;
  }

  totalCalls(): number {
    let t = 0;
    for (const v of this.calls.values()) t += v;
    return t;
  }

  versionsUsed(): string[] {
    return [...this.versions];
  }

  templateVersionsUsed(): string[] {
    return [...this.templateVersions];
  }
}

export class MeasurementScenarioRunner {
  static async run(scenario: RoleplayScenario, opts: RunnerOpts = {}): Promise<ScenarioRunArtifact> {
    // The cognition path records usage into the shared llmBudget singleton
    // with wall-clock stamps (#147). Reset this scenario's windows up front
    // so back-to-back runs in one process (e.g. the pinned-seed replay test)
    // start from identical budget state and stay deterministic.
    llmBudget.reset(scenario.id);
    const started = Date.now();
    const personaResolver = choosePersonaResolver(scenario, opts);
    const packs = new Map<string, PersonaPack>();
    // Resolve the whole cast before building or seeding anything. This is the
    // measurement boundary: an unknown id is a setup error, never a silent
    // canonical-persona substitution.
    const explicitNoncanonicalSubstrate =
      scenario.personaBundle !== undefined ||
      opts.personas !== undefined ||
      (opts.personaResolver !== undefined && opts.personaResolver.id !== "canonical-exact-v1");
    for (const spec of scenario.agents) {
      const resolved = requireScenarioPersona(personaResolver, scenario, spec);
      if (resolved.pack) {
        // Historical bench compatibility keyed packs by persona id; the mock
        // factory reads them by agent id. Keep the legacy canonical path byte-
        // stable, but expose explicit measurement packs under both keys so a
        // re-skinned measurement agent cannot silently fall back to the
        // generic mock persona.
        packs.set(spec.personaId, resolved.pack);
        if (explicitNoncanonicalSubstrate) packs.set(spec.agentId, resolved.pack);
      }
    }

    let tracking: TrackingRuntime | undefined;
    if (opts.providerFactory === undefined) {
      throw new Error(
        "MeasurementScenarioRunner requires an explicit providerFactory capability; no implicit mock/local provider is selected. Machinery-only mock fixtures must explicitly pass measurementPersonaAwareProviderFactory.",
      );
    }
    if (opts.llmMode === undefined) {
      throw new Error("MeasurementScenarioRunner requires explicit llmMode; mock is never selected by omission");
    }
    if (opts.llmMode === "local" && !Number.isSafeInteger(opts.seed)) {
      throw new Error("MeasurementScenarioRunner local mode requires an explicit integer sampling seed; no default seed is used");
    }
    const providerFactory = opts.providerFactory;
    const handle = await buildMeasurementSimulation(
      scenarioToConfig(scenario, opts.llmMode, opts.seed, { personaResolver: opts.personaResolver, personas: opts.personas }, opts.modelId),
      {
        agentRuntimeFactory: (registry) => {
          installResolvedPersonas(registry, scenario, personaResolver);
          tracking = new TrackingRuntime(registry, providerFactory, opts.repetition);
          return tracking;
        },
        ...(opts.ablation || opts.stepWrap
          ? {
              stepResolver: (snapshot: EngineSnapshot) => {
                const result = runEngineStep(snapshot, opts.ablation);
                return opts.stepWrap ? opts.stepWrap(result, snapshot) : result;
              },
            }
          : {}),
      },
    );

    const gateway = handle.gateways["mock"];
    if (gateway instanceof MockDeliveryGateway) gateway.reset();

    // Seed full agent states (includes memories + relational states).
    // The seeded social emotions are kept apart from the repository so `emotion_rises` can compare
    // the final value with the raw seed: prior events are appended below but applied by no pulse.
    const initialSocial = new Map<string, import("@perfectman/shared").SocialEmotions>();
    for (const spec of scenario.agents) {
      const state = buildAgentState(spec, scenario, personaResolver);
      initialSocial.set(spec.agentId, { ...state.socialEmotions });
      await handle.repositories.agentStateRepo.upsert(state);
    }
    // Seed prior events (backdated).
    const minPriorPulse = scenario.priorEvents.length > 0
      ? Math.min(...scenario.priorEvents.map(e => e.pulseIndex))
      : 0;
    const prior = scenario.priorEvents.map(e => toCommittedEvent(e, scenario, minPriorPulse));
    if (prior.length > 0) {
      await handle.repositories.eventRepo.append(scenario.id, prior);
    }

    const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
    let pulseResults = 0;
    for (let i = 0; i < pulses; i++) {
      await handle.runtime.runPulse(scenario.id);
      pulseResults++;
    }

    const events = await handle.repositories.eventRepo.getAfter(scenario.id);
    const states = new Map<string, AgentState>();
    for (const spec of scenario.agents) {
      const state = await handle.repositories.agentStateRepo.get(scenario.id, spec.agentId);
      if (state) states.set(spec.agentId, state);
    }

    const failures = events.filter(e => e.type === "llm_failure").length;
    const operatorEvents = gateway instanceof MockDeliveryGateway ? gateway.operatorEvents : [];
    const { fallbackCount, fallbackNoOps, operatorEventCounts } = countFallbacks(events, operatorEvents);
    const recoveredFallbacks = operatorEvents.filter(e => e.type === "llm_retry_recovered").length;
    const llmFailures = collectLlmFailures(operatorEvents);
    const holdConsults = countHoldConsults(events);
    const memoryProposals = {
      accepted: events.filter(e => e.type === "memory_written").length,
      dropped: operatorEvents.reduce((n, e) => n + (e.type === "pulse_metrics" ? Number((e.data as { memoryWritesDropped?: unknown } | undefined)?.memoryWritesDropped ?? 0) : 0), 0),
    };
    const behavioral = eventsToBehavioralAdapter(events);
    const probeResults = runAllProbes({
      events: behavioral,
      agentIds: scenario.agents.map(a => a.agentId),
      totalPulses: pulses,
      fallbackCount,
      totalLLMCalls: tracking?.totalCalls() ?? 0,
    });

    const signalResults = checkExpectedSignals(
      scenario,
      events,
      states,
      tracking?.callsFor.bind(tracking) ?? (() => 0),
      { llmMode: opts.llmMode ?? "mock", initialSocial },
    );
    const evaluated = signalResults.filter(s => !s.skipped);
    const passedSignals = evaluated.filter(s => s.passed).length;

    return {
      scenarioId: scenario.id,
      events,
      agentStates: states,
      llmCalls: new Map(scenario.agents.map(a => [a.agentId, tracking?.callsFor(a.agentId) ?? 0])),
      fallbackCount,
      fallbackNoOps,
      operatorEventCounts,
      llmFailures,
      memoryProposals,
      holdConsults,
      operatorFailures: failures,
      recoveredFallbacks,
      probeResults,
      signalResults,
      passedSignals,
      totalSignals: evaluated.length,
      skippedSignals: signalResults.length - evaluated.length,
      latencyMs: Date.now() - started,
      pulseResults,
      promptVersions: tracking?.versionsUsed() ?? [],
      templateVersions: tracking?.templateVersionsUsed() ?? [],
      providerCalls: tracking?.providerCalls(),
    };
  }
}

export type HoldConsultCounts = { total: number; voiced: number; broke: number };

/**
 * ADR-0017: every motive event stamped `holdSuggested` answered a consult. A
 * character-authored `no_op` there is a voiced hold; any other character-
 * authored intent broke the hold; engine-authored answers (fallbacks) count
 * as neither.
 */
export function countHoldConsults(events: readonly CommittedEvent[]): HoldConsultCounts {
  const counts: HoldConsultCounts = { total: 0, voiced: 0, broke: 0 };
  for (const e of events) {
    if (e.type !== "private_motive_summary") continue;
    const p = e.payload as { holdSuggested?: unknown; intentType?: unknown; engineAuthored?: unknown };
    if (p.holdSuggested !== true) continue;
    counts.total++;
    if (p.engineAuthored === true) continue;
    if (p.intentType === "no_op") counts.voiced++;
    else counts.broke++;
  }
  return counts;
}

export type LlmFailureRecord = {
  type: "llm_failure" | "llm_retry_recovered";
  agentId: string;
  pulseIndex: number;
  detail: string;
  data?: Record<string, unknown>;
};

/** The forensics trail: what failed, for whom, at which pulse, and what the model returned. */
export function collectLlmFailures(operatorEvents: readonly OperatorEvent[]): LlmFailureRecord[] {
  const out: LlmFailureRecord[] = [];
  for (const e of operatorEvents) {
    if (e.type !== "llm_failure" && e.type !== "llm_retry_recovered") continue;
    out.push({
      type: e.type,
      agentId: e.agentId ?? "",
      pulseIndex: e.pulseIndex,
      detail: e.detail,
      ...(e.data ? { data: e.data } : {}),
    });
  }
  return out;
}

/**
 * Fallback accounting the runner reports. `fallbackCount` counts every
 * `llm_failure` — the committed one (provider crash path) and the operator
 * one that `ActionIntentStep` emits when a parse failure or exhausted retry
 * substituted a fallback intent; before this both a real run's parse
 * failures and its "0 fallbacks" summary were true at the same time.
 * `fallbackNoOps` is the diagnostic cross-check: committed no-op records
 * whose motive the engine wrote (`isEngineAuthoredMotive`).
 */
export function countFallbacks(
  events: readonly CommittedEvent[],
  operatorEvents: readonly OperatorEvent[],
): { fallbackCount: number; fallbackNoOps: number; operatorEventCounts: Partial<Record<OperatorEvent["type"], number>> } {
  const operatorEventCounts: Partial<Record<OperatorEvent["type"], number>> = {};
  for (const e of operatorEvents) operatorEventCounts[e.type] = (operatorEventCounts[e.type] ?? 0) + 1;
  const committedFailures = events.filter(e => e.type === "llm_failure").length;
  const fallbackNoOps = events.filter(e => {
    if (e.type !== "no_op_recorded" && e.type !== "repetition_blocked") return false;
    const motive = (e.payload as Record<string, unknown>)["privateMotiveSummary"];
    return typeof motive === "string" && isEngineAuthoredMotive(motive);
  }).length;
  return {
    fallbackCount: committedFailures + (operatorEventCounts["llm_failure"] ?? 0),
    fallbackNoOps,
    operatorEventCounts,
  };
}

// ── Config / state builders ──────────────────────────────────────────────────

function requireExplicitLocalSeed(seed: number | undefined): number {
  if (typeof seed !== "number" || !Number.isSafeInteger(seed)) {
    throw new Error("measurement scenarioToConfig local mode requires an explicit integer sampling seed; no default seed is used");
  }
  return seed;
}

// Exported for tests: proves an AgentSeedSpec.hiddenObjective (and
// .scenarioContext) actually reach the agent's promptProfile, not just
// scenario metadata.
export function scenarioToConfig(
  scenario: RoleplayScenario,
  llmMode: "mock" | "local",
  seed?: number,
  personaResolution: ScenarioPersonaResolutionOptions = {},
  optsModelId?: string,
): SimulationAppConfig {
  const personaResolver = choosePersonaResolver(scenario, personaResolution);
  const agents: AgentConfig[] = scenario.agents.map(spec => {
    const resolved = requireScenarioPersona(personaResolver, scenario, spec);
    const persona = resolved.persona;
    const pack = resolved.pack;
    const mood = fullMood(spec, persona);
    const social = fullSocial(spec);
    // Re-skin the pack onto the scene: scene name wins, pack peers survive
    // only through the cast, and a scene that seeds memories replaces the
    // pack's unresolved-memory lines.
    const castDisplayNames = Object.fromEntries(
      scenario.agents.map(a => [
        a.agentId,
        a.scenarioContext?.displayName ?? requireScenarioPersona(personaResolver, scenario, a).pack?.displayName ?? a.agentId,
      ]),
    );
    const basePromptProfile = pack
      ? personaPackToProfile(pack, {
          scenarioContext: spec.scenarioContext,
          castAgentIds: scenario.agents.map(a => a.agentId),
          castDisplayNames,
          replacesMemories: (spec.memories?.length ?? 0) > 0,
        })
      : genericProfile(persona);
    let promptProfile = basePromptProfile;
    if (spec.hiddenObjective) promptProfile = { ...promptProfile, hiddenObjective: spec.hiddenObjective };
    if (spec.scenarioContext) promptProfile = { ...promptProfile, scenarioContext: spec.scenarioContext };
    return {
      id: spec.agentId,
      presence: spec.presence ?? "active",
      persona,
      promptProfile,
      llm: llmMode === "local"
        ? measurementWitnessLLMConfig(pack, requireExplicitLocalSeed(seed), optsModelId)
        : {
            providerType: "mock",
            modelName: optsModelId ?? "persona-aware-mock",
            maxInputTokens: 2048,
            maxOutputTokens: 512,
            temperature: 0.7,
            timeoutMs: 5000,
            retryCount: 1,
          },
      initialCoreMood: mood,
      initialSocialEmotions: social,
      relationalStates: buildRelationalStates(spec),
      arrivalPulse: spec.arrivalPulse ?? null,
    };
  });

  return {
    simulation: {
      id: scenario.id,
      name: scenario.name,
      seed: scenario.seed,
      settings: {
        omniscientSpectatorMode: false,
        allowPrivateChannels: true,
        maxPrivateChannelsPerAgent: 3,
        maxMessagesPerMinutePerAgent: 30,
        llmCallBudgetPerMinute: 200,
        pulseIntervalMs: 3000, // production pacing — the sim clock, not the loop speed
        tokenBudgetPerHour: 1_000_000,
      },
    },
    persistence: { type: "memory" },
    debug: { operatorEvents: true, pulseMetrics: true },
    deliveryGateways: [{ id: "mock", type: "mock" }],
    channels: scenario.channels.map(ch => ({
      id: ch.id,
      type: ch.type,
      name: ch.name,
      memberAgentIds: ch.memberAgentIds,
      default: ch.type === "public_channel",
      createdBy: ch.createdBy,
      spectatorVisible: true,
      operatorVisible: true,
      createdForMotives: ch.createdForMotives ?? [],
    })),
    agents,
  };
}

/** Builds a measurement-only persona prompt profile fixture. This is not an
 * LLM transport configuration and has no endpoint, credential, or environment
 * fallback; provider construction remains an explicit host capability. */
function genericProfile(persona: import("@perfectman/shared").PersonaConfig): PersonaPromptProfile {
  return {
    personaId: persona.id,
    displayName: persona.name,
    language: "pt-BR",
    identityFrame: `You are ${persona.name}, a ${persona.archetype}. ${persona.writingStyle}`,
    coreTraits: [persona.archetype],
    valuesAndMotivations: [],
    socialPresence: [],
    cognitiveStyle: [],
    emotionalPatterns: [],
    conflictStyle: [],
    affectionStyle: [],
    publicPrivateDelta: [],
    voiceGuidelines: [persona.writingStyle],
    styleExamples: { default: persona.styleExamples, animated: [], dryOrLowEnergy: [], conflict: [] },
    privateMotivePatterns: [],
    hardAvoids: [],
    relationshipBiases: {},
    sourceRefs: { assessmentIds: [], lastCompiledAt: new Date().toISOString() },
  };
}

/**
 * Deterministic measurement witness LLM configuration. It deliberately has no
 * baseUrl, apiKeyEnv, provider lookup, or environment fallback: the host
 * witness endpoint is the only transport capability and the row key owns the
 * model identity.
 */
function measurementWitnessLLMConfig(
  pack: import("@perfectman/shared").PersonaPack | undefined,
  seed: number,
  modelId?: string,
): LLMConfig {
  const sampling = pack?.sampling ?? { temperature: 0.7, repetitionPenalty: 1.1, topP: 0.95, maxTokens: 512 };
  return {
    providerType: "openai-compatible",
    modelName: modelId ?? "measurement-witness-model",
    maxInputTokens: 4096,
    maxOutputTokens: Math.max(600, sampling.maxTokens * 2),
    temperature: sampling.temperature,
    timeoutMs: 120000,
    retryCount: 0,
    responseFormatJson: true,
    extraBody: {
      seed,
      top_p: sampling.topP,
      repetition_penalty: sampling.repetitionPenalty,
    },
  };
}

function fullMood(spec: AgentSeedSpec, persona: import("@perfectman/shared").PersonaConfig): import("@perfectman/shared").CoreMood {  return {
    valence: spec.mood?.valence ?? persona.baselineValence,
    arousal: spec.mood?.arousal ?? persona.baselineArousal,
    stability: spec.mood?.stability ?? persona.baselineStability,
    energy: spec.mood?.energy ?? persona.baselineEnergy,
    circumplexAngle: 0,
    circumplexRadius: 0.3,
    momentumValence: 0,
    momentumArousal: 0,
  };
}

function fullSocial(spec: AgentSeedSpec): import("@perfectman/shared").SocialEmotions {
  return {
    jealousy: 0, envy: 0, humiliation: 0, pride: 0, shame: 0, affection: 0,
    resentment: 0, suspicion: 0, admiration: 0, contempt: 0, neediness: 0,
    socialAnxiety: 0, fearOfExclusion: 0, desireForStatus: 0, desireForIntimacy: 0,
    ...spec.social,
  };
}

function buildRelationalStates(
  spec: AgentSeedSpec,
): Record<string, import("@perfectman/shared").RelationalState> {
  const out: Record<string, import("@perfectman/shared").RelationalState> = {};
  if (spec.relational) {
    for (const [target, rel] of Object.entries(spec.relational)) {
      out[target] = {
        targetAgentId: target,
        trust: 0.5,
        affection: 0.3,
        resentment: 0,
        attraction: 0.2,
        suspicion: 0.1,
        admiration: 0.2,
        envy: 0,
        comfort: 0.5,
        threat: 0,
        curiosity: 0.3,
        desireForCloseness: 0.3,
        desireForDistance: 0.1,
        interactionCount: 0,
        lastInteractionAt: null,
        lastPositiveAt: null,
        lastNegativeAt: null,
        ...rel,
      };
    }
  }
  return out;
}

function buildAgentState(
  spec: AgentSeedSpec,
  scenario: RoleplayScenario,
  personaResolver: ScenarioPersonaResolver = choosePersonaResolver(scenario, {}),
): AgentState {
  const persona = requireScenarioPersona(personaResolver, scenario, spec).persona;
  const now = Date.now();
  const relationalStates = new Map(Object.entries(buildRelationalStates(spec)));
  const memories: Memory[] = (spec.memories ?? []).map((m, i) => ({
    id: `mem_${scenario.id}_${spec.agentId}_${i}`,
    agentId: spec.agentId,
    simulationId: scenario.id,
    type: m.type,
    subjectAgentIds: m.subjectAgentIds,
    sourceEventIds: [],
    summary: m.summary,
    emotionalTone: m.emotionalTone,
    confidence: m.confidence ?? 0.8,
    intensity: m.intensity ?? 0,
    unresolved: m.unresolved ?? false,
    // Simulated-clock epoch, not wall-clock: memory age is measured in pulses
    // off PulseScheduler.simTime, which starts at 0. See applyMemoryProjection.
    createdAt: 0,
    lastReinforcedAt: 0,
  }));

  return {
    agentId: spec.agentId,
    simulationId: scenario.id,
    personaId: spec.personaId,
    presence: spec.presence ?? "active",
    coreMood: fullMood(spec, persona),
    socialEmotions: fullSocial(spec),
    relationalStates,
    memories,
    initiativeAccumulators: (spec.initiativeAccumulators ?? []).map((acc, i) => ({
        id: `acc_${spec.agentId}_${i}`,
        source: acc.source as import("@perfectman/shared").InitiativeSource,
        value: acc.value,
        threshold: acc.threshold,
        growthRate: 0.06,
        decayRate: 0.02,
        lastFiredAt: null,
      })),
    lastProcessedEventId: null,
    lastActionAt: null,
    lastRuminationPulse: null,
    arrivalPulse: spec.arrivalPulse ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

let _eventId = 0;

function toCommittedEvent(spec: EventSeedSpec, scenario: RoleplayScenario, minPriorPulse = 0): CommittedEvent {
  _eventId++;
  const now = Date.now();
  return {
    id: `evt_seed_${scenario.id}_${_eventId}`,
    simulationId: scenario.id,
    channelId: spec.channelId,
    actorId: spec.actorId,
    type: spec.type as CommittedEvent["type"],
    payload: (spec.payload ?? {}) as import("@perfectman/shared").EventPayload,
    createdAt: now - (spec.minutesAgo ?? 0) * 60_000,
    pulseIndex: spec.pulseIndex - minPriorPulse,
    sourceEventIds: [],
    emotionalSalience: "medium",
    visibility: {
      visibleToAgents: [],
      visibleToSpectators: true,
      visibleToOperators: true,
      visibilityReason: "scenario_seed",
    },
  };
}
