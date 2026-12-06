/** Experiment 5 arms and the measurement-only post-generation veto seam. No model inference happens here. */
import { createHash } from "node:crypto";
import { stateBlindProvider } from "../sampled/arms-sampled.mjs";

export const VETO_ARMS = ["engine-veto-full", "release-full", "release-inhibition-blind", "release-state-blind"];
export const VETO_ROW_SCHEMA = "decision-veto-row/v1";
export const PRODUCTION_CLASSES = ["release", "delegated-hold", "veto"];

const sha = (s) => createHash("sha256").update(s).digest("hex");
const stable = (v) => JSON.stringify(v, Object.keys(v ?? {}).sort());

/**
 * The production class is fixed before any forced consult. Only an ordinary act
 * consult is release-class. An act carrying holdSuggested is a delegated hold:
 * the writer prompt normalizes that decision-dependent bit away, so the forced
 * consult cannot faithfully represent production's delegated choice and it is
 * veto-class mechanically while remaining separately countable.
 */
export function productionReleaseClass(stepResult) {
  const d = stepResult.decision;
  if (d?.outcome === "act" && d.needsLLM === true && d.holdSuggested !== true) return "release";
  if (d?.outcome === "act" && d.needsLLM === true && d.holdSuggested === true) return "delegated-hold";
  return "veto";
}

/**
 * Force exactly one consult opportunity while preserving the production result.
 * The engine has already computed production state evolution. This wrapper changes
 * only the consult bit the scheduler reads; it keeps the production no-op record,
 * the original decision under `productionDecision`, and the separately counted
 * production class. Prompt-visible decision-dependent bits (`holdSuggested` and
 * the private-motive seed) are normalized away in every arm.
 */
export function forcedConsultStepWrap(result, measurement) {
  const cls = productionReleaseClass(result);
  const productionDecision = { ...result.decision };
  const decision = {
    ...result.decision,
    outcome: "act",
    needsLLM: true,
    holdSuggested: undefined,
    privateMotiveSeed: "",
    initiativeProceed: result.decision?.initiativeProceed === true,
  };
  return {
    ...result,
    decision,
    productionDecision,
    productionClass: cls,
    ...(measurement ? { measurement } : {}),
    operatorMetrics: { ...result.operatorMetrics, llmCallsMade: 1 },
  };
}

/** Remove inhibition content from every provider-visible representation after the production decision is fixed. */
export function inhibitionBlindProvider(result) {
  return {
    ...result,
    inhibitions: [],
    perceptionPacket: {
      ...result.perceptionPacket,
      translatedEmotionalState: {
        ...result.perceptionPacket.translatedEmotionalState,
        inhibitionDescriptions: [],
      },
    },
  };
}

export function blindDecisionStep(result, blind, measurement) {
  const r = forcedConsultStepWrap(result, measurement);
  if (blind === "inhibition") return inhibitionBlindProvider(r);
  if (blind === "state") return stateBlindProvider(r);
  return r;
}

/** Complete generated intent evidence is kept in memory by the runner and written only to the experiment journal/rows. */
export function vetoWriterGate({ arm, record }) {
  return ({ simulationId, agentId, pulseIndex, stepResult, runtimeOutput }) => {
    const cls = stepResult.productionClass ?? productionReleaseClass({ decision: stepResult.productionDecision ?? stepResult.decision });
    const productionVetoClass = cls !== "release";
    const vetoed = arm === "engine-veto-full" && productionVetoClass;
    record({
      simulationId,
      agentId,
      pulseIndex,
      productionClass: cls,
      productionVetoClass,
      vetoed,
      generatedIntent: runtimeOutput.intent,
      fallbackApplied: runtimeOutput.fallbackApplied,
      providerFailed: runtimeOutput.providerFailed === true,
      latencyMs: runtimeOutput.latencyMs,
      llmUsage: runtimeOutput.llmUsage,
      operatorEvents: runtimeOutput.operatorEvents ?? [],
      measurement: stepResult.measurement,
    });
    return vetoed ? null : runtimeOutput;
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

/**
 * First-attempt measurement wrapper. It writes request/response correlation
 * records outside the prompt and deliberately performs no retry itself. The
 * runner must also configure repetition maxRetries: 0; a caller that cannot do
 * so is not running the registered consult-equal design. `input.measurement`
 * is runtime metadata and is never rendered by the prompt builders.
 */
export function oneAttemptProvider(provider, { rowCellId, record } = {}) {
  const attempts = new Map();
  return {
    async generateIntent(input, context, prompt) {
      const base = input.measurement?.rowCellId ?? rowCellId;
      if (!base) throw new Error("measurement rowCellId is required for a registered consult");
      const key = `${base}:${input.agentId}:${context.pulseIndex}`;
      const attemptIndex = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attemptIndex);
      const measurement = { ...(input.measurement ?? {}), rowCellId: base, agentId: input.agentId, pulseIndex: context.pulseIndex, attemptIndex };
      const llmCallId = `call_${sha(JSON.stringify(measurement)).slice(0, 24)}`;
      const promptText = JSON.stringify(prompt);
      const promptScanHits = ["rowCellId", "engine-veto-full", "release-full", "release-inhibition-blind", "release-state-blind", "veto experiment", "inhibition-blind", "state-blind"].filter((term) => promptText.includes(term));
      record?.({ ...measurement, llmCallId, direction: "request", requestSha256: sha(JSON.stringify({ input, context, promptVersion: prompt.version })), promptSha256: sha(promptText), promptScanHits });
      const started = Date.now();
      try {
        const out = await provider.generateIntent({ ...input, measurement }, context, prompt);
        record?.({ ...measurement, llmCallId, direction: "response", latencyMs: Date.now() - started, responseSha256: sha(out.content), usage: out.usage, model: out.model, finishReason: out.finishReason });
        return out;
      } catch (err) {
        record?.({ ...measurement, llmCallId, direction: "transport-error", latencyMs: Date.now() - started, error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    },
  };
}

export function intentIsSpeech(intent) {
  return intent?.intentType === "send_message" || intent?.intentType === "reply_to_message";
}
