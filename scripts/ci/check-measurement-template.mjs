#!/usr/bin/env node
/**
 * Static provenance-clean measurement-template gate.
 *
 * This script reads fixture bytes, but the compile step it exercises
 * (`scenarioToConfig`) is pure: no filesystem, network, provider, or model I/O.
 * It never runs a pulse and never treats the template as measurement evidence.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseStrictJson } from "../../experiments/measurement-runtime/strict-json.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const TEMPLATE_DIR = "templates/provenance-clean-measurement";
const POSITIVE = `${TEMPLATE_DIR}/measurement-scenario.json`;
const FIXTURES = [
  `${TEMPLATE_DIR}/negative-fixtures/unknown-persona.json`,
  `${TEMPLATE_DIR}/negative-fixtures/missing-provenance.json`,
  `${TEMPLATE_DIR}/negative-fixtures/unresolved-human-source.json`,
];
const TEMPLATE_FILES = [`${TEMPLATE_DIR}/README.md`, POSITIVE, ...FIXTURES];
const EVENT_TYPES = new Set([
  "message_sent", "reply_sent", "reaction_sent", "typing_started", "typing_cancelled",
  "channel_created", "agent_invited", "agent_left", "presence_changed", "intent_delayed",
  "intent_blocked", "memory_written", "no_op_recorded", "repetition_blocked", "private_motive_summary",
  "operator_warning", "llm_failure", "simulation_started", "simulation_paused", "simulation_resumed",
  "simulation_stopped", "reflection_completed", "stagnation_detected", "goal_proposed", "goal_accepted",
  "goal_declined", "world_verdict", "delusion_gap_sampled", "ending_offered", "body_action_committed",
  "body_arrived", "moved_room", "body_blocked", "speech_deferred", "paired_act_aborted",
]);

const LEGACY_CANONICAL_IDS = ["vasco", "dario", "tomas", "lara", "renan", "kiko", "omar", "silas", "goulart", "caio", "mariana", "bruno"];

const sha256File = (path) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");
const readJson = (path) => parseStrictJson(readFileSync(join(ROOT, path), "utf8"), { label: path });
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

async function loadBuiltModules() {
  const runnerPath = join(ROOT, "packages/eval/dist/run/scenario-runner.js");
  const provenancePath = join(ROOT, "packages/shared/dist/persona/persona-provenance.types.js");
  for (const [path, label] of [[runnerPath, "eval runner"], [provenancePath, "shared provenance module"]]) {
    if (!existsSync(path)) throw new Error(`${label} build output missing at ${path}; run pnpm -r build first`);
  }
  const runner = await import(pathToFileURL(runnerPath).href);
  const provenance = await import(pathToFileURL(provenancePath).href);
  return { ...runner, ...provenance };
}

function pointerParts(path) {
  if (typeof path !== "string" || !path.startsWith("/")) throw new Error(`invalid JSON pointer ${String(path)}`);
  return path.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function applyMutation(document, mutation) {
  const parts = pointerParts(mutation.path);
  let target = document;
  for (const part of parts.slice(0, -1)) {
    target = target[/^\d+$/.test(part) ? Number(part) : part];
    if (!isObject(target) && !Array.isArray(target)) throw new Error(`mutation path ${mutation.path} does not exist`);
  }
  const last = parts.at(-1);
  const key = /^\d+$/.test(last) && Array.isArray(target) ? Number(last) : last;
  if (mutation.op === "set") target[key] = mutation.value;
  else if (mutation.op === "remove") {
    if (Array.isArray(target) && typeof key === "number") target.splice(key, 1);
    else delete target[key];
  } else throw new Error(`unsupported negative-fixture mutation op ${String(mutation.op)}`);
}

function applyFixture(base, fixture) {
  const copy = JSON.parse(JSON.stringify(base));
  for (const mutation of fixture.mutations ?? []) applyMutation(copy, mutation);
  return copy;
}

function validateMeasurementScenario(scenario, modules) {
  const problems = [];
  const check = (condition, message) => { if (!condition) problems.push(message); };

  check(isObject(scenario), "scenario must be an object");
  if (!isObject(scenario)) return problems;
  for (const key of ["id", "category", "name", "description", "targetBehaviors", "seedVariants", "pulseCount", "seed", "channels", "agents", "priorEvents", "expectedSignals", "rubric", "personaBundle"]) {
    check(scenario[key] !== undefined, `scenario missing required key ${key}`);
  }
  check(scenario.measurementEvidence !== true, "template must not mark itself as measurement evidence");
  check(Array.isArray(scenario.agents) && scenario.agents.length >= 2, "template needs at least two agents");
  check(isObject(scenario.personaBundle), "template needs an explicit personaBundle");

  const serialized = JSON.stringify(scenario);
  for (const id of LEGACY_CANONICAL_IDS) {
    check(!new RegExp(`\\b${id}\\b`, "i").test(serialized), `template mentions or reuses legacy/quarantined persona id ${id}`);
  }

  try {
    modules.personaBundleResolver(scenario.personaBundle);
  } catch (error) {
    problems.push(`personaBundle invalid: ${error instanceof Error ? error.message : String(error)}`);
    return problems;
  }

  const bundleIds = new Set((scenario.personaBundle.personas ?? []).map((entry) => entry?.persona?.id));
  const castIds = new Set();
  for (const [index, agent] of (scenario.agents ?? []).entries()) {
    check(typeof agent?.agentId === "string" && agent.agentId.length > 0, `agents[${index}] missing agentId`);
    check(typeof agent?.personaId === "string" && agent.personaId.length > 0, `agents[${index}] missing personaId`);
    if (typeof agent?.personaId === "string") castIds.add(agent.personaId);
    if (typeof agent?.personaId === "string" && !bundleIds.has(agent.personaId)) {
      problems.push(`agents[${index}] references persona ${agent.personaId}, absent from the explicit personaBundle`);
    }
  }
  for (const id of bundleIds) {
    check(castIds.has(id), `personaBundle carries unused persona ${id}; templates must not hide unused substrate`);
  }

  const agentIds = new Set((scenario.agents ?? []).map((agent) => agent?.agentId));
  const channelIds = new Set((scenario.channels ?? []).map((channel) => channel?.id));
  for (const [index, channel] of (scenario.channels ?? []).entries()) {
    check(typeof channel?.id === "string" && channel.id.length > 0, `channels[${index}] missing id`);
    for (const member of channel?.memberAgentIds ?? []) {
      check(agentIds.has(member), `channels[${index}] member ${member} is not a cast agent`);
    }
  }
  for (const [index, event] of (scenario.priorEvents ?? []).entries()) {
    check(EVENT_TYPES.has(event?.type), `priorEvents[${index}] has unknown event type ${String(event?.type)}`);
    check(agentIds.has(event?.actorId), `priorEvents[${index}] actor ${String(event?.actorId)} is not a cast agent`);
    check(channelIds.has(event?.channelId), `priorEvents[${index}] channel ${String(event?.channelId)} is not a seeded channel`);
  }

  for (const entry of scenario.personaBundle?.personas ?? []) {
    const pid = entry?.persona?.id ?? "<missing>";
    const ledger = entry?.pack?.provenance;
    if (ledger === undefined) {
      problems.push(`${pid} research_local provenance gate fails: ${modules.personaProvenanceUseProblem(undefined, "research_local")}`);
    } else {
      const structural = modules.validatePersonaProvenance(ledger);
      if (structural.problems.length > 0) {
        problems.push(`${pid} provenance invalid: ${structural.problems.map((p) => `${p.path}: ${p.message}`).join("; ")}`);
      } else {
        const problem = modules.personaProvenanceUseProblem(structural.value, "research_local");
        if (problem) problems.push(`${pid} research_local provenance gate fails: ${problem}`);
        if (structural.value?.personaId !== pid) problems.push(`${pid} provenance personaId mismatch`);
      }
    }
  }

  try {
    const config = modules.scenarioToConfig(scenario, "mock", scenario.seed);
    for (const [index, agent] of (scenario.agents ?? []).entries()) {
      if (config.agents[index]?.persona?.id !== agent.personaId) {
        problems.push(`compiled agent ${agent.agentId} persona is ${config.agents[index]?.persona?.id}, not exact cast id ${agent.personaId}`);
      }
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }

  return problems;
}

function validateManifestPins() {
  const problems = [];
  const manifest = readJson("provenance/persona-scenario-manifest.json");
  const template = manifest.measurementTemplates?.["provenance-clean-measurement"];
  if (!template) return ["provenance/persona-scenario-manifest.json missing measurementTemplates.provenance-clean-measurement"];
  if (template.selfDeclared !== true) problems.push("measurement template manifest entry must be self-declared");
  if (template.independentlyVerified !== false) problems.push("measurement template manifest entry must not claim independent verification");
  if (template.measurementEvidence !== false) problems.push("measurement template manifest entry must not claim measurement evidence");
  const pins = new Map((template.files ?? []).map((file) => [file.path, file.sha256]));
  for (const path of TEMPLATE_FILES) {
    const expected = pins.get(path);
    if (!/^[0-9a-f]{64}$/.test(expected ?? "")) problems.push(`manifest has no sha256 pin for ${path}`);
    else if (sha256File(path) !== expected) problems.push(`${path} sha256 mismatch: manifest ${expected}, actual ${sha256File(path)}`);
  }
  for (const path of pins.keys()) if (!TEMPLATE_FILES.includes(path)) problems.push(`manifest pins unexpected template file ${path}`);
  return problems;
}

async function main() {
  const modules = await loadBuiltModules();
  const failures = [];
  failures.push(...validateManifestPins());

  const positive = readJson(POSITIVE);
  const positiveProblems = validateMeasurementScenario(positive, modules);
  if (positiveProblems.length > 0) failures.push(`positive template failed: ${positiveProblems.join(" | ")}`);

  let negativeCount = 0;
  for (const path of FIXTURES) {
    const fixture = readJson(path);
    if (fixture.schemaVersion !== 1 || fixture.kind !== "measurement-template-negative-fixture" || fixture.base !== "../measurement-scenario.json") {
      failures.push(`${path} is not a valid measurement-template negative fixture`);
      continue;
    }
    let mutated;
    try {
      mutated = applyFixture(positive, fixture);
    } catch (error) {
      failures.push(`${path} mutation failed before validation: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const problems = validateMeasurementScenario(mutated, modules);
    const expected = String(fixture.expectedProblem ?? "");
    if (problems.length === 0) failures.push(`${path} negative fixture unexpectedly passed`);
    else if (!problems.join(" | ").includes(expected)) failures.push(`${path} failed for the wrong reason: expected ${JSON.stringify(expected)}, got ${problems.join(" | ")}`);
    else negativeCount++;
  }

  if (failures.length > 0) {
    console.error(`[measurement-template] FAIL — ${failures.length} problem(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
  console.log(`[measurement-template] PASS — positive template compiled through exact explicit personas; ${negativeCount}/${FIXTURES.length} provenance/resolution negative fixtures failed for their expected reasons.`);
}

try {
  await main();
} catch (error) {
  console.error(`[measurement-template] ERROR — ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
