#!/usr/bin/env node
/**
 * Repository provenance-manifest gate for persona/scenario/example artifacts.
 *
 * Static only: reads tracked or untracked-but-not-ignored files, hashes bytes,
 * and checks self-declared provenance boundaries. It never runs a model, never
 * contacts a provider, and never reads measurement evidence.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST_PATH = "provenance/persona-scenario-manifest.json";
const problems = [];
const fail = (message) => problems.push(message);
const check = (condition, message) => { if (!condition) fail(message); };
const hex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const ARTIFACT_KINDS = new Set(["persona_markdown", "scenario_markdown", "persona_json", "persona_source", "simulation_config", "preset_metadata", "scripted_video_example", "registration_manifest", "drafting_plan", "drafting_example_json"]);
const PROVENANCE_CLASSES = new Set(["clean_room_synthetic", "registered_clean_room_synthetic", "embedded_composite_restricted", "legacy_unresolved_quarantined", "test_fixture", "mock_example_unprovenanced", "supporting_metadata", "scripted_example_not_model_input", "provenance_registration"]);
const sha256File = (path) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");
const readText = (path) => readFileSync(join(ROOT, path), "utf8");

function gitFiles() {
  const result = spawnSync("git", ["-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.split("\n").map((line) => line.trim()).filter(Boolean).filter((path) => existsSync(join(ROOT, path))).sort();
}

function covered(path) {
  if (path.endsWith(".persona.md")) return "persona_markdown";
  if (path.endsWith(".scenario.md")) return "scenario_markdown";
  if (/^examples\/(?:simulations|personas\/compiled|video|presets)\/.*\.json$/.test(path)) {
    if (path.startsWith("examples/personas/compiled/") || path.endsWith(".persona.json") || /\/personas\/[^/]+\.json$/.test(path)) return "persona_json";
    if (path.endsWith("/preset.json")) return "preset_metadata";
    if (path.startsWith("examples/video/")) return "scripted_video_example";
    if (path.endsWith("/manifest.json")) return "registration_manifest";
    return "simulation_config";
  }
  if (/^\.claude\/skills\/perfectman-cast-and-scenario-drafting\/examples\/.*\.json$/.test(path)) {
    if (path.endsWith("/preset.json")) return "preset_metadata";
    if (path.endsWith("/plan.json")) return "drafting_plan";
    return "drafting_example_json";
  }
  if (/^packages\/shared\/src\/persona-packs\/replication\/.*\.ts$/.test(path)) return "persona_source";
  return undefined;
}

function embeddedPersonaProvenance(artifactKind, text) {
  if (artifactKind === "persona_markdown") {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if (!match) return { error: "missing YAML frontmatter" };
    try {
      const document = parseYaml(match[1]);
      return { provenance: document?.provenance };
    } catch (error) {
      return { error: `frontmatter YAML does not parse: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  if (artifactKind === "persona_json") {
    try {
      const document = parseStrictJson(text, { label: "persona JSON artifact" });
      return { provenance: document?.promptProfile?.provenance ?? document?.provenance };
    } catch (error) {
      return { error: `persona JSON does not parse: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return {};
}

/* Static mirror of the fail-closed semantics in
 * packages/shared/src/persona/persona-provenance.types.ts. The checker cannot
 * import ignored dist output, so it evaluates the embedded ledger rather than
 * trusting either the manifest or the ledger's permission booleans alone. */
const HUMAN_DERIVED_SOURCE_KINDS = new Set(["interview", "peer_description", "chat_history"]);
const KNOWN_SYNTHETIC_OR_LICENSED = new Set(["synthetic_original", "synthetic_composite", "licensed_fictional"]);
const CONSENT_SCOPE_GRANTS = {
  none: [],
  research_local: ["research_local"],
  publication: ["research_local", "publication"],
  deployment: ["research_local", "deployment"],
  provider_egress: ["research_local", "provider_egress"],
};
const REQUIRED_CONSENT_USE = {
  research_local: "research_local",
  published: "publication",
  human_deployment: "deployment",
  provider_egress: "provider_egress",
};

function consentScopeGrants(scope) {
  return CONSENT_SCOPE_GRANTS[scope] ?? [];
}

function sourceGrantedUses(source) {
  const granted = new Set();
  if (source?.consentScope !== undefined) for (const use of consentScopeGrants(source.consentScope)) granted.add(use);
  for (const use of source?.consentUses ?? []) for (const covered of consentScopeGrants(use)) granted.add(covered);
  return granted;
}

function sourceConsentProblem(source, index, required, useLabel) {
  if (source?.kind === "none") return undefined;
  const humanDerived = HUMAN_DERIVED_SOURCE_KINDS.has(source?.kind);
  if (!humanDerived && source?.consentScope === "none" && source?.consentStatus === "not_applicable" && (source?.consentUses?.length ?? 0) === 0) return undefined;
  const terminal = source?.consentStatus === "documented" || (source?.consentStatus === "not_applicable" && !humanDerived);
  if (source?.consentScope === undefined || !terminal) {
    return `${useLabel} requires every derived input to have documented or not-applicable consent; sourceRefs[${index}] is unresolved`;
  }
  if (!sourceGrantedUses(source).has(required)) {
    return `${useLabel} requires explicit ${required} consent for every derived input; sourceRefs[${index}] does not grant it`;
  }
  return undefined;
}

function firstSourceConsentProblem(provenance, required, useLabel) {
  for (const [index, source] of provenance.sourceRefs.entries()) {
    const problem = sourceConsentProblem(source, index, required, useLabel);
    if (problem) return problem;
  }
  return undefined;
}

function embeddedUseProblem(provenance, mode) {
  if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) return "persona provenance is missing";
  if (provenance.status !== "active") return `persona provenance status is ${String(provenance.status)}`;
  if (!Array.isArray(provenance.sourceRefs)) return "persona provenance sourceRefs are missing or invalid";
  const permissions = provenance.permissions && typeof provenance.permissions === "object" ? provenance.permissions : {};
  const realPersonClosed = "real-person-derived material is closed because self-declared provenance is not reviewer-attested authorization evidence";
  if (mode === "published") {
    if (permissions.mayUseInPublishedArtifacts !== true) return "persona is not cleared for published artifacts";
    if (provenance.originKind === "real_person_derived") return realPersonClosed;
    if (!KNOWN_SYNTHETIC_OR_LICENSED.has(provenance.originKind)) return "published artifacts require synthetic or licensed fictional provenance";
    return firstSourceConsentProblem(provenance, REQUIRED_CONSENT_USE.published, "published artifacts");
  }
  if (mode === "research_local") {
    if (permissions.mayUseInLocalResearch !== true) return "persona is not cleared for local research use";
    if (provenance.originKind === "unknown") return "unknown provenance may not be used for real local model inference";
    return firstSourceConsentProblem(provenance, REQUIRED_CONSENT_USE.research_local, "real local model inference");
  }
  if (mode === "human_deployment") {
    if (permissions.mayUseInHumanDeployment !== true) return "persona is not cleared for human deployment";
    if (provenance.originKind === "real_person_derived") return realPersonClosed;
    if (!KNOWN_SYNTHETIC_OR_LICENSED.has(provenance.originKind)) return "human deployment requires known synthetic/licensed provenance";
    return firstSourceConsentProblem(provenance, REQUIRED_CONSENT_USE.human_deployment, "human deployment");
  }
  if (mode === "provider_egress") {
    if (provenance.originKind === "unknown") return "unknown provenance may not be sent to a non-local provider";
    if (permissions.mayUseInHumanDeployment !== true) return "persona is not cleared to leave the machine through a non-local provider";
    if (provenance.originKind === "real_person_derived") return realPersonClosed;
    return firstSourceConsentProblem(provenance, REQUIRED_CONSENT_USE.provider_egress, "provider egress");
  }
  return `unknown provenance use mode ${mode}`;
}

function compareEmbeddedBoundary(path, entry, provenance) {
  if (provenance) {
    const embeddedKinds = new Set((Array.isArray(provenance.sourceRefs) ? provenance.sourceRefs : []).map((source) => source?.kind).filter(Boolean));
    const manifestKinds = new Set(Array.isArray(entry.provenance?.sourceKinds) ? entry.provenance.sourceKinds : []);
    for (const kind of embeddedKinds) {
      check(manifestKinds.has(kind), `${path} embedded sourceRefs kind ${kind} is absent from manifest provenance.sourceKinds`);
    }
  }
  const modes = [
    ["researchLocal", "research_local"],
    ["publication", "published"],
    ["humanDeployment", "human_deployment"],
    ["providerEgress", "provider_egress"],
  ];
  for (const [boundaryKey, mode] of modes) {
    const problem = embeddedUseProblem(provenance, mode);
    const allowed = problem === undefined;
    const declared = entry.useBoundary?.[boundaryKey] === true;
    check(allowed === declared, `${path} manifest useBoundary.${boundaryKey}=${declared} but the embedded provenance gate ${allowed ? "permits" : `denies (${problem})`}`);
  }
}

function main() {
  const manifest = parseStrictJson(readText(MANIFEST_PATH), { label: MANIFEST_PATH });
  check(manifest.schemaVersion === 1, "manifest schemaVersion must be 1");
  check(manifest.id === "persona-scenario-example-provenance-v1", "manifest id mismatch");
  check(manifest.selfDeclared === true, "manifest must declare itself self-declared metadata");
  check(manifest.independentlyVerified === false, "manifest must not claim independent verification");
  check(Array.isArray(manifest.entries), "manifest entries must be an array");

  const entries = new Map();
  for (const [index, entry] of (manifest.entries ?? []).entries()) {
    const label = `entries[${index}]`;
    check(typeof entry?.path === "string" && entry.path.length > 0, `${label} missing path`);
    if (typeof entry?.path === "string") {
      check(!entries.has(entry.path), `${label} duplicate path ${entry.path}`);
      entries.set(entry.path, entry);
    }
    check(hex64(entry?.sha256), `${label} ${entry?.path ?? ""} missing sha256`);
    check(typeof entry?.artifactKind === "string", `${label} missing artifactKind`);
    check(ARTIFACT_KINDS.has(entry?.artifactKind), `${label} ${entry?.path ?? ""} has unknown artifactKind ${String(entry?.artifactKind)}`);
    check(typeof entry?.provenanceClass === "string", `${label} missing provenanceClass`);
    check(PROVENANCE_CLASSES.has(entry?.provenanceClass), `${label} ${entry?.path ?? ""} has unknown provenanceClass ${String(entry?.provenanceClass)}`);
    check(entry?.provenance && typeof entry.provenance === "object", `${label} missing provenance object`);
    check(entry?.useBoundary && typeof entry.useBoundary === "object", `${label} missing useBoundary object`);
  }

  const files = gitFiles();
  const coveredFiles = files.map((path) => [path, covered(path)]).filter(([, kind]) => kind !== undefined);
  const coveredSet = new Set(coveredFiles.map(([path]) => path));

  for (const [path, inferredKind] of coveredFiles) {
    const entry = entries.get(path);
    check(entry !== undefined, `${path} is a covered persona/scenario/example artifact but has no manifest entry`);
    if (!entry) continue;
    check(entry.artifactKind === inferredKind, `${path} artifactKind mismatch: manifest ${entry.artifactKind}, inferred ${inferredKind}`);
    check(existsSync(join(ROOT, path)), `${path} manifest entry names a missing file`);
    if (existsSync(join(ROOT, path))) {
      const actual = sha256File(path);
      check(actual === entry.sha256, `${path} sha256 mismatch: manifest ${entry.sha256}, actual ${actual}`);
    }
  }
  for (const path of entries.keys()) {
    check(coveredSet.has(path), `${path} has a manifest entry but is not in the audited coverage set`);
  }

  const activeClasses = new Set(["clean_room_synthetic", "registered_clean_room_synthetic"]);
  for (const [path, entry] of entries) {
    const use = entry.useBoundary ?? {};
    for (const key of ["localMock", "researchLocal", "publication", "humanDeployment", "providerEgress"]) {
      check(typeof use[key] === "boolean", `${path} useBoundary.${key} must be boolean`);
    }
    if (["legacy_unresolved_quarantined", "embedded_composite_restricted", "test_fixture", "mock_example_unprovenanced", "supporting_metadata", "scripted_example_not_model_input", "provenance_registration"].includes(entry.provenanceClass)) {
      check(use.researchLocal === false && use.publication === false && use.humanDeployment === false && use.providerEgress === false,
        `${path} restricted/test/support class must not permit real-model or deployment use`);
    }
    if (activeClasses.has(entry.provenanceClass)) {
      check(entry.provenance?.originKind === "synthetic_original", `${path} active clean-room entry must be synthetic_original`);
      check(entry.provenance?.status === "active", `${path} active clean-room entry must be active`);
      check(entry.provenance?.cleanRoom === true, `${path} active clean-room entry must set cleanRoom true`);
      const sourceKinds = entry.provenance?.sourceKinds;
      check(Array.isArray(sourceKinds) && sourceKinds.length > 0 && sourceKinds.every((kind) => ["model_generated", "program_generated", "none"].includes(kind)),
        `${path} active clean-room entry must declare only non-human-derived source kinds`);
      check(use.publication === false && use.humanDeployment === false && use.providerEgress === false,
        `${path} clean-room example must not claim publication/deployment/egress clearance`);
    }
    if (entry.provenance?.originKind === "real_person_derived" && entry.provenance?.status === "active") {
      fail(`${path} must not mark real-person-derived material active in the repository manifest`);
    }
  }

  const legacyIds = ["vasco", "tomas", "lara", "renan", "dario", "kiko", "omar", "silas", "goulart", "caio", "mariana", "bruno"];
  for (const [path, entry] of entries) {
    if (!activeClasses.has(entry.provenanceClass) || !existsSync(join(ROOT, path))) continue;
    const serialized = readText(path);
    for (const id of legacyIds) {
      const pattern = new RegExp(`\\b${id}\\b`, "i");
      check(!pattern.test(serialized), `${path} active clean-room artifact mentions legacy/quarantined id ${id}`);
    }
  }

  for (const [path, inferredKind] of coveredFiles) {
    if (!existsSync(join(ROOT, path))) continue;
    const text = readText(path);
    if (inferredKind === "persona_markdown" || inferredKind === "persona_json") {
      if (inferredKind === "persona_markdown") {
        check(/^provenance:\s*$/m.test(text), `${path} persona markdown has no embedded provenance ledger`);
      }
      const artifact = embeddedPersonaProvenance(inferredKind, text);
      check(artifact.error === undefined, `${path} ${artifact.error ?? ""}`);
      const entry = entries.get(path);
      if (entry && artifact.error === undefined) {
        const provenance = artifact.provenance;
        if (inferredKind === "persona_markdown") {
          check(provenance && typeof provenance === "object" && !Array.isArray(provenance), `${path} embedded provenance ledger is missing or not an object`);
        }
        if (provenance && typeof provenance === "object" && !Array.isArray(provenance)) {
          check(provenance.originKind === entry.provenance?.originKind, `${path} embedded originKind ${provenance.originKind ?? "missing"} does not match manifest ${entry.provenance?.originKind}`);
          check(provenance.status === entry.provenance?.status, `${path} embedded status ${provenance.status ?? "missing"} does not match manifest ${entry.provenance?.status}`);
        }
        compareEmbeddedBoundary(path, entry, provenance);
      }
    }
    if (inferredKind === "scenario_markdown") {
      check(!text.includes("@human"), `${path} contains @human; human targeting is never an authoring shortcut`);
    }
  }

  const safety = manifest.deploymentSafetyBoundaries;
  check(safety && typeof safety === "object", "manifest missing deploymentSafetyBoundaries");
  const requiredSafetyKeys = ["noRealUserOrRealPersonMaterial", "noCovertManipulation", "noDeception", "consentAndRateLimit", "auditAndContestability"];
  for (const key of requiredSafetyKeys) check(safety?.[key] && typeof safety[key] === "object", `deploymentSafetyBoundaries.${key} missing`);
  const noReal = safety?.noRealUserOrRealPersonMaterial;
  check(noReal?.runtimeEnforced === false, "noRealUserOrRealPersonMaterial must not claim aggregate runtime enforcement while scenario material has no runtime provenance gate");
  check(noReal?.runtimeEnforcementScope?.personaMaterial === "partial_runtime_provenance_gate_on_wired_prompt_or_provider_surfaces", "noRealUserOrRealPersonMaterial must scope persona runtime enforcement as partial");
  check(noReal?.runtimeEnforcementScope?.scenarioMaterial === "no_runtime_provenance_gate_no_embedded_scenario_schema", "noRealUserOrRealPersonMaterial must state that scenario material has no runtime provenance gate");
  check(safety?.noCovertManipulation?.runtimeEnforced === false, "noCovertManipulation must remain an authoring/operator boundary, not an overclaimed runtime control");
  check(safety?.auditAndContestability?.completeSelfServiceImplemented === false, "auditAndContestability must not claim complete self-service implementation");

  const tokenChecks = [
    ["packages/hotel/src/authoring/scenario-drama.ts", "HUMAN_TARGETS_ENV", "human-target fail-closed switch"],
    ["packages/hotel/src/director/drama/gates.ts", "consent_off", "human consent gate"],
    ["packages/hotel/src/director/drama/gates.ts", "rate_limit", "harm rate-limit gate"],
    ["packages/hotel/src/llm/guards.ts", "HOUSE_RULES_VERSION", "truthful-disclosure house rules"],
    ["packages/hotel/src/llm/guards.ts", "DECEPTIVE_IDENTITY", "narrow deceptive-identity output guard"],
    ["packages/shared/src/persona/persona-provenance.types.ts", "personaProvenanceUseProblem", "persona provenance use gate"],
  ];
  for (const [path, token, label] of tokenChecks) {
    check(existsSync(join(ROOT, path)), `${label} enforcement file missing: ${path}`);
    if (existsSync(join(ROOT, path))) check(readText(path).includes(token), `${label} token ${token} missing from ${path}`);
  }

  if (problems.length > 0) {
    console.error(`[provenance-manifest] FAIL — ${problems.length} problem(s):`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`[provenance-manifest] PASS — ${coveredFiles.length} covered artifact files pinned and bounded.`);
}

try {
  main();
} catch (error) {
  console.error(`[provenance-manifest] ERROR — ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
