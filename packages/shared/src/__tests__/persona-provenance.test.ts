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
      expect(personaProvenanceUseProblem(p, "research_local")).toContain("derived input");
    }
  });

  it("keeps local mock inspection exempt but makes real local inference satisfy the research-local rung", () => {
    expect(personaProvenanceUseProblem(undefined, "local_mock")).toBeUndefined();
    expect(personaProvenanceUseProblem(undefined, "research_local")).toContain("missing");
    expect(personaProvenanceUseProblem(base(), "research_local")).toBeUndefined();
    const noLocal = base();
    noLocal.permissions = { mayUseInLocalResearch: false, mayUseInPublishedArtifacts: false, mayUseInHumanDeployment: false };
    expect(personaProvenanceUseProblem(noLocal, "research_local")).toContain("local research");
  });

  it("enforces machine-leaving permission and fails real-person-derived egress closed without reviewer-attested authorization", () => {
    const noPermission = base();
    noPermission.permissions.mayUseInHumanDeployment = false;
    expect(personaProvenanceUseProblem(noPermission, "provider_egress", { nonLocalProvider: true })).toContain("not cleared");

    const realUnknown: PersonaProvenance = { ...base(), originKind: "real_person_derived", sourceRefs: [{ kind: "interview", ref: "envelope", consentScope: "deployment", consentStatus: "unknown" }] };
    expect(personaProvenanceUseProblem(realUnknown, "provider_egress", { nonLocalProvider: true })).toContain("reviewer-attested");
    const realDocumented: PersonaProvenance = { ...realUnknown, sourceRefs: [{ kind: "interview", ref: "envelope", consentScope: "deployment", consentStatus: "documented" }] };
    for (const mode of ["published", "human_deployment", "provider_egress"] as const) {
      expect(personaProvenanceUseProblem(realDocumented, mode, { nonLocalProvider: mode === "provider_egress" })).toContain("reviewer-attested");
    }
  });

  it("enforces consent-scope sufficiency on every derived input rather than letting one deployment consent launder another source", () => {
    const mixed: PersonaProvenance = {
      ...base(),
      originKind: "synthetic_composite",
      sourceRefs: [
        { kind: "interview", ref: "deployment-input", consentScope: "deployment", consentStatus: "documented" },
        { kind: "interview", ref: "local-only-input", consentScope: "research_local", consentStatus: "documented" },
      ],
    };
    expect(personaProvenanceUseProblem(mixed, "human_deployment")).toContain("sourceRefs[1]");
    expect(personaProvenanceUseProblem(mixed, "provider_egress", { nonLocalProvider: true })).toBeDefined();
    expect(personaProvenanceUseProblem(mixed, "published")).toBeDefined();

    const egressMixed: PersonaProvenance = {
      ...mixed,
      sourceRefs: [
        { kind: "interview", ref: "egress-input", consentScope: "deployment", consentUses: ["provider_egress"], consentStatus: "documented" },
        { kind: "interview", ref: "local-only-input", consentScope: "research_local", consentStatus: "documented" },
      ],
    };
    expect(personaProvenanceUseProblem(egressMixed, "provider_egress", { nonLocalProvider: true })).toContain("sourceRefs[1]");

    const publicationInputFirst: PersonaProvenance = {
      ...mixed,
      sourceRefs: [
        { kind: "interview", ref: "publication-input", consentScope: "publication", consentStatus: "documented" },
        { kind: "interview", ref: "local-only-input", consentScope: "research_local", consentStatus: "documented" },
      ],
    };
    expect(personaProvenanceUseProblem(publicationInputFirst, "published")).toContain("sourceRefs[1]");

    const publicationOnly: PersonaProvenance = { ...mixed, sourceRefs: [{ kind: "interview", ref: "publication-input", consentScope: "publication", consentStatus: "documented" }] };
    expect(personaProvenanceUseProblem(publicationOnly, "published")).toBeUndefined();
    expect(personaProvenanceUseProblem(publicationOnly, "human_deployment")).toContain("deployment");
    expect(personaProvenanceUseProblem(publicationOnly, "provider_egress", { nonLocalProvider: true })).toContain("provider_egress");
  });

  it("keeps publication, deployment and provider egress pairwise independent unless the same source explicitly grants the join", () => {
    const deploymentOnly: PersonaProvenance = {
      ...base(),
      originKind: "synthetic_composite",
      sourceRefs: [{ kind: "interview", ref: "deployment-input", consentScope: "deployment", consentStatus: "documented" }],
    };
    expect(personaProvenanceUseProblem(deploymentOnly, "human_deployment")).toBeUndefined();
    expect(personaProvenanceUseProblem(deploymentOnly, "published")).toContain("publication");
    expect(personaProvenanceUseProblem(deploymentOnly, "provider_egress", { nonLocalProvider: true })).toContain("provider_egress");

    const joined: PersonaProvenance = {
      ...deploymentOnly,
      sourceRefs: [{ kind: "interview", ref: "joined-input", consentScope: "deployment", consentUses: ["publication", "provider_egress"], consentStatus: "documented" }],
    };
    expect(validatePersonaProvenance(joined).problems).toEqual([]);
    expect(personaProvenanceUseProblem(joined, "published")).toBeUndefined();
    expect(personaProvenanceUseProblem(joined, "human_deployment")).toBeUndefined();
    expect(personaProvenanceUseProblem(joined, "provider_egress", { nonLocalProvider: true })).toBeUndefined();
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

  it("rejects not_applicable consent on inherently human-derived source kinds even when self-labeled synthetic", () => {
    for (const kind of ["interview", "peer_description", "chat_history"] as const) {
      const p: PersonaProvenance = {
        ...base(),
        originKind: "synthetic_composite",
        sourceRefs: [{ kind, ref: `${kind}-claims-no-data-subject`, consentScope: "deployment", consentStatus: "not_applicable" }],
      };
      expect(validatePersonaProvenance(p).problems).toEqual([
        expect.objectContaining({ path: "sourceRefs[0].consentStatus", message: expect.stringContaining("internally inconsistent") }),
      ]);
      for (const mode of ["published", "human_deployment", "provider_egress"] as const) {
        expect(personaProvenanceUseProblem(p, mode, { nonLocalProvider: mode === "provider_egress" })).toContain("derived input");
      }
    }
  });

  it("does not let consentScope none launder a human-derived source kind as not applicable", () => {
    const p: PersonaProvenance = {
      ...base(),
      originKind: "synthetic_composite",
      sourceRefs: [{ kind: "interview", ref: "interview-claims-none", consentScope: "none", consentStatus: "not_applicable" }],
    };
    expect(validatePersonaProvenance(p).problems).not.toEqual([]);
    expect(personaProvenanceUseProblem(p, "provider_egress", { nonLocalProvider: true })).toContain("derived input");
  });

  it("every canonical pack carries a structurally valid ledger that matches its id and conservatively bars publication/deployment", () => {
    for (const pack of ALL_PERSONA_PACKS) {
      const parsed = validatePersonaProvenance(pack.provenance);
      expect(parsed.problems, pack.personaId).toEqual([]);
      expect(parsed.value?.personaId).toBe(pack.personaId);
      expect(personaProvenanceUseProblem(pack.provenance, "published")).toContain("not cleared for published artifacts");
      expect(personaProvenanceUseProblem(pack.provenance, "human_deployment")).toContain("not cleared for human deployment");
      expect(pack.provenance!.sourceRefs[0]).toMatchObject({
        kind: "author_notes",
        ref: "pre-round17-derived-persona-source",
        consentStatus: "unknown",
      });
      expect(personaProvenanceUseProblem(pack.provenance, "research_local")).toContain("sourceRefs[0]");
      expect(personaProvenanceUseProblem(pack.provenance, "provider_egress", { nonLocalProvider: true })).toBeDefined();
      expect(personaProvenanceUseProblem(pack.provenance, "local_mock")).toBeUndefined();
    }
  });
});
