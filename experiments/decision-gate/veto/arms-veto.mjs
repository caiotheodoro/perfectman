/** Experiment 5 arms and the measurement-only post-generation veto seam. No model inference happens here. */
import { stateBlindProvider } from "../sampled/arms-sampled.mjs";

export const VETO_ARMS = ["engine-veto-full", "release-full", "release-inhibition-blind", "release-state-blind"];
export const VETO_ROW_SCHEMA = "decision-veto-row/v1";

export function productionReleaseClass(stepResult) {
  return stepResult.decision?.outcome === "act" && stepResult.decision?.needsLLM === true ? "release" : "veto";
}

/** Force exactly one consult opportunity while preserving the production class outside the prompt. */
export function forcedConsultStepWrap(result) {
  const cls = productionReleaseClass(result);
  const decision = {
    ...result.decision,
    outcome: "act",
    needsLLM: true,
    holdSuggested: undefined,
    initiativeProceed: result.decision?.initiativeProceed === true,
    privateMotiveSeed: "",
    vetoClass: cls,
  };
  return { ...result, decision, noOpRecord: null, operatorMetrics: { ...result.operatorMetrics, llmCallsMade: 1 } };
}

export function blindDecisionStep(result, blind) {
  const r = forcedConsultStepWrap(result);
  if (blind === "inhibition") return { ...r, inhibitions: [] };
  if (blind === "state") return stateBlindProvider(r);
  return r;
}

/** Complete generated intent evidence is kept in memory by the runner and written only to the experiment journal/rows. */
export function vetoWriterGate({ arm, record }) {
  return ({ simulationId, agentId, pulseIndex, stepResult, runtimeOutput }) => {
    const cls = stepResult.decision?.vetoClass ?? productionReleaseClass(stepResult);
    record({
      simulationId,
      agentId,
      pulseIndex,
      productionClass: cls,
      generatedIntent: runtimeOutput.intent,
      fallbackApplied: runtimeOutput.fallbackApplied,
      providerFailed: runtimeOutput.providerFailed === true,
    });
    return arm === "engine-veto-full" && cls === "veto" ? null : runtimeOutput;
  };
}

const json = (obj) => JSON.stringify(obj);
const result = (content, prompt) => ({ content, model: "deterministic-floor", usage: { inputTokens: prompt.inputTokensEstimate || 100, outputTokens: Math.ceil(content.length / 4) }, latencyMs: 1 });

/** Floor writer: always one schema-valid outward message when the action is available. */
export class ValidWriterProvider {
  async generateIntent(input, context, prompt) {
    const canMessage = input.availableActions.some((a) => a.intentType === "send_message" && !a.blocked);
    const content = json(canMessage
      ? { intentType: "send_message", visibleContent: `resposta ${context.pulseIndex}`, privateMotiveSummary: "quero responder de forma simples porque fui chamado" }
      : { intentType: "no_op", privateMotiveSummary: "não há ação disponível, então fico em silêncio" });
    return result(content, prompt);
  }
}

/** Floor writer: always one schema-valid character-authored no-op. */
export class SilenceWriterProvider {
  async generateIntent(input, context, prompt) {
    return result(json({ intentType: "no_op", privateMotiveSummary: "prefiro não responder agora porque ainda estou decidindo o que dizer" }), prompt);
  }
}

/** Wrapper used for live measurement: exactly one wire attempt is made by the underlying provider; errors are measurement. */
export function oneAttemptProvider(provider) {
  return {
    async generateIntent(input, context, prompt) {
      return provider.generateIntent(input, context, prompt);
    },
  };
}
