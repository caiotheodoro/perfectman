import type { LLMConfig } from "./llm-config.js";

/**
 * Only a loopback provider endpoint is treated as local inference. RFC1918 and
 * container-host aliases are network egress. This is a conservative boundary
 * heuristic, not custody proof: a loopback service can itself proxy prompts
 * off-machine, and `localhost` is trusted by name without DNS resolution or
 * service-custody verification.
 */
export function nonLocalProviderEndpoint(baseUrl: string | undefined): boolean {
  if (!baseUrl) return true;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return !(host === "localhost" || host === "127.0.0.1" || host === "::1");
  } catch {
    return true;
  }
}

/** Whether this provider configuration's visible endpoint is non-local. */
export function nonLocalProviderEgress(llmConfig: Pick<LLMConfig, "providerType" | "baseUrl">): boolean {
  if (llmConfig.providerType === "mock") return false;
  return nonLocalProviderEndpoint(llmConfig.baseUrl);
}
