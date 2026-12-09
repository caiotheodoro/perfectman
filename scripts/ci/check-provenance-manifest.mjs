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

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST_PATH = "provenance/persona-scenario-manifest.json";
const problems = [];
const fail = (message) => problems.push(message);
const check = (condition, message) => { if (!condition) fail(message); };
const hex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const ARTIFACT_KINDS = new Set(["persona_markdown", "scenario_markdown", "persona_json", "simulation_config", "preset_metadata", "scripted_video_example", "registration_manifest", "drafting_plan", "drafting_example_json"]);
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
  return undefined;
}

function yamlScalar(text, key) {
  const match = new RegExp(`^\\s+${key}:\\s*([^\\s#]+)\\s*$`, "m").exec(text);
  return match?.[1]?.replace(/^['"]|['"]$/g, "");
}

function main() {
  const manifest = JSON.parse(readText(MANIFEST_PATH));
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
    if (inferredKind === "persona_markdown") {
      check(/^provenance:\s*$/m.test(text), `${path} persona markdown has no embedded provenance ledger`);
      const entry = entries.get(path);
      if (entry) {
        const origin = yamlScalar(text, "originKind");
        const status = yamlScalar(text, "status");
        check(origin === entry.provenance?.originKind, `${path} embedded originKind ${origin ?? "missing"} does not match manifest ${entry.provenance?.originKind}`);
        check(status === entry.provenance?.status, `${path} embedded status ${status ?? "missing"} does not match manifest ${entry.provenance?.status}`);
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
