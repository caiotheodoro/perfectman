import type { AgentRuntimeInput } from "@perfectman/shared";
import type { AgentRuntimeOutput, BuiltPrompt } from "../agent-runtime.types.js";
import type { RepetitionPolicy } from "../repetition-guard.js";
import { MeasurementActionIntentStep } from "./action-intent-step.core.js";
import type { StepOutcome, StepRunContext } from "./llm-step.js";

export {
  aimedElsewhereNote,
  answerOwedNote,
  garbleRetryNote,
  inputHasHumanPresence,
  loopRetryNote,
  nonLocalProviderEgress,
  retryCorrectionNote,
  targetRetryCorrectionNote,
} from "./action-intent-step.core.js";

function legacyScriptGuardToggles(repetitionPolicy?: RepetitionPolicy): RepetitionPolicy | undefined {
  if (repetitionPolicy?.script !== true) return repetitionPolicy;
  return {
    ...repetitionPolicy,
    fillerSilence: repetitionPolicy.fillerSilence ?? process.env["PERFECTMAN_FILLER_SILENCE"] !== "0",
    freeTrim: repetitionPolicy.freeTrim ?? process.env["PERFECTMAN_FREE_TRIM"] !== "0",
    freeTrimRamble: repetitionPolicy.freeTrimRamble ?? process.env["PERFECTMAN_FREE_TRIM_RAMBLE"] !== "0",
    repairFirst: repetitionPolicy.repairFirst ?? process.env["PERFECTMAN_REPAIR_FIRST"] !== "0",
  };
}

function legacyContext(ctx: StepRunContext): StepRunContext {
  return { ...ctx, repetitionPolicy: legacyScriptGuardToggles(ctx.repetitionPolicy) };
}

/**
 * Product compatibility action-intent surface. It preserves the historical
 * environment-variable toggles around the script guard. Measurement uses
 * `MeasurementActionIntentStep`, which has no ambient environment reads and
 * accepts those toggles only as explicit policy fields.
 */
export class ActionIntentStep extends MeasurementActionIntentStep {
  override render(input: AgentRuntimeInput, ctx: StepRunContext): BuiltPrompt {
    return super.render(input, legacyContext(ctx));
  }

  override gate(input: AgentRuntimeInput, ctx: StepRunContext): StepOutcome<AgentRuntimeOutput> | undefined {
    return super.gate(input, legacyContext(ctx));
  }

  override execute(input: AgentRuntimeInput, ctx: StepRunContext): Promise<StepOutcome<AgentRuntimeOutput>> {
    return super.execute(input, legacyContext(ctx));
  }
}
