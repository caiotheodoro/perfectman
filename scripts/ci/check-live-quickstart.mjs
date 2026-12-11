#!/usr/bin/env node
/**
 * Static validator for the registered non-measurement live quickstart.
 *
 * Reads committed files and git metadata only. It never starts a model, never
 * probes a provider, and never reads or writes measurement evidence.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const MANIFEST_PATH = "examples/simulations/live-quickstart/manifest.json";
const problems = [];

const fail = (message) => problems.push(message);
const check = (condition, message) => {
  if (!condition) fail(message);
};
const sha256File = (path) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");
const readJson = (path) => parseStrictJson(readFileSync(join(ROOT, path), "utf8"), { label: path });
const hex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function parseArgs(argv) {
  const out = { emit: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--emit") {
      out.emit = argv[++i];
    } else {
      throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return out;
}

function git(args, { tolerateFailure = false } = {}) {
  const result = spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8" });
  if (result.status !== 0 && !tolerateFailure) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result;
}

function validatePinnedFile(entry, label) {
  check(typeof entry?.path === "string" && entry.path.length > 0, `${label} is missing path`);
  check(hex64(entry?.sha256), `${label} has no lowercase sha256 pin`);
  if (typeof entry?.path !== "string" || !hex64(entry?.sha256)) return null;
  const full = join(ROOT, entry.path);
  check(existsSync(full), `${label} does not exist: ${entry.path}`);
  if (!existsSync(full)) return null;
  const actual = sha256File(entry.path);
  check(actual === entry.sha256, `${label} sha256 mismatch: manifest ${entry.sha256}, actual ${actual}`);
  return { path: entry.path, sha256: actual };
}

function validatePersona(path, agentId) {
  const persona = readJson(path);
  check(persona.persona?.id === agentId, `${path}: persona.id is not ${agentId}`);
  const profile = persona.promptProfile;
  check(profile?.personaId === agentId, `${path}: promptProfile.personaId is not ${agentId}`);
  check(typeof profile?.identityFrame === "string" && profile.identityFrame.length > 0, `${path}: missing identityFrame`);
  check(Array.isArray(profile?.voiceGuidelines) && profile.voiceGuidelines.length >= 3, `${path}: missing voice guidelines`);
  const provenance = profile?.provenance;
  check(provenance?.schemaVersion === 1, `${path}: provenance schemaVersion is not 1`);
  check(provenance?.personaId === agentId, `${path}: provenance personaId mismatch`);
  check(provenance?.originKind === "synthetic_original", `${path}: provenance origin is not synthetic_original`);
  check(provenance?.status === "active", `${path}: provenance status is not active`);
  check(provenance?.permissions?.mayUseInLocalResearch === true, `${path}: local research permission is not true`);
  check(provenance?.permissions?.mayUseInPublishedArtifacts === false, `${path}: publication permission must stay false`);
  check(provenance?.permissions?.mayUseInHumanDeployment === false, `${path}: human deployment permission must stay false`);
  check(Array.isArray(provenance?.sourceRefs) && provenance.sourceRefs.length > 0, `${path}: provenance has no sourceRefs`);
  for (const [index, source] of (provenance?.sourceRefs ?? []).entries()) {
    const label = `${path}: sourceRefs[${index}]`;
    check(["model_generated", "program_generated", "none"].includes(source.kind), `${label} is not a declared non-human-derived kind`);
    check(source.consentScope === "none", `${label} consentScope is not none`);
    check(source.consentStatus === "not_applicable", `${label} consentStatus is not not_applicable`);
    check(!/pre-round17|superseded|quarantin/i.test(String(source.ref)), `${label} references legacy or quarantined material`);
  }
  const serialized = JSON.stringify(persona);
  for (const legacyId of ["vasco", "dario", "tomas", "lara", "renan"]) {
    check(!serialized.includes(`\"personaId\": \"${legacyId}\"`) && !serialized.includes(`\"personaId\":\"${legacyId}\"`), `${path} appears to reference canonical persona ${legacyId}`);
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }

  const manifest = readJson(MANIFEST_PATH);
  check(manifest.schemaVersion === 1, "manifest schemaVersion is not 1");
  check(manifest.id === "local-research-quickstart-qwen25-v1", "manifest id mismatch");
  check(manifest.kind === "nonmeasurement_live_quickstart_registration", "manifest kind mismatch");
  check(manifest.status === "active", "manifest is not active");
  check(manifest.subset?.measurement === false, "registered subset must be non-measurement");
  check(manifest.measurementBoundary?.measurementShapedUse === "prohibited_by_this_registration", "measurement-shaped use is not prohibited");
  check(manifest.measurementBoundary?.noLiveRunPerformedForRegistration === true, "manifest must state no live run was performed");
  check(manifest.measurementBoundary?.deploymentSafetyClaim === false, "manifest must not claim deployment safety");
  check(manifest.measurementBoundary?.publicationClearanceClaim === false, "manifest must not claim publication clearance");
  check(manifest.measurementBoundary?.humanDeploymentClearanceClaim === false, "manifest must not claim human deployment clearance");
  check(String(manifest.measurementBoundary?.blockedNoOpPolicy ?? "").includes("ineligible for measurement-shaped aggregation"), "blocked no-op exclusion policy is missing");

  const inputPins = [];
  const configPin = validatePinnedFile(manifest.subset?.config, "quickstart config pin");
  if (configPin) inputPins.push(configPin);
  const docPin = validatePinnedFile(manifest.documentation, "quickstart documentation pin");
  if (docPin) inputPins.push(docPin);
  const serverPin = validatePinnedFile(manifest.serving?.serverScript, "server script pin");
  if (serverPin) inputPins.push(serverPin);
  const orchestrationPin = validatePinnedFile(manifest.serving?.orchestrationScript, "quickstart orchestration script pin");
  if (orchestrationPin) inputPins.push(orchestrationPin);
  const requirementsPin = validatePinnedFile(manifest.serving?.requirements, "server requirements pin");
  if (requirementsPin) inputPins.push(requirementsPin);
  const buildRequirementsPin = validatePinnedFile(manifest.serving?.buildRequirements, "server build requirements pin");
  if (buildRequirementsPin) inputPins.push(buildRequirementsPin);
  check(manifest.serving?.requirements?.path === "experiments/measurement-runtime/requirements-live.lock", "quickstart serving requirements must be the forward hash-locked live runtime lock");
  check(manifest.serving?.buildRequirements?.path === "experiments/measurement-runtime/requirements-build.lock", "quickstart build requirements must be the forward hash-locked build toolchain lock");

  check(JSON.stringify(manifest.subset?.agentIds) === JSON.stringify(["mara", "pio"]), "registered subset agents are not exactly mara and pio");
  check(Array.isArray(manifest.subset?.personas) && manifest.subset.personas.length === 2, "manifest must register exactly two personas");
  for (const persona of manifest.subset?.personas ?? []) {
    const pin = validatePinnedFile(persona, `persona ${persona?.agentId ?? "<missing>"} pin`);
    if (pin) inputPins.push({ ...pin, agentId: persona.agentId });
    check(persona.requiredUse === "research_local", `persona ${persona.agentId} requiredUse is not research_local`);
    if (existsSync(join(ROOT, persona.path))) validatePersona(persona.path, persona.agentId);
  }

  const model = manifest.model ?? {};
  check(model.servedModelId === "qwen2.5-1.5b-instruct-q4_k_m", "served model id mismatch");
  check(model.repository === "Qwen/Qwen2.5-1.5B-Instruct-GGUF", "model repository mismatch");
  check(model.revision === "91cad51170dc346986eccefdc2dd33a9da36ead9", "model revision mismatch");
  check(model.file === "qwen2.5-1.5b-instruct-q4_k_m.gguf", "model file mismatch");
  check(model.bytes === 1117320736, "model byte size mismatch");
  check(model.sha256 === "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e", "model sha256 mismatch");
  check(model.sampling?.temperature === 0.7 && model.sampling?.top_p === 0.95 && model.sampling?.seed === 76 && model.sampling?.maxOutputTokens === 400, "registered sampling mismatch");
  check(manifest.serving?.endpoint === "http://127.0.0.1:18881/v1", "serving endpoint mismatch");
  check(manifest.serving?.endpointClass === "loopback", "serving endpoint class is not loopback");

  if (configPin) {
    const config = readJson(configPin.path);
    check(config.simulation?.seed === 76, "config seed is not the registered 76");
    check(config.channels?.length === 1, "config must contain exactly one channel");
    check(JSON.stringify(config.channels?.[0]?.memberAgentIds) === JSON.stringify(["mara", "pio"]), "config channel members mismatch");
    check(Array.isArray(config.agents) && config.agents.length === 2, "config must contain exactly two agents");
    for (const agent of config.agents ?? []) {
      check(manifest.subset.agentIds.includes(agent.id), `config agent ${agent.id} is outside the registered subset`);
      check(agent.personaFile === `personas/${agent.id}.persona.json`, `config agent ${agent.id} personaFile mismatch`);
      check(agent.persona === undefined && agent.promptProfile === undefined, `config agent ${agent.id} must use personaFile only`);
      check(agent.llm?.providerType === "openai-compatible", `config agent ${agent.id} providerType mismatch`);
      check(agent.llm?.baseUrl === manifest.serving.endpoint, `config agent ${agent.id} endpoint mismatch`);
      check(agent.llm?.modelName === model.servedModelId, `config agent ${agent.id} model mismatch`);
      check(agent.llm?.temperature === 0.7, `config agent ${agent.id} temperature mismatch`);
      check(agent.llm?.maxOutputTokens === 400, `config agent ${agent.id} maxOutputTokens mismatch`);
      check(agent.llm?.timeoutMs === 900000, `config agent ${agent.id} timeout mismatch`);
      check(agent.llm?.retryCount === 0, `config agent ${agent.id} retryCount mismatch`);
      check(agent.llm?.responseFormatJson === true, `config agent ${agent.id} responseFormatJson mismatch`);
      check(agent.llm?.extraBody?.top_p === 0.95 && agent.llm?.extraBody?.seed === 76, `config agent ${agent.id} sampling extraBody mismatch`);
      check(agent.llm?.apiKeyEnv === undefined && agent.llm?.apiKey === undefined, `config agent ${agent.id} must not use a key for the local quickstart`);
    }
  }

  let repository;
  try {
    const head = git(["rev-parse", "HEAD"]).stdout.trim();
    const status = git(["status", "--porcelain"]).stdout.trim();
    const base = manifest.repositoryBinding?.baseCommitAtRegistration;
    check(/^[0-9a-f]{40}$/.test(base ?? ""), "baseCommitAtRegistration is not a full commit hash");
    const ancestor = base ? git(["merge-base", "--is-ancestor", base, "HEAD"], { tolerateFailure: true }).status === 0 : false;
    check(ancestor, "baseCommitAtRegistration is not an ancestor of HEAD");
    repository = {
      head,
      worktreeClean: status.length === 0,
      worktreeStatusLines: status.length === 0 ? [] : status.split("\n"),
      baseCommitAtRegistration: base,
      baseIsAncestorOfHead: ancestor,
    };
  } catch (err) {
    fail(`git commit binding unavailable: ${err.message}`);
    repository = { error: err.message };
  }

  const envelope = {
    schemaVersion: 1,
    kind: "live-quickstart-registration-envelope",
    generatedAt: new Date().toISOString(),
    manifest: {
      path: MANIFEST_PATH,
      sha256: sha256File(MANIFEST_PATH),
      id: manifest.id,
    },
    repository,
    inputPins,
    model: {
      servedModelId: model.servedModelId,
      repository: model.repository,
      revision: model.revision,
      file: model.file,
      bytes: model.bytes,
      sha256: model.sha256,
      runtime: model.runtime,
      sampling: model.sampling,
    },
    measurementBoundary: manifest.measurementBoundary,
  };

  if (args.emit) {
    const target = resolve(process.cwd(), args.emit);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(envelope, null, 2) + "\n");
  }

  if (problems.length > 0) {
    console.error(`live quickstart registration invalid (${problems.length} problem${problems.length === 1 ? "" : "s"}):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`live quickstart registration valid: ${inputPins.length} input pins, HEAD ${repository.head ?? "unavailable"}, worktree ${repository.worktreeClean ? "clean" : "dirty-or-untracked"}`);
}

main();
