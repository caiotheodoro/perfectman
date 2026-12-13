import type { AgentRuntimeInput } from "@perfectman/shared";
import type {
  AgentRuntimeContext,
  AgentRuntimeOutput,
} from "./agent-runtime.types.js";
import { PersonaLoader } from "./persona-loader.js";
import { measurementLlmSurfaceRegistry } from "./surface/index.measurement.js";
import type { LLMStep, StepRunContext } from "./surface/llm-step.js";
import type { LLMConfig } from "../llm/llm-config.js";
import type { LLMProvider } from "../llm/llm-provider.js";
import type { AgentConfigRegistry } from "./agent-config-registry.js";
import type { RepetitionPolicy } from "./repetition-guard.js";
import { lengthTargetOf } from "./script-guard.js";

/**
 * Provider-inverted agent runtime used at the measurement boundary.
 *
 * Unlike the product compatibility runtime, this class has no provider-factory
 * fallback and therefore has no lexical edge to SDK transports, Ollama, undici,
 * or network machinery. Every model call must arrive as an explicit capability
 * (in experiment 5, the host-witness provider adapter).
 */
export class MeasurementAgentRuntime {
  constructor(
    private readonly configOverrides?: Record<string, Partial<LLMConfig>>,
    private readonly agentConfigRegistry?: AgentConfigRegistry,
    private readonly providerFactory?: (llmConfig: LLMConfig, agentId: string) => LLMProvider,
    private readonly repetitionPolicy?: RepetitionPolicy,
  ) {}

  async generateIntent(
    input: AgentRuntimeInput,
    context: AgentRuntimeContext,
  ): Promise<AgentRuntimeOutput> {
    const startTime = Date.now();
    const agentId = input.agentId;

    const registered = this.agentConfigRegistry?.getPromptProfile(agentId) ?? PersonaLoader.getProfile(agentId);
    // Hotel runs with the script checks on: the persona's message length becomes a word target the prompt states in numbers.
    const profile = this.repetitionPolicy?.script === true ? { ...registered, scriptPrompt: { length: lengthTargetOf(registered.messageLength, registered.language) } } : registered;
    const llmConfig =
      this.agentConfigRegistry?.getLLMConfig(agentId) ??
      PersonaLoader.getLLMConfig(agentId, this.configOverrides?.[agentId]);

    if (!this.providerFactory) {
      throw new Error(`measurement agent runtime has no explicit provider capability for agent ${agentId}`);
    }
    const provider = this.providerFactory(llmConfig, agentId);

    const step: LLMStep<AgentRuntimeInput, AgentRuntimeOutput> = measurementLlmSurfaceRegistry.action_intent;
    const baseCtx: StepRunContext = {
      now: context.now,
      pulseIndex: context.pulseIndex,
      provider,
      llmConfig,
      profile,
      repetitionPolicy: this.repetitionPolicy,
    };
    const prompt = step.render(input, baseCtx);
    const ctx: StepRunContext = { ...baseCtx, prompt };

    const gateBlock = step.gate(input, ctx);
    if (gateBlock) {
      const blocked = gateBlock.ok ? gateBlock.value : gateBlock.fallback;
      blocked.latencyMs = Date.now() - startTime;
      return blocked;
    }

    const outcome = await step.execute(input, ctx);
    const result = outcome.ok ? outcome.value : outcome.fallback;
    result.latencyMs = Date.now() - startTime;
    return result;
  }
}
