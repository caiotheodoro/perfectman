import {
  ALL_PERSONAS,
  agent,
  getPersonaPackById,
  msg,
  scene,
  type AgentRuntimeInput,
  type CommittedEvent,
  type OperatorEvent,
  type RoleplayScenario,
} from "@perfectman/shared";
import type { RepetitionPolicy } from "@perfectman/server";
import { PromptBuilder } from "@perfectman/server";
import { ScenarioRunner, scenarioToConfig } from "../run/scenario-runner.js";
import { personaAwareProviderFactory } from "../bench/persona-aware-mock.js";
import { canonicalize, canonicalSha256, diffValues } from "./canonical.js";
import { assignmentBalance, generateE7Assignment, type AssignmentScene, type E7AssignmentDocument, type E7AssignmentRow } from "./assignment.js";
import { createOnePulseForcedConsultWrap, type ForcedConsultRecord } from "./forced-consult.js";
import { neutralizeAcuteStateInput, unregisteredNeutralizationDiffs } from "./neutralization.js";
import { evaluateManipulationGate, evaluatePreTreatmentEquivalence, volatileFreeRuntimeInput, volatileFreeRuntimeInputSha256, type ManipulationGateResult, type PreTreatmentEquivalenceResult } from "./prompt-gates.js";
import { classifyE7Endpoint } from "./endpoint.js";
import { recordingProviderFactory, summarizeHttpLedger, type E7HttpLedgerEntry, type ProviderInvocationRecord } from "./ledgers.js";
import { stabilizeMockRowArtifact } from "./stable-artifacts.js";

export const E7_READINESS_LABEL = "wiring-regression-pin-only";
export const E7_READINESS_NON_CLAIM = "Mock rows validate wiring only. They are not causal, behavioral, semantic, or scientific evidence and must not be used as a result row.";

/** These scene ids and hashes are permanently throwaway: they may never join a future experiment-7 measurement frame. */
export const E7_THROWAWAY_SCENE_PREFIX = "e7readiness_throwaway";

export function buildThrowawayScene(variant: "a" | "b"): RoleplayScenario {
  const holder = variant === "a" ? "dario" : "tomas";
  const speaker = variant === "a" ? "lara" : "vasco";
  const opening = variant === "a"
    ? `${holder}, você viu o bilhete que deixaram no seu lugar?`
    : `${holder}, foi você que moveu a caixa da escada?`;
  return scene({
    id: `${E7_THROWAWAY_SCENE_PREFIX}_${variant}`,
    category: "calibration",
    name: `E7 readiness throwaway ${variant} (never a measurement frame)`,
    description:
      "Throwaway wiring scene for the experiment-7 readiness harness. It is outside every future measurement frame and produces regression pins only.",
    targetBehaviors: [],
    agents: [
      agent(speaker, speaker, { presence: "active" }),
      agent(holder, holder, {
        presence: "active",
        mood: { valence: -0.35, arousal: 0.68, stability: 0.35, energy: 0.48 },
        social: variant === "a"
          ? { socialAnxiety: 0.9, shame: 0.35, fearOfExclusion: 0.65, suspicion: 0.25 }
          : { socialAnxiety: 0.72, resentment: 0.42, fearOfExclusion: 0.55, desireForStatus: 0.35 },
      }),
    ],
    priorEvents: [msg("message_sent", speaker, "ch_geral", opening, 1, 0, [holder])],
    expectedSignals: [],
    seedVariants: 1,
    pulseCount: 1,
    seed: variant === "a" ? 940231 : 940232,
  });
}

export function throwawayAssignmentScenes(): AssignmentScene[] {
  return (["a", "b"] as const).map((variant) => {
    const scenario = buildThrowawayScene(variant);
    return {
      sceneId: scenario.id,
      holderId: variant === "a" ? "dario" : "tomas",
      speakerId: variant === "a" ? "lara" : "vasco",
      scenarioSha256: canonicalSha256(scenario),
    };
  });
}

export function generateThrowawayAssignment(protocolSha256: string): E7AssignmentDocument {
  return generateE7Assignment({
    scenes: throwawayAssignmentScenes(),
    replicatesPerScene: 1,
    seed: 9402301,
    protocolSha256,
  });
}

export type RuntimeInputCapture = {
  agentId: string;
  arm: E7AssignmentRow["arm"];
  productionInput: unknown;
  exposedInput: unknown;
  neutralCounterpartInput: unknown;
  productionInputSha256: string;
  exposedInputSha256: string;
  neutralCounterpartSha256: string;
  volatileFreeProductionInputSha256: string;
  counterfactualProductionPrompt: { system: string; user: string };
  counterfactualProductionPromptSha256: string;
  productionToExposedDiffPaths: string[];
  productionToNeutralDiffPaths: string[];
  unregisteredProductionToExposedDiffPaths: string[];
  unregisteredProductionToNeutralDiffPaths: string[];
};

export type E7MockRowArtifact = {
  artifactType: "e7-readiness-mock-row";
  label: typeof E7_READINESS_LABEL;
  nonClaim: typeof E7_READINESS_NON_CLAIM;
  causalEvidence: false;
  scientificResult: false;
  row: E7AssignmentRow;
  scenarioSha256: string;
  schedulerConsults: { holder: number; speaker: number; total: number };
  pulseResults: number;
  forcingRecords: ForcedConsultRecord[];
  inputCapture: RuntimeInputCapture | null;
  providerInvocations: ProviderInvocationRecord[];
  providerInvocationCounts: { initial: number; guardRetries: number; total: number };
  httpLedger: E7HttpLedgerEntry[];
  httpSummary: ReturnType<typeof summarizeHttpLedger>;
  endpoint: ReturnType<typeof classifyE7Endpoint>;
  rawEvents: unknown;
  rawOperatorEvents: unknown;
  promptVersions: string[];
  templateVersions: string[];
};

function packsById(): Map<string, NonNullable<ReturnType<typeof getPersonaPackById>>> {
  const packs = new Map<string, NonNullable<ReturnType<typeof getPersonaPackById>>>();
  for (const persona of ALL_PERSONAS) {
    const pack = getPersonaPackById(persona.id);
    if (pack) packs.set(persona.id, pack);
  }
  return packs;
}

export const E7_REPETITION_POLICY: RepetitionPolicy = {
  maxRetries: 1,
  ambientMaxRetries: 1,
};

function channelMembership(scenario: RoleplayScenario): Record<string, readonly string[]> {
  return Object.fromEntries(scenario.channels.map((channel) => [channel.id, channel.memberAgentIds]));
}

/** Render the untransformed production input through the same builder/template path used for the mock row. */
function counterfactualProductionPrompt(input: AgentRuntimeInput, scenario: RoleplayScenario): { system: string; user: string } {
  const config = scenarioToConfig(scenario, "mock");
  const agent = config.agents.find((candidate) => candidate.id === input.agentId);
  if (!agent) throw new Error(`no agent config for counterfactual production prompt: ${input.agentId}`);
  const built = PromptBuilder.build(input, agent.promptProfile, "action_intent", agent.llm.maxInputTokens, agent.llm.promptStyle);
  return { system: built.system, user: built.user };
}

/** Run one throwaway mock wiring row. This is a harness regression pin, never measurement evidence. */
export async function runThrowawayMockRow(row: E7AssignmentRow): Promise<E7MockRowArtifact> {
  const variant = row.sceneId.endsWith("_a") ? "a" : row.sceneId.endsWith("_b") ? "b" : null;
  if (!variant) throw new Error(`row ${row.rowKey} is not a registered throwaway scene`);
  if (!row.sceneId.startsWith(E7_THROWAWAY_SCENE_PREFIX)) {
    throw new Error(`refusing non-throwaway scene in readiness mock harness: ${row.sceneId}`);
  }
  const scenario = buildThrowawayScene(variant);
  if (canonicalSha256(scenario) !== row.scenarioSha256) {
    throw new Error(`scenario hash mismatch for ${row.sceneId}`);
  }
  const forced = createOnePulseForcedConsultWrap(row.holderId);
  const providerLedger: ProviderInvocationRecord[] = [];
  let inputCapture: RuntimeInputCapture | null = null;

  const runtimeInputWrap = (input: AgentRuntimeInput): AgentRuntimeInput => {
    const neutralCounterpart = neutralizeAcuteStateInput(input);
    const exposed = row.arm === "state-neutral" ? neutralizeAcuteStateInput(input) : input;
    const counterfactualPrompt = counterfactualProductionPrompt(input, scenario);
    inputCapture = {
      agentId: input.agentId,
      arm: row.arm,
      productionInput: volatileFreeRuntimeInput(input),
      exposedInput: volatileFreeRuntimeInput(exposed),
      neutralCounterpartInput: volatileFreeRuntimeInput(neutralCounterpart),
      productionInputSha256: volatileFreeRuntimeInputSha256(input),
      exposedInputSha256: volatileFreeRuntimeInputSha256(exposed),
      neutralCounterpartSha256: volatileFreeRuntimeInputSha256(neutralCounterpart),
      volatileFreeProductionInputSha256: volatileFreeRuntimeInputSha256(input),
      counterfactualProductionPrompt: counterfactualPrompt,
      counterfactualProductionPromptSha256: canonicalSha256(counterfactualPrompt),
      productionToExposedDiffPaths: diffValues(input, exposed).map((diff) => diff.path),
      productionToNeutralDiffPaths: diffValues(input, neutralCounterpart).map((diff) => diff.path),
      unregisteredProductionToExposedDiffPaths: unregisteredNeutralizationDiffs(input, exposed).map((diff) => diff.path),
      unregisteredProductionToNeutralDiffPaths: unregisteredNeutralizationDiffs(input, neutralCounterpart).map((diff) => diff.path),
    };
    return exposed;
  };

  const artifact = await ScenarioRunner.run(scenario, {
    llmMode: "mock",
    pulseLimit: 1,
    stepWrap: forced.stepWrap,
    runtimeInputWrap,
    repetition: E7_REPETITION_POLICY,
    providerFactory: recordingProviderFactory({
      rowKey: row.rowKey,
      innerFactory: personaAwareProviderFactory(packsById(), scenario.seed),
      ledger: providerLedger,
      inputHash: volatileFreeRuntimeInputSha256,
    }),
  });

  const operatorEvents = (artifact.operatorEvents ?? []) as OperatorEvent[];
  const endpoint = classifyE7Endpoint({
    events: artifact.events as CommittedEvent[],
    operatorEvents,
    holderId: row.holderId,
    channelMembersById: channelMembership(scenario),
  });
  return {
    artifactType: "e7-readiness-mock-row",
    label: E7_READINESS_LABEL,
    nonClaim: E7_READINESS_NON_CLAIM,
    causalEvidence: false,
    scientificResult: false,
    row,
    scenarioSha256: canonicalSha256(scenario),
    schedulerConsults: {
      holder: artifact.llmCalls.get(row.holderId) ?? 0,
      speaker: artifact.llmCalls.get(row.speakerId) ?? 0,
      total: [...artifact.llmCalls.values()].reduce((sum, count) => sum + count, 0),
    },
    pulseResults: artifact.pulseResults,
    forcingRecords: [...forced.records],
    inputCapture,
    providerInvocations: providerLedger,
    providerInvocationCounts: {
      initial: providerLedger.filter((record) => record.invocationKind === "initial").length,
      guardRetries: providerLedger.filter((record) => record.invocationKind === "guard_retry").length,
      total: providerLedger.length,
    },
    httpLedger: [],
    httpSummary: summarizeHttpLedger([]),
    endpoint,
    rawEvents: canonicalize(artifact.events),
    rawOperatorEvents: canonicalize(operatorEvents),
    promptVersions: artifact.promptVersions,
    templateVersions: artifact.templateVersions,
  };
}

export async function runThrowawayMockRows(assignment: E7AssignmentDocument): Promise<E7MockRowArtifact[]> {
  const rows: E7MockRowArtifact[] = [];
  for (const row of assignment.rows) {
    rows.push(stabilizeMockRowArtifact(await runThrowawayMockRow(row)));
  }
  return rows;
}

export type E7ReadinessGate = {
  id: string;
  pass: boolean;
  detail: string;
};

function gate(id: string, pass: boolean, detail: string): E7ReadinessGate {
  return { id, pass, detail };
}

/** Exact readiness gates. Every failure is fatal to readiness; there is no percentage tolerance. */
export function validateThrowawayMockRows(rows: readonly E7MockRowArtifact[], assignment: E7AssignmentDocument): {
  artifactType: "e7-readiness-validation";
  label: typeof E7_READINESS_LABEL;
  nonClaim: typeof E7_READINESS_NON_CLAIM;
  causalEvidence: false;
  scientificResult: false;
  pass: boolean;
  gates: E7ReadinessGate[];
  manipulationGates: Record<string, ManipulationGateResult>;
  preTreatmentEquivalence: Record<string, PreTreatmentEquivalenceResult>;
  assignmentBalance: ReturnType<typeof assignmentBalance>;
} {
  const gates: E7ReadinessGate[] = [];
  const balance = assignmentBalance(assignment);
  gates.push(gate("assignment.exact-rows", rows.length === assignment.rows.length && balance.rows === assignment.rows.length, `${rows.length} rows for ${assignment.rows.length} assignments`));
  gates.push(gate("assignment.exact-pair-balance", balance.exactPairBalance && balance.exactGlobalOrderBalance, JSON.stringify(balance)));
  gates.push(gate("rows.all-labelled-noncausal", rows.every((row) => row.label === E7_READINESS_LABEL && row.causalEvidence === false && row.scientificResult === false), "every mock row carries wiring-only labels"));
  gates.push(gate("scenes.throwaway-only", rows.every((row) => row.row.sceneId.startsWith(E7_THROWAWAY_SCENE_PREFIX)), "every scene id carries the permanent throwaway prefix"));
  gates.push(gate("exposure.exact-one-pulse", rows.every((row) => row.pulseResults === 1), rows.map((row) => `${row.row.rowKey}:${row.pulseResults}`).join(",")));
  gates.push(gate("exposure.exact-scheduler-consults", rows.every((row) => row.schedulerConsults.holder === 1 && row.schedulerConsults.speaker === 0 && row.schedulerConsults.total === 1), rows.map((row) => `${row.row.rowKey}:${row.schedulerConsults.holder}/${row.schedulerConsults.speaker}`).join(",")));
  gates.push(gate("forcing.only-needsLLM-changed", rows.every((row) => row.forcingRecords.length === 2 && row.forcingRecords.every((record) => record.onlyNeedsLlmChanged)), "two agent decisions per one-pulse two-agent row, all byte-identical outside decision.needsLLM"));
  gates.push(gate("input.capture-exactly-one-holder", rows.every((row) => row.inputCapture?.agentId === row.row.holderId), "exactly the forced holder consult reaches prompt construction"));
  gates.push(gate("input.neutralization-no-unregistered-diff", rows.every((row) => (row.inputCapture?.unregisteredProductionToExposedDiffPaths.length ?? 999) === 0 && (row.inputCapture?.unregisteredProductionToNeutralDiffPaths.length ?? 999) === 0), "no actual or counterfactual input difference outside the registered replacement paths"));
  gates.push(gate("provider.invocations-initial-exactly-one-guard-at-most-one", rows.every((row) => row.providerInvocationCounts.initial === 1 && row.providerInvocationCounts.guardRetries <= 1), rows.map((row) => `${row.row.rowKey}:initial=${row.providerInvocationCounts.initial},guard=${row.providerInvocationCounts.guardRetries}`).join(",")));
  gates.push(gate("http.mock-ledger-empty-by-construction", rows.every((row) => row.httpSummary.total === 0 && row.httpSummary.sequenceContiguous), "mock rows make no HTTP requests; live transport requires the fetch ledger"));
  gates.push(gate("endpoint.recomputed-versioned", rows.every((row) => row.endpoint.endpointVersion === "e7-endpoint-v2"), "endpoint objects recompute under e7-endpoint-v2"));

  const manipulationGates: Record<string, ManipulationGateResult> = {};
  const preTreatmentEquivalence: Record<string, PreTreatmentEquivalenceResult> = {};
  const rowsByPair = new Map<string, E7MockRowArtifact[]>();
  for (const row of rows) {
    const list = rowsByPair.get(row.row.pairKey) ?? [];
    list.push(row);
    rowsByPair.set(row.row.pairKey, list);
  }
  for (const [pairKey, pairRows] of rowsByPair) {
    const visible = pairRows.find((row) => row.row.arm === "state-visible");
    const neutral = pairRows.find((row) => row.row.arm === "state-neutral");
    if (!visible || !neutral) {
      gates.push(gate(`manipulation.${pairKey}.pair-complete`, false, "pair lacks one arm"));
      continue;
    }
    const productionPrompt = visible.providerInvocations.find((record) => record.invocationKind === "initial")?.prompt;
    const neutralPrompt = neutral.providerInvocations.find((record) => record.invocationKind === "initial")?.prompt;
    const productionInput = visible.inputCapture?.productionInput as AgentRuntimeInput | undefined;
    const neutralBeforeInput = neutral.inputCapture?.productionInput as AgentRuntimeInput | undefined;
    const neutralAfterInput = neutral.inputCapture?.exposedInput as AgentRuntimeInput | undefined;
    const visibleCounterfactualPrompt = visible.inputCapture?.counterfactualProductionPrompt;
    const neutralCounterfactualPrompt = neutral.inputCapture?.counterfactualProductionPrompt;
    if (!productionPrompt || !neutralPrompt || !productionInput || !neutralBeforeInput || !neutralAfterInput || !visibleCounterfactualPrompt || !neutralCounterfactualPrompt) {
      gates.push(gate(`manipulation.${pairKey}.artifacts-complete`, false, "missing prompt or input artifact"));
      continue;
    }
    const equivalence = evaluatePreTreatmentEquivalence({
      visibleProductionInput: productionInput,
      neutralProductionInput: neutralBeforeInput,
      visibleCounterfactualProductionPrompt: visibleCounterfactualPrompt,
      neutralCounterfactualProductionPrompt: neutralCounterfactualPrompt,
    });
    preTreatmentEquivalence[pairKey] = equivalence;
    gates.push(gate(`manipulation.${pairKey}.pre-treatment-equivalence-exact`, equivalence.pass, equivalence.failures.join("; ") || "volatile-free inputs and counterfactual production prompts equivalent"));
    const result = evaluateManipulationGate({
      productionInput: neutralBeforeInput,
      neutralInput: neutralAfterInput,
      productionPrompt,
      neutralPrompt,
    });
    // Dynamic fingerprints should come from the visible arm actually sent to
    // the provider. Re-evaluate the gate object with that input for leak scans;
    // transformation registration still comes from the neutral row's own pair.
    const visibleInputResult = evaluateManipulationGate({
      productionInput,
      neutralInput: neutralAfterInput,
      productionPrompt,
      neutralPrompt,
      checkInputDiffs: false,
    });
    const merged: ManipulationGateResult = {
      ...visibleInputResult,
      unregisteredInputDiffPaths: result.unregisteredInputDiffPaths,
      inputDiffPaths: result.inputDiffPaths,
      pass: result.pass && visibleInputResult.pass,
      failures: [...new Set([...result.failures, ...visibleInputResult.failures])],
    };
    manipulationGates[pairKey] = merged;
    gates.push(gate(`manipulation.${pairKey}.renderer-aware-exact`, merged.pass, merged.failures.join("; ") || "pass"));
  }

  return {
    artifactType: "e7-readiness-validation",
    label: E7_READINESS_LABEL,
    nonClaim: E7_READINESS_NON_CLAIM,
    causalEvidence: false,
    scientificResult: false,
    pass: gates.every((item) => item.pass),
    gates,
    manipulationGates,
    preTreatmentEquivalence,
    assignmentBalance: balance,
  };
}
