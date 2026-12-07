import { nonLocalProviderEndpoint } from "@perfectman/server/hotel";
import { personaProvenanceUseProblem } from "@perfectman/shared";
import type { PersonaProvenance } from "@perfectman/shared";
import type { LlmLink } from "./chain-config.js";
import type { ChainAuthorizationPurpose as ChainPurpose } from "./chain.js";

/** The prompt-profile fields the provider boundary needs; deliberately structural so the chain cannot launder a mismatched ledger. */
export type PersonaEgressProfile = {
  personaId: string;
  provenance?: PersonaProvenance;
};

function identityProblem(profile: PersonaEgressProfile): string | undefined {
  if (profile.provenance !== undefined && profile.provenance.personaId !== profile.personaId) {
    return `persona provenance belongs to ${profile.provenance.personaId}, not prompt profile persona ${profile.personaId}`;
  }
  return undefined;
}

/**
 * Per-link authorization for one actor's real model traffic. Every `LlmChain`
 * link is a real provider: deterministic mock/eval inspection is the only
 * unrestricted case and it does not use this chain. A loopback link therefore
 * still has to satisfy `research_local`; a non-local link has to satisfy the
 * independent `provider_egress` rung. Loopback remains a boundary heuristic,
 * not custody proof.
 */
export function personaChainLinkUseProblem(
  link: Pick<LlmLink, "baseUrl">,
  profile: PersonaEgressProfile | undefined,
): string | undefined {
  if (!profile) return "persona prompt profile is unavailable for real provider use";
  const mismatch = identityProblem(profile);
  if (mismatch) return mismatch;
  if (nonLocalProviderEndpoint(link.baseUrl)) {
    return personaProvenanceUseProblem(profile.provenance, "provider_egress", { nonLocalProvider: true });
  }
  return personaProvenanceUseProblem(profile.provenance, "research_local");
}

/** Backwards-compatible name for the egress-specific helper; local links now also enforce the research-local rung. */
export const personaChainLinkEgressProblem = personaChainLinkUseProblem;

/**
 * Bind the per-agent profile lookup once; the chain still re-evaluates the result at the attempt
 * and network boundaries. A health ping is explicitly operational traffic: it contains only the
 * constant string `ping`, no persona, scene, cast, or prompt bytes, so it is authorized separately
 * from persona traffic rather than silently bypassing the hook.
 */
export function personaChainAuthorizer(
  getProfile: (agentId: string) => PersonaEgressProfile | undefined,
): (agentId: string, link: LlmLink, purpose: ChainPurpose) => string | undefined {
  return (agentId, link, purpose) => {
    if (purpose === "health_ping") return undefined;
    return personaChainLinkUseProblem(link, getProfile(agentId));
  };
}

/** Compatibility alias for the actor-chain authorizer. */
export const personaChainEgressAuthorizer = personaChainAuthorizer;

/**
 * Narrator traffic carries the premise, cast identity material, and opening lines. There is no
 * scene-level multi-persona provenance envelope for that bundle yet, so hosted narrator traffic is
 * disabled outright. Loopback narrator use is still real inference and is allowed only when every
 * cast profile currently registered for the run satisfies `research_local`; missing registries,
 * missing profiles, and mismatched ledgers fail closed.
 */
export function narratorChainAuthorizer(
  getProfiles: () => readonly PersonaEgressProfile[] | undefined,
): (agentId: string, link: LlmLink, purpose: ChainPurpose) => string | undefined {
  return (_agentId, link, purpose) => {
    if (purpose === "health_ping") return undefined;
    if (nonLocalProviderEndpoint(link.baseUrl)) {
      return "narrator traffic carries premise, cast, and opening-line material; hosted narrator model use is disabled until scene-level multi-persona provenance exists";
    }
    const profiles = getProfiles();
    if (!profiles || profiles.length === 0) return "narrator cast provenance registry is unavailable";
    for (const profile of profiles) {
      const problem = personaChainLinkUseProblem(link, profile);
      if (problem) return `narrator cast profile ${profile.personaId}: ${problem}`;
    }
    return undefined;
  };
}
