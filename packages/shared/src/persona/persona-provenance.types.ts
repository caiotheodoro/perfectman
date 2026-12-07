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

export type PersonaConsentUse = "research_local" | "publication" | "deployment" | "provider_egress";

export type PersonaSourceRef = {
  kind: "interview" | "peer_description" | "chat_history" | "public_fiction" | "author_notes" | "model_generated" | "program_generated" | "none";
  /** Stable local evidence id, never raw private content. */
  ref: string;
  /** Hash of a consent/evidence envelope, not of a person or raw sensitive source text. */
  sha256?: string;
  /** Legacy single-use consent grant. `none` means the source asserts no data subject and no consent use. */
  consentScope?: "none" | PersonaConsentUse;
  /** Additional explicit use grants for independent high-risk uses; pairwise publication/deployment/egress never imply one another. */
  consentUses?: PersonaConsentUse[];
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
const CONSENT_USES: readonly PersonaConsentUse[] = ["research_local", "publication", "deployment", "provider_egress"];
const CONSENT_SCOPES: readonly NonNullable<PersonaSourceRef["consentScope"]>[] = ["none", ...CONSENT_USES];
const CONSENT_STATUSES: readonly NonNullable<PersonaSourceRef["consentStatus"]>[] = ["not_applicable", "documented", "withdrawn", "unknown"];
const TRANSFORMS: readonly PersonaProvenance["transformation"]["method"][] = ["none", "rename_only", "synthetic_rewrite", "composite_rewrite", "licensed_adaptation"];
/** Source kinds that are human-derived by construction; `not_applicable` consent is internally inconsistent for them. */
const HUMAN_DERIVED_SOURCE_KINDS: readonly PersonaSourceRef["kind"][] = ["interview", "peer_description", "chat_history"];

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
    if (s["consentUses"] !== undefined) {
      if (!Array.isArray(s["consentUses"]) || s["consentUses"].some((u) => !CONSENT_USES.includes(u as never))) bad(`${path}.consentUses`, "must be an array of consent uses");
      else if (new Set(s["consentUses"]).size !== s["consentUses"].length) bad(`${path}.consentUses`, "must not duplicate a consent use");
      else if (s["consentScope"] === "none" && s["consentUses"].length > 0) bad(`${path}.consentUses`, "cannot add uses to consentScope none");
    }
    if (s["consentStatus"] !== undefined && !CONSENT_STATUSES.includes(s["consentStatus"] as never)) bad(`${path}.consentStatus`, "unknown consent status");
    if (HUMAN_DERIVED_SOURCE_KINDS.includes(s["kind"] as PersonaSourceRef["kind"]) && s["consentStatus"] === "not_applicable") {
      bad(`${path}.consentStatus`, "not_applicable is internally inconsistent for a human-derived source kind");
    }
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

export type ProvenanceUseMode = "local_mock" | "research_local" | "published" | "human_deployment" | "provider_egress";
export type PersonaConsentScope = NonNullable<PersonaSourceRef["consentScope"]>;

/**
 * v1 consent lattice. `none` is below `research_local`; publication, human
 * deployment, and provider egress are pairwise-incomparable high-risk uses
 * above it. One never implies another. Their join is represented only by
 * explicit additional `consentUses` entries on the same source, not by guessing
 * that one risky use silently includes another.
 */
export const PERSONA_CONSENT_LATTICE: Record<PersonaConsentScope, readonly PersonaConsentUse[]> = {
  none: [],
  research_local: ["research_local"],
  publication: ["research_local", "publication"],
  deployment: ["research_local", "deployment"],
  provider_egress: ["research_local", "provider_egress"],
};

const REQUIRED_CONSENT_USE: Record<Exclude<ProvenanceUseMode, "local_mock">, PersonaConsentUse> = {
  research_local: "research_local",
  published: "publication",
  human_deployment: "deployment",
  provider_egress: "provider_egress",
};

/** Uses granted by one consent scope shorthand, including its lower research-local rung where applicable. */
export function consentScopeGrants(scope: PersonaConsentScope): readonly PersonaConsentUse[] {
  return PERSONA_CONSENT_LATTICE[scope];
}

function sourceGrantedUses(s: PersonaSourceRef): Set<PersonaConsentUse> {
  const granted = new Set<PersonaConsentUse>();
  if (s.consentScope !== undefined) for (const use of consentScopeGrants(s.consentScope)) granted.add(use);
  for (const use of s.consentUses ?? []) for (const covered of consentScopeGrants(use)) granted.add(covered);
  return granted;
}

function sourceConsentProblem(s: PersonaSourceRef, index: number, required: PersonaConsentUse, useLabel: string): string | undefined {
  if (s.kind === "none") return undefined;
  const humanDerived = HUMAN_DERIVED_SOURCE_KINDS.includes(s.kind);
  if (!humanDerived && s.consentScope === "none" && s.consentStatus === "not_applicable" && (s.consentUses?.length ?? 0) === 0) return undefined;
  const terminal = s.consentStatus === "documented" || (s.consentStatus === "not_applicable" && !humanDerived);
  if (s.consentScope === undefined || !terminal) {
    return `${useLabel} requires every derived input to have documented or not-applicable consent; sourceRefs[${index}] is unresolved`;
  }
  if (!sourceGrantedUses(s).has(required)) {
    return `${useLabel} requires explicit ${required} consent for every derived input; sourceRefs[${index}] does not grant it`;
  }
  return undefined;
}

function firstSourceConsentProblem(p: PersonaProvenance, required: PersonaConsentUse, useLabel: string): string | undefined {
  for (const [index, source] of p.sourceRefs.entries()) {
    const problem = sourceConsentProblem(source, index, required, useLabel);
    if (problem) return problem;
  }
  return undefined;
}

/**
 * Fail-closed use gate. Local mock/eval inspection is deliberately permissive
 * so quarantined historical material can be inspected and rewritten. Real local
 * model inference is not that exemption: it is `research_local` and requires the
 * persona's local-research permission plus research-local-sufficient consent on
 * every derived input. Publish, deployment, and non-local provider egress are
 * stricter still.
 *
 * Markdown/frontmatter provenance is self-declared metadata, not evidence.
 * Until a separate reviewer-attested authorization root exists, real-person-
 * derived material is closed for publication, human deployment, and egress
 * even when its self-declared ledger says consent is documented.
 */
export function personaProvenanceUseProblem(p: PersonaProvenance | undefined, mode: ProvenanceUseMode, opts: { nonLocalProvider?: boolean } = {}): string | undefined {
  if (!p) return mode === "local_mock" ? undefined : "persona provenance is missing";
  if (mode === "local_mock") return undefined;
  if (p.status !== "active") return `persona provenance status is ${p.status}`;
  const realPersonClosed = "real-person-derived material is closed because self-declared provenance is not reviewer-attested authorization evidence";
  if (mode === "published") {
    if (!p.permissions.mayUseInPublishedArtifacts) return "persona is not cleared for published artifacts";
    if (p.originKind === "real_person_derived") return realPersonClosed;
    if (!["synthetic_original", "synthetic_composite", "licensed_fictional"].includes(p.originKind)) return "published artifacts require synthetic or licensed fictional provenance";
    return firstSourceConsentProblem(p, REQUIRED_CONSENT_USE.published, "published artifacts");
  }
  if (mode === "research_local") {
    if (!p.permissions.mayUseInLocalResearch) return "persona is not cleared for local research use";
    if (p.originKind === "unknown") return "unknown provenance may not be used for real local model inference";
    return firstSourceConsentProblem(p, REQUIRED_CONSENT_USE.research_local, "real local model inference");
  }
  if (mode === "human_deployment") {
    if (!p.permissions.mayUseInHumanDeployment) return "persona is not cleared for human deployment";
    if (p.originKind === "real_person_derived") return realPersonClosed;
    if (!["synthetic_original", "synthetic_composite", "licensed_fictional"].includes(p.originKind)) {
      return "human deployment requires known synthetic/licensed provenance";
    }
    return firstSourceConsentProblem(p, REQUIRED_CONSENT_USE.human_deployment, "human deployment");
  }
  if (mode === "provider_egress" && opts.nonLocalProvider === true) {
    if (p.originKind === "unknown") return "unknown provenance may not be sent to a non-local provider";
    if (!p.permissions.mayUseInHumanDeployment) return "persona is not cleared to leave the machine through a non-local provider";
    if (p.originKind === "real_person_derived") return realPersonClosed;
    return firstSourceConsentProblem(p, REQUIRED_CONSENT_USE.provider_egress, "provider egress");
  }
  return undefined;
}
