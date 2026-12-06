/**
 * Persona provenance ledger schema (v1).
 *
 * The ledger is metadata only: it must never contain raw interviews, real
 * names, transcripts, private stories, or completed questionnaire answers.
 * Evidence envelopes stay outside git; only stable references and hashes of
 * those envelopes may appear here.
 */
export type PersonaOriginKind =
  | "synthetic_original"
  | "synthetic_composite"
  | "licensed_fictional"
  | "real_person_derived"
  | "unknown";

export type PersonaProvenanceStatus = "active" | "quarantined" | "superseded" | "retired";

export type PersonaSourceRef = {
  kind: "interview" | "peer_description" | "chat_history" | "public_fiction" | "author_notes" | "model_generated" | "program_generated" | "none";
  /** Stable local evidence id, never raw private content. */
  ref: string;
  /** Hash of a consent/evidence envelope, not of a person or raw sensitive source text. */
  sha256?: string;
  consentScope?: "none" | "research_local" | "publication" | "deployment";
  consentStatus?: "not_applicable" | "documented" | "withdrawn" | "unknown";
};

export type PersonaProvenance = {
  schemaVersion: 1;
  personaId: string;
  displayName: string;
  originKind: PersonaOriginKind;
  status: PersonaProvenanceStatus;
  /** Team role or pseudonymous maintainer id, never a data subject. */
  authoredBy: string;
  createdAt: string;
  updatedAt: string;
  sourceRefs: PersonaSourceRef[];
  transformation: {
    method: "none" | "rename_only" | "synthetic_rewrite" | "composite_rewrite" | "licensed_adaptation";
    identifiersRemoved: boolean;
    incidentsRemovedOrFictionalized: boolean;
    relationshipGraphFictionalized: boolean;
    styleParaphrased: boolean;
    /** PR or decision id of the review. */
    reviewRef?: string;
  };
  sensitivity: {
    psychologicalInferences: boolean;
    relationshipInferences: boolean;
    incidentReferences: boolean;
    directStyleEvidence: boolean;
  };
  permissions: {
    mayUseInLocalResearch: boolean;
    mayUseInPublishedArtifacts: boolean;
    mayUseInHumanDeployment: boolean;
  };
  supersedes?: string[];
  supersededBy?: string;
  decisionRefs: string[];
};

export type PersonaProvenanceProblem = { path: string; message: string };

const ORIGINS: readonly PersonaOriginKind[] = ["synthetic_original", "synthetic_composite", "licensed_fictional", "real_person_derived", "unknown"];
const STATUSES: readonly PersonaProvenanceStatus[] = ["active", "quarantined", "superseded", "retired"];
const SOURCE_KINDS: readonly PersonaSourceRef["kind"][] = ["interview", "peer_description", "chat_history", "public_fiction", "author_notes", "model_generated", "program_generated", "none"];
const CONSENT_SCOPES: readonly NonNullable<PersonaSourceRef["consentScope"]>[] = ["none", "research_local", "publication", "deployment"];
const CONSENT_STATUSES: readonly NonNullable<PersonaSourceRef["consentStatus"]>[] = ["not_applicable", "documented", "withdrawn", "unknown"];
const TRANSFORMS: readonly PersonaProvenance["transformation"]["method"][] = ["none", "rename_only", "synthetic_rewrite", "composite_rewrite", "licensed_adaptation"];

const rec = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const bool = (v: unknown): v is boolean => typeof v === "boolean";
const iso = (v: unknown): v is string => str(v) && !Number.isNaN(Date.parse(v));
const sha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

/** Structural validation only. A valid shape is not evidence of consent; deployment gates below read the semantics. */
export function validatePersonaProvenance(raw: unknown): { value?: PersonaProvenance; problems: PersonaProvenanceProblem[] } {
  const problems: PersonaProvenanceProblem[] = [];
  const bad = (path: string, message: string): void => { problems.push({ path, message }); };
  if (!rec(raw)) return { problems: [{ path: "provenance", message: "must be an object" }] };
  if (raw["schemaVersion"] !== 1) bad("schemaVersion", "must be 1");
  for (const k of ["personaId", "displayName", "authoredBy"] as const) if (!str(raw[k])) bad(k, "must be a non-empty string");
  if (!ORIGINS.includes(raw["originKind"] as PersonaOriginKind)) bad("originKind", "unknown origin kind");
  if (!STATUSES.includes(raw["status"] as PersonaProvenanceStatus)) bad("status", "unknown status");
  for (const k of ["createdAt", "updatedAt"] as const) if (!iso(raw[k])) bad(k, "must be an ISO date-time string");
  if (!Array.isArray(raw["sourceRefs"])) bad("sourceRefs", "must be an array");
  else raw["sourceRefs"].forEach((s, i) => {
    const path = `sourceRefs[${i}]`;
    if (!rec(s)) return bad(path, "must be an object");
    if (!SOURCE_KINDS.includes(s["kind"] as PersonaSourceRef["kind"])) bad(`${path}.kind`, "unknown source kind");
    if (!str(s["ref"])) bad(`${path}.ref`, "must be a non-empty stable reference");
    if (s["sha256"] !== undefined && !sha(s["sha256"])) bad(`${path}.sha256`, "must be lowercase sha256 hex");
    if (s["consentScope"] !== undefined && !CONSENT_SCOPES.includes(s["consentScope"] as never)) bad(`${path}.consentScope`, "unknown consent scope");
    if (s["consentStatus"] !== undefined && !CONSENT_STATUSES.includes(s["consentStatus"] as never)) bad(`${path}.consentStatus`, "unknown consent status");
  });
  const transformation = raw["transformation"];
  if (!rec(transformation)) bad("transformation", "must be an object");
  else {
    if (!TRANSFORMS.includes(transformation["method"] as never)) bad("transformation.method", "unknown transformation method");
    for (const k of ["identifiersRemoved", "incidentsRemovedOrFictionalized", "relationshipGraphFictionalized", "styleParaphrased"] as const) {
      if (!bool(transformation[k])) bad(`transformation.${k}`, "must be boolean");
    }
    if (transformation["reviewRef"] !== undefined && !str(transformation["reviewRef"])) bad("transformation.reviewRef", "must be a non-empty string");
  }
  const sensitivity = raw["sensitivity"];
  if (!rec(sensitivity)) bad("sensitivity", "must be an object");
  else for (const k of ["psychologicalInferences", "relationshipInferences", "incidentReferences", "directStyleEvidence"] as const) {
    if (!bool(sensitivity[k])) bad(`sensitivity.${k}`, "must be boolean");
  }
  const permissions = raw["permissions"];
  if (!rec(permissions)) bad("permissions", "must be an object");
  else for (const k of ["mayUseInLocalResearch", "mayUseInPublishedArtifacts", "mayUseInHumanDeployment"] as const) {
    if (!bool(permissions[k])) bad(`permissions.${k}`, "must be boolean");
  }
  if (raw["supersedes"] !== undefined && (!Array.isArray(raw["supersedes"]) || raw["supersedes"].some((x) => !str(x)))) bad("supersedes", "must be an array of ids");
  if (raw["supersededBy"] !== undefined && !str(raw["supersededBy"])) bad("supersededBy", "must be a non-empty string");
  if (!Array.isArray(raw["decisionRefs"]) || raw["decisionRefs"].some((x) => !str(x))) bad("decisionRefs", "must be an array of decision references");
  if (problems.length > 0) return { problems };
  return { value: raw as unknown as PersonaProvenance, problems };
}

export type ProvenanceUseMode = "local_mock" | "published" | "human_deployment" | "provider_egress";

/**
 * Fail-closed use gate. Local mock/eval use is deliberately permissive so
 * quarantined historical material can be inspected and rewritten; publish,
 * deployment, and non-local provider egress are not.
 */
export function personaProvenanceUseProblem(p: PersonaProvenance | undefined, mode: ProvenanceUseMode, opts: { nonLocalProvider?: boolean } = {}): string | undefined {
  if (!p) return mode === "local_mock" ? undefined : "persona provenance is missing";
  if (mode === "local_mock") return undefined;
  if (p.status !== "active") return `persona provenance status is ${p.status}`;
  // Consent is fail-closed by omission as well as by explicit unknown/withdrawn
  // state. Only a `none` source needs no consent metadata; every other source
  // must state both its scope and a terminal status. This prevents laundering
  // a derived persona by leaving the optional consent fields off the ledger.
  const unresolvedConsent = p.sourceRefs.some((s) =>
    s.kind !== "none" &&
    (s.consentScope === undefined || (s.consentStatus !== "documented" && s.consentStatus !== "not_applicable"))
  );
  const documentedDeployment = p.sourceRefs.some((s) => s.consentScope === "deployment" && s.consentStatus === "documented");
  const withdrawn = p.sourceRefs.some((s) => s.consentStatus === "withdrawn");
  if (mode === "published") {
    if (!p.permissions.mayUseInPublishedArtifacts) return "persona is not cleared for published artifacts";
    if (!["synthetic_original", "synthetic_composite", "licensed_fictional"].includes(p.originKind)) return "published artifacts require synthetic or licensed fictional provenance";
    if (unresolvedConsent) return "published artifacts require every derived input to have documented or not-applicable consent";
    return undefined;
  }
  if (mode === "human_deployment") {
    if (!p.permissions.mayUseInHumanDeployment) return "persona is not cleared for human deployment";
    if (unresolvedConsent) return "human deployment requires every derived input to have documented or not-applicable consent";
    if (p.originKind === "real_person_derived") {
      if (!documentedDeployment || withdrawn) return "real-person-derived deployment requires documented deployment consent and no withdrawal";
    } else if (!["synthetic_original", "synthetic_composite", "licensed_fictional"].includes(p.originKind)) {
      return "human deployment requires known synthetic/licensed provenance";
    }
    return undefined;
  }
  if (mode === "provider_egress" && opts.nonLocalProvider === true) {
    if (p.originKind === "unknown") return "unknown provenance may not be sent to a non-local provider";
    if (!p.permissions.mayUseInHumanDeployment) return "persona is not cleared to leave the machine through a non-local provider";
    if (unresolvedConsent) return "provider egress requires every derived input to have documented or not-applicable consent";
    if (p.originKind === "real_person_derived" && (!documentedDeployment || withdrawn)) return "real-person-derived material may not leave the machine without documented deployment consent and no withdrawal";
  }
  return undefined;
}
