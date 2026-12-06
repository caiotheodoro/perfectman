import { describe, expect, it } from "vitest";
import { ALL_PERSONA_PACKS, personaProvenanceUseProblem, validatePersonaProvenance, type PersonaProvenance } from "../index.js";

const base = (): PersonaProvenance => ({
  schemaVersion: 1,
  personaId: "p",
  displayName: "P",
  originKind: "synthetic_original",
  status: "active",
  authoredBy: "test",
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:00:00.000Z",
  sourceRefs: [{ kind: "program_generated", ref: "generator", consentScope: "none", consentStatus: "not_applicable" }],
  transformation: { method: "synthetic_rewrite", identifiersRemoved: true, incidentsRemovedOrFictionalized: true, relationshipGraphFictionalized: true, styleParaphrased: true },
  sensitivity: { psychologicalInferences: false, relationshipInferences: false, incidentReferences: false, directStyleEvidence: false },
  permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: true },
  decisionRefs: ["test"],
});

describe("persona provenance use gates", () => {
  it("permits a fully synthetic closed ledger and rejects missing or inactive provenance outside local mock use", () => {
    expect(personaProvenanceUseProblem(base(), "provider_egress", { nonLocalProvider: true })).toBeUndefined();
    expect(personaProvenanceUseProblem(undefined, "provider_egress", { nonLocalProvider: true })).toContain("missing");
    expect(personaProvenanceUseProblem({ ...base(), status: "quarantined" }, "provider_egress", { nonLocalProvider: true })).toContain("quarantined");
    expect(personaProvenanceUseProblem(undefined, "local_mock")).toBeUndefined();
  });

  it("does not let unknown or withdrawn derived consent become publishable or leave the machine", () => {
    for (const consentStatus of ["unknown", "withdrawn"] as const) {
      const p = { ...base(), originKind: "synthetic_composite" as const, sourceRefs: [{ kind: "author_notes" as const, ref: "old", consentScope: "research_local" as const, consentStatus }] };
      expect(personaProvenanceUseProblem(p, "published")).toContain("derived input");
      expect(personaProvenanceUseProblem(p, "human_deployment")).toContain("derived input");
      expect(personaProvenanceUseProblem(p, "provider_egress", { nonLocalProvider: true })).toContain("derived input");
    }
  });

  it("enforces machine-leaving permission and documented deployment consent for real-person-derived egress", () => {
    const noPermission = base();
    noPermission.permissions.mayUseInHumanDeployment = false;
    expect(personaProvenanceUseProblem(noPermission, "provider_egress", { nonLocalProvider: true })).toContain("not cleared");

    const realUnknown: PersonaProvenance = { ...base(), originKind: "real_person_derived", sourceRefs: [{ kind: "interview", ref: "envelope", consentScope: "deployment", consentStatus: "unknown" }] };
    expect(personaProvenanceUseProblem(realUnknown, "provider_egress", { nonLocalProvider: true })).toContain("derived input");
    const realDocumented: PersonaProvenance = { ...realUnknown, sourceRefs: [{ kind: "interview", ref: "envelope", consentScope: "deployment", consentStatus: "documented" }] };
    expect(personaProvenanceUseProblem(realDocumented, "provider_egress", { nonLocalProvider: true })).toBeUndefined();
  });

  it("does not apply the egress boundary to a loopback/local provider mode", () => {
    const p = base();
    p.permissions.mayUseInHumanDeployment = false;
    expect(personaProvenanceUseProblem(p, "provider_egress", { nonLocalProvider: false })).toBeUndefined();
  });

  it("fails closed when consent fields are omitted from a derived source", () => {
    const p: PersonaProvenance = {
      ...base(),
      originKind: "synthetic_composite",
      permissions: { mayUseInLocalResearch: true, mayUseInPublishedArtifacts: true, mayUseInHumanDeployment: true },
      sourceRefs: [{ kind: "interview", ref: "evidence-envelope-missing-consent-fields" }],
    };
    for (const mode of ["published", "human_deployment", "provider_egress"] as const) {
      expect(personaProvenanceUseProblem(p, mode, { nonLocalProvider: mode === "provider_egress" })).toContain("derived input");
    }
  });

  it("every canonical pack carries a structurally valid ledger that matches its id and conservatively bars publication/deployment", () => {
    for (const pack of ALL_PERSONA_PACKS) {
      const parsed = validatePersonaProvenance(pack.provenance);
      expect(parsed.problems, pack.personaId).toEqual([]);
      expect(parsed.value?.personaId).toBe(pack.personaId);
      expect(personaProvenanceUseProblem(pack.provenance, "published")).toBeDefined();
      expect(personaProvenanceUseProblem(pack.provenance, "human_deployment")).toBeDefined();
    }
  });
});
