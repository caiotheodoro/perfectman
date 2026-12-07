import type { EngineStepResult } from "@perfectman/shared";
import { canonicalSha256, diffOutsidePaths } from "./canonical.js";

/**
 * Experiment-7 readiness scheduling wrapper. It changes exactly one field —
 * decision.needsLLM — after the real engine step has been computed. Nothing in
 * pressures, inhibitions, motivations, perception, state, outcome, or no-op
 * bookkeeping is touched. The returned records are part of the validity gate,
 * not behavioral evidence.
 */
export type ForcedConsultRecord = {
  agentId: string;
  originalNeedsLLM: boolean;
  forcedNeedsLLM: boolean;
  originalStepSha256: string;
  forcedStepSha256: string;
  outsideSchedulingFieldDiffs: string[];
  onlyNeedsLlmChanged: boolean;
};

export function forceConsultForAgent(
  stepResult: EngineStepResult,
  agentId: string,
  holderId: string,
): { stepResult: EngineStepResult; record: ForcedConsultRecord } {
  if (stepResult.updatedAgentState.agentId !== agentId) {
    throw new Error(`forced-consult agent mismatch: wrapper was given ${agentId}, step is ${stepResult.updatedAgentState.agentId}`);
  }
  const forcedNeedsLLM = agentId === holderId;
  // Shallow copies are deliberate: every nested object is passed through by
  // reference unchanged, making it impossible for this wrapper to "repair" or
  // empty engine bookkeeping. The only new object is the decision shell that
  // carries the overridden boolean.
  const forced: EngineStepResult = {
    ...stepResult,
    decision: { ...stepResult.decision, needsLLM: forcedNeedsLLM },
  };
  const outsideDiffs = diffOutsidePaths(stepResult, forced, ["decision.needsLLM"]).map((diff) => diff.path);
  return {
    stepResult: forced,
    record: {
      agentId,
      originalNeedsLLM: stepResult.decision.needsLLM,
      forcedNeedsLLM,
      originalStepSha256: canonicalSha256(stepResult),
      forcedStepSha256: canonicalSha256(forced),
      outsideSchedulingFieldDiffs: outsideDiffs,
      onlyNeedsLlmChanged: outsideDiffs.length === 0,
    },
  };
}

export function createOnePulseForcedConsultWrap(holderId: string): {
  stepWrap: (result: EngineStepResult) => EngineStepResult;
  records: ForcedConsultRecord[];
} {
  const records: ForcedConsultRecord[] = [];
  return {
    records,
    stepWrap: (result: EngineStepResult): EngineStepResult => {
      const agentId = result.updatedAgentState.agentId;
      const forced = forceConsultForAgent(result, agentId, holderId);
      records.push(forced.record);
      return forced.stepResult;
    },
  };
}
