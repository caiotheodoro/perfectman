import { nonLocalProviderEndpoint } from "@perfectman/server/hotel";
import { personaProvenanceUseProblem } from "@perfectman/shared";
import type { PersonaProvenance } from "@perfectman/shared";
import type { LlmLink } from "./chain-config.js";

/** The prompt-profile fields the egress boundary needs; deliberately structural so the chain cannot launder a mismatched ledger. */
export type PersonaEgressProfile = {
  personaId: string;
  provenance?: PersonaProvenance;
};

/**
 * Per-link provider-egress authorization for an actor chain. Loopback links are
 * local under the same conservative heuristic as the runtime surface. A non-local
 * link is authorized only for the exact persona's own ledger and only when that
 * ledger permits provider egress. Missing profiles and hook-side mismatches fail
 * closed: failover ordering must never turn a loopback first link into custody
 * laundering for a hosted failover.
 */
export function personaChainLinkEgressProblem(
  link: Pick<LlmLink, "baseUrl">,
  profile: PersonaEgressProfile | undefined,
): string | undefined {
  if (!nonLocalProviderEndpoint(link.baseUrl)) return undefined;
  if (!profile) return "persona prompt profile is unavailable for non-local provider egress";
  if (profile.provenance !== undefined && profile.provenance.personaId !== profile.personaId) {
    return `persona provenance belongs to ${profile.provenance.personaId}, not prompt profile persona ${profile.personaId}`;
  }
  return personaProvenanceUseProblem(profile.provenance, "provider_egress", { nonLocalProvider: true });
}

/** Bind the per-agent profile lookup once; the chain still re-evaluates the result immediately before every attempt. */
export function personaChainEgressAuthorizer(
  getProfile: (agentId: string) => PersonaEgressProfile | undefined,
): (agentId: string, link: LlmLink) => string | undefined {
  return (agentId, link) => personaChainLinkEgressProblem(link, getProfile(agentId));
}
