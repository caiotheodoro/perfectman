/**
 * Legacy benchmark compatibility surface for the persona-aware mock. The
 * measurement implementation lives in `persona-aware-mock-core.ts`; this
 * wrapper alone preserves the historical non-mock fallback through the broad
 * server provider factory and is therefore outside the measurement closure.
 */

import type { LLMConfig, LLMProvider } from "@perfectman/server/measurement";
import { createLLMProvider } from "@perfectman/server";
import type { PersonaPack } from "@perfectman/shared";
import {
  measurementPersonaAwareProviderFactory,
  PersonaAwareMockProvider,
  type ReactStreak,
} from "./persona-aware-mock-core.js";

export { PersonaAwareMockProvider, type ReactStreak };

export function personaAwareProviderFactory(
  packs: Map<string, PersonaPack>,
  seed: number,
): (llmConfig: LLMConfig, agentId: string) => LLMProvider {
  const measurementFactory = measurementPersonaAwareProviderFactory(packs, seed);
  return (llmConfig, agentId) => {
    if (llmConfig.providerType !== "mock") {
      return createLLMProvider(llmConfig, agentId);
    }
    return measurementFactory(llmConfig, agentId);
  };
}
