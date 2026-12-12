import { createLLMProvider } from "../llm/provider-factory.js";
import type { LLMConfig } from "../llm/llm-config.js";
import type { LLMProvider } from "../llm/llm-provider.js";
import type { AgentConfigRegistry } from "./agent-config-registry.js";
import { MeasurementAgentRuntime } from "./agent-runtime.core.js";
import type { RepetitionPolicy } from "./repetition-guard.js";

function legacyScriptGuardToggles(repetitionPolicy?: RepetitionPolicy): RepetitionPolicy | undefined {
  if (repetitionPolicy?.script !== true) return repetitionPolicy;
  return {
    ...repetitionPolicy,
    // Compatibility getters deliberately preserve the legacy dynamic behavior:
    // mutating these process toggles after AgentRuntime construction affects later
    // executions unless the policy explicitly set the field. Measurement runtime
    // itself has no ambient reads; this adapter is outside the measurement closure.
    get fillerSilence() { return repetitionPolicy.fillerSilence ?? process.env["PERFECTMAN_FILLER_SILENCE"] !== "0"; },
    get freeTrim() { return repetitionPolicy.freeTrim ?? process.env["PERFECTMAN_FREE_TRIM"] !== "0"; },
    get freeTrimRamble() { return repetitionPolicy.freeTrimRamble ?? process.env["PERFECTMAN_FREE_TRIM_RAMBLE"] !== "0"; },
    get repairFirst() { return repetitionPolicy.repairFirst ?? process.env["PERFECTMAN_REPAIR_FIRST"] !== "0"; },
  };
}

/**
 * Product compatibility runtime. New measurement code must use
 * `MeasurementAgentRuntime` directly: this compatibility class deliberately
 * preserves the historical implicit provider-factory fallback, which is broad
 * integration machinery and is outside the measurement runtime closure.
 */
export class AgentRuntime extends MeasurementAgentRuntime {
  constructor(
    configOverrides?: Record<string, Partial<LLMConfig>>,
    agentConfigRegistry?: AgentConfigRegistry,
    providerFactory?: (llmConfig: LLMConfig, agentId: string) => LLMProvider,
    repetitionPolicy?: RepetitionPolicy,
  ) {
    super(
      configOverrides,
      agentConfigRegistry,
      (llmConfig, agentId) => providerFactory ? providerFactory(llmConfig, agentId) : createLLMProvider(llmConfig, agentId),
      legacyScriptGuardToggles(repetitionPolicy),
    );
  }
}
