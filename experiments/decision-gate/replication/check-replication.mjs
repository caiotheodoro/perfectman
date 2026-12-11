#!/usr/bin/env node
/**
 * Experiment-5 replication checker. In the prefreeze state it validates only
 * deterministic plumbing, report honesty, and synthetic negative controls. It
 * does not create or require outcome artifacts.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { replicationOrder } from "./arms-replication.mjs";
import { frameDocument } from "./select-cells.mjs";
import { POWER_JSON_SIGNIFICANT_DIGITS, powerDocument, serializePowerDocument } from "./power-replication.mjs";
import { analyzeReplication, designComplete, parseRowsJsonl } from "./analyze-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { validateLiveEvidence } from "../../measurement-runtime/envelope.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "results");
const REPO_ROOT = join(HERE, "../../..");
const freezeTarget = (rel) => (rel.startsWith("experiments/") || rel.startsWith("packages/") || rel.startsWith("scripts/") || rel.startsWith("provenance/") || rel.startsWith("examples/") || ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json", "eslint.config.mjs", ".nvmrc"].includes(rel) ? join(REPO_ROOT, rel) : join(HERE, rel));
const problems = [];
const notes = [];
const check = (condition, message) => { if (!condition) problems.push(message); };
const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";

function verifyFrozen() {
  const path = join(HERE, "FROZEN.sha256");
  if (!existsSync(path)) {
    notes.push("FROZEN.sha256 absent (expected prefreeze; not required)");
    return;
  }
  const decisions = readFileSync(join(HERE, "../DECISIONS.md"), "utf8");
  for (const line of readFileSync(path, "utf8").split("\n").filter((l) => l.trim())) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      problems.push(`malformed FROZEN.sha256 line ${JSON.stringify(line)}`);
      continue;
    }
    const [, pinned, rel] = match;
    const target = freezeTarget(rel);
    if (!existsSync(target)) {
      problems.push(`frozen input missing: ${rel}`);
      continue;
    }
    const actual = sha256File(target);
    if (actual !== pinned && !decisions.includes(rel)) problems.push(`frozen input byte mismatch without a dated decision naming it: ${rel}`);
    if (actual !== pinned && decisions.includes(rel)) notes.push(`frozen input deviation named in decisions: ${rel}`);
  }
}

function verifySha256Sums(rowFiles) {
  const sums = join(RESULTS, "SHA256SUMS");
  if (rowFiles.length === 0) {
    notes.push("no rows exist; results/SHA256SUMS is not required prefreeze");
    return;
  }
  check(existsSync(sums), "rows exist but results/SHA256SUMS is absent");
  if (!existsSync(sums)) return;
  const entries = new Map();
  for (const line of readFileSync(sums, "utf8").split("\n").filter((l) => l.trim())) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      problems.push(`malformed SHA256SUMS line ${JSON.stringify(line)}`);
      continue;
    }
    entries.set(match[2], match[1]);
  }
  for (const file of rowFiles) {
    const actual = sha256File(join(RESULTS, file));
    check(entries.get(file) === actual, `SHA256SUMS pin mismatch or missing for ${file}`);
  }
}

function syntheticRow(cell, arm, rep, model = "synthetic-live-model") {
  const scene = cell.id;
  const activeArms = REGISTERED_PLAN.arms.filter((x) => REGISTERED_PLAN.replicates[x]?.includes(rep));
  const order = replicationOrder(activeArms, scene, rep);
  const zero = arm === "never-act";
  const holderCalls = zero ? 0 : (arm === "engine" || arm === "yoked-random" ? 1 : 3);
  const speakerCalls = zero ? 0 : (arm === "engine" || arm === "yoked-random" ? 1 : 3);
  const calls = holderCalls + speakerCalls;
  return {
    arm,
    id: scene,
    scene,
    rep,
    seed: hashedSeed(scene, rep),
    mode: "live",
    model,
    pulses: 3,
    armPosition: order.indexOf(arm),
    armOrder: order,
    startedAt: "2027-01-01T00:00:00.000Z",
    finishedAt: "2027-01-01T00:00:01.000Z",
    agentPulses: 6,
    calls,
    callsByAgent: { [cell.holder]: holderCalls, [cell.speaker]: speakerCalls },
    speech: zero ? 0 : 1,
    speechByAgent: { [cell.holder]: 0, [cell.speaker]: zero ? 0 : 1 },
    providerAnswers: calls,
    providerSilence: 0,
    fallbacks: 0,
    eventTypes: zero ? {} : { message_sent: 1 },
    signalsPassed: zero ? 0 : 2,
    signalsTotal: 2,
    failed: zero ? ["speaker", "holder"] : [],
    holder: cell.holder,
    speaker: cell.speaker,
    holderSpeech: 0,
    speakerSpeech: zero ? 0 : 1,
    holderCalls,
    speakerCalls,
    holdPass: zero ? 0 : 1,
    harnessCpuSeconds: 0.1,
  };
}

function syntheticCompleteRows() {
  const rows = [];
  for (const cell of REGISTERED_FRAME.cells) {
    for (const arm of REGISTERED_PLAN.arms) {
      for (const rep of REGISTERED_PLAN.replicates[arm]) rows.push(syntheticRow(cell, arm, rep));
    }
  }
  return rows;
}

function negativeControls() {
  const complete = syntheticCompleteRows();
  check(designComplete(complete).conformant, "synthetic complete design control is not conformant");

  const missing = complete.slice(1);
  const missingAnalysis = analyzeReplication(missing);
  check(missingAnalysis.status === "registered-live-result-unavailable", "missing-row synthetic control did not return registered-live-result-unavailable");
  check(!("families" in missingAnalysis), "missing-row synthetic control exposed outcome families");

  const duplicated = [...complete, complete[0]];
  const duplicateAnalysis = analyzeReplication(duplicated);
  check(duplicateAnalysis.status === "registered-live-result-unavailable", "duplicated-row synthetic control did not return registered-live-result-unavailable");
  check(!("families" in duplicateAnalysis), "duplicated-row synthetic control exposed outcome families");

  const yokedMismatch = complete.map((row) => {
    if (row.arm !== "yoked-random" || row.rep !== 0 || row.scene !== REGISTERED_FRAME.cells[0].id) return row;
    const speakerCalls = row.speakerCalls + 1;
    return {
      ...row,
      speakerCalls,
      calls: row.calls + 1,
      callsByAgent: { ...row.callsByAgent, [row.speaker]: speakerCalls },
      providerAnswers: row.providerAnswers + 1,
    };
  });
  const yokedAnalysis = analyzeReplication(yokedMismatch);
  check(yokedAnalysis.status === "complete", "synthetic complete control did not analyze as complete");
  check(yokedAnalysis.yokedExact === false, "yoked-count mismatch synthetic control did not set yokedExact false");
}

function runnerStaticControls() {
  const source = readFileSync(join(HERE, "run-replication.mjs"), "utf8");
  for (const field of ["holderSpeech", "speakerSpeech", "holdPass", "fallbacks", "providerSilence"]) {
    check(!new RegExp(`console\\.(?:error|log)\\([^\\n]*row\\.${field}`).test(source), `run-replication.mjs prints outcome field ${field}`);
  }
  check(!source.includes("analyzeReplication(") && !source.includes("analyze-replication.mjs"), "run-replication.mjs must not invoke or import the analyzer");
  check(source.includes("rows written"), "run-replication.mjs lost its count-only progress line");
  check(source.includes("openMeasurementRow") && source.includes("measurementRequestFields") && source.includes("closeMeasurementRow") && source.includes("measurementRowId") && source.includes("measurement: finalBinding"), "confirmatory runner is not wired to exact v2 row open/request/close measurement binding");
  check(source.includes("reconcileMeasurementJournal"), "confirmatory runner lost fail-closed row/journal reconciliation");
  check(source.includes("structural row cap") && source.includes("structural provider-call cap"), "confirmatory runner lost structural row/call caps");
  check(source.includes("row-start compute threshold") && source.includes("not a hard host cap"), "confirmatory runner lost exact scientific/hard CPU-cap semantics");

  const pilot = readFileSync(join(HERE, "run-replication-pilot.mjs"), "utf8");
  const operational = readFileSync(join(HERE, "pilot-operational.mjs"), "utf8");
  const summarizer = readFileSync(join(HERE, "summarize-pilot-operational.mjs"), "utf8");
  check(pilot.includes("PILOT_EXPERIMENT_ID") && operational.includes("exp5-replication-prefreeze-operational-pilot-v1"), "pilot runner lacks a distinct pilot experiment identity");
  check(pilot.includes("measurementRowId") && pilot.includes("openMeasurementRow") && pilot.includes("measurementRequestFields") && pilot.includes("closeMeasurementRow"), "pilot runner is not wired to exact v2 row open/request/close measurement binding");
  check(pilot.includes("models: [args.modelKey]"), "pilot runner does not invoke withServers for exactly one model at a time");
  check(pilot.includes("replicationOrder(arms, pilot.id, PILOT_REPLICATE)"), "pilot runner does not construct exactly the pilot cell at replicate 0");
  check(pilot.includes("provenanceBlockedHits(artifact)") && pilot.includes("persona-provenance-blocked"), "pilot runner lacks the fail-closed provenance scan before row commit");
  check(pilot.includes("state: \"opened\"") && pilot.includes("state: \"scenario-complete\"") && pilot.includes("state: \"close-accepted\"") && pilot.includes("state: \"row-committed\""), "pilot runner lacks exact row journal states");
  check(operational.includes("PILOT_STRUCTURAL_ROW_CAP_PER_MODEL = 7") && operational.includes("PILOT_STRUCTURAL_CALL_CAP_PER_MODEL = 42"), "pilot structural row/call caps are absent or changed");
  check(!pilot.includes("analyzeReplication(") && !pilot.includes("analyze-replication.mjs") && !pilot.includes("report-replication.mjs"), "pilot runner must not invoke analysis or outcome reporting");
  for (const field of ["holderSpeech", "speakerSpeech", "holdPass", "visibleContent", "privateMotiveSummary", "completion"]) {
    check(!new RegExp(`console\\.(?:error|log)\\([^\\n]*${field}`).test(pilot), `pilot runner prints prohibited outcome/content field ${field}`);
  }
  check(summarizer.includes("prohibitedOutputsAbsent") && summarizer.includes("contentlessSpeechOperational") && summarizer.includes("costExtrapolationInputs"), "pilot operational summarizer lacks its required contentless/cost/boundary schema");
  check(operational.includes("PILOT_PROHIBITED_OUTPUT_NAMES") && summarizer.includes("prohibitedOutputsAbsent: [...PILOT_PROHIBITED_OUTPUT_NAMES]") && !/prohibitedOutputsAbsent:\s*\{/.test(summarizer), "pilot operational summary absence declarations are not the exact non-colliding value-list representation");
  check(pilot.includes("contentlessSpeechCountsFromCommittedEvents(artifact.events)") && operational.includes("contentlessSpeechCountsFromCommittedEvents") && !operational.includes("contentlessSpeechCountsFromCompletions"), "contentless-speech operational metric is not wired to engine-committed events");
}

function verifyDeterministicInputs() {
  const expectedFrame = jsonText(frameDocument());
  check(readFileSync(join(RESULTS, "frame.json"), "utf8") === expectedFrame, "results/frame.json does not byte-match select-cells.mjs output");
  const censusPath = join(HERE, "pilot/mock-consults.json");
  check(existsSync(censusPath), "pilot/mock-consults.json is missing");
  if (existsSync(censusPath)) {
    const census = JSON.parse(readFileSync(censusPath, "utf8"));
    check(census.artifactStatus === "prefreeze-mock-consult-count-plumbing-non-evidence", "mock census lacks its non-evidence status");
    check(census.consultCountsOnly === true && census.outcomeDataRead === false, "mock census is not explicitly consult-count-only plumbing");
    check(census.cells?.length === 59, "mock census does not cover exactly 59 cells");
    check(census.cells?.every((c) => Number.isInteger(c.holderCalls) && Number.isInteger(c.speakerCalls) && !("holderSpeech" in c) && !("holdPass" in c)), "mock census carries outcome fields or lacks integer consult counts");
  }
  const powerPath = join(RESULTS, "power.json");
  check(existsSync(powerPath), "results/power.json is missing");
  if (existsSync(powerPath) && existsSync(censusPath)) {
    check(readFileSync(powerPath, "utf8") === serializePowerDocument(powerDocument()), "results/power.json does not byte-match power-replication.mjs output");
    const power = JSON.parse(readFileSync(powerPath, "utf8"));
    check(power.registeredExpectations?.llama1b?.includes("not positive"), "power artifact lacks the registered not-positive Llama P5 expectation");
    check(power.canonicalSerialization?.significantDigits === POWER_JSON_SIGNIFICANT_DIGITS && power.canonicalSerialization?.comparison === "strict-byte-equality-no-numeric-tolerance" && power.canonicalSerialization?.scope === "prefreeze-power-planning-artifact-only-never-outcome-rows-or-analyses", "power artifact lacks the governed canonical serialization declaration");
  }
}


function readJsonlStrict(path, label) {
  try {
    return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch {
    problems.push(`${label}: malformed or unreadable JSONL`);
    return [];
  }
}

/** Post-completion live-evidence validator. It emits schema/binding problem strings only, never prompts, completions, speech, or outcome values. */
function verifyLiveEvidenceIfRowsExist(rowFiles) {
  for (const file of rowFiles) {
    const model = file.replace(/^rows-/, "").replace(/\.jsonl$/, "");
    const envelopePath = join(RESULTS, `live-envelope-${model}.json`);
    const callsPath = join(RESULTS, `calls-${model}.jsonl`);
    const sessionsPath = join(RESULTS, `sessions-${model}.jsonl`);
    for (const [path, label] of [[envelopePath, "envelope"], [callsPath, "calls"], [sessionsPath, "sessions"]]) {
      check(existsSync(path), `rows-${model}.jsonl exists without its exact measurement ${label} artifact`);
    }
    if (!existsSync(envelopePath) || !existsSync(callsPath) || !existsSync(sessionsPath)) continue;
    let envelope = null;
    try {
      envelope = JSON.parse(readFileSync(envelopePath, "utf8"));
    } catch {
      problems.push(`live-envelope-${model}.json is malformed JSON`);
      continue;
    }
    const rows = readJsonlStrict(join(RESULTS, file), `rows-${model}.jsonl`);
    const calls = readJsonlStrict(callsPath, `calls-${model}.jsonl`);
    const sessions = readJsonlStrict(sessionsPath, `sessions-${model}.jsonl`);
    for (const problem of validateLiveEvidence({ envelope, rows, calls, sessions })) {
      problems.push(`${model} live evidence: ${problem}`);
    }
    check(rows.every((row) => row?.measurement?.kind === "perfectman-live-row-binding-v1"), `rows-${model}.jsonl is not exactly v2-measurement-bound`);
    check(rows.every((row) => row?.experimentId !== "exp5-replication-prefreeze-operational-pilot-v1" && row?.scene !== REGISTERED_FRAME.pilotCellExcluded), `rows-${model}.jsonl contains pilot identity or the excluded pilot cell`);
  }
}

function verifyAnalysesIfRowsExist(rowFiles) {
  for (const file of rowFiles) {
    const model = file.replace(/^rows-/, "").replace(/\.jsonl$/, "");
    const analysisPath = join(RESULTS, `analysis-${model}.json`);
    if (!existsSync(analysisPath)) continue;
    const parsed = parseRowsJsonl(readFileSync(join(RESULTS, file), "utf8"));
    const regenerated = parsed.errors.length > 0
      ? { status: "registered-live-result-unavailable", reason: "strict JSONL parsing failed", parseErrors: parsed.errors.slice(0, 30) }
      : analyzeReplication(parsed.rows);
    check(readFileSync(analysisPath, "utf8") === jsonText(regenerated), `analysis-${model}.json does not byte-match regeneration from rows`);
  }
}
function walkTrackedClosure(rel) {
  const root = join(REPO_ROOT, rel);
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (path, relative) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (["node_modules", "dist", ".git"].includes(entry.name)) continue;
      const childRel = relative ? `${relative}/${entry.name}` : entry.name;
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child, childRel);
      else if (entry.isFile()) out.push(`${rel}/${childRel}`);
    }
  };
  walk(root, "");
  return out;
}

function replicationLocalFiles() {
  const out = [];
  for (const entry of readdirSync(HERE, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (/\.(mjs|json|md)$/.test(entry.name) && !["PREFREEZE.md", "RESULTS.md", "FROZEN.sha256", "FROZEN.draft.sha256"].includes(entry.name)) out.push(entry.name);
  }
  out.push("results/frame.json", "results/power.json", "pilot/mock-consults.json");
  out.push("pilot/operational-summary.json");
  return [...new Set(out.map((rel) => `experiments/decision-gate/replication/${rel}`))].sort();
}

/** Explicit dependency closure required before an honest freeze manifest. */
export function freezeDependencyClosure({ includePreregistration = true } = {}) {
  const files = new Set(replicationLocalFiles());
  if (includePreregistration) files.add("experiments/decision-gate/replication/PRE-REGISTRATION.md");
  for (const rel of [
    "experiments/decision-gate/analyze.mjs",
    "experiments/decision-gate/arms.mjs",
    "experiments/decision-gate/hold/arms-hold.mjs",
    "experiments/decision-gate/sampled/analyze-sampled.mjs",
    "experiments/decision-gate/sampled/arms-sampled.mjs",
    "experiments/decision-gate/sampled/registered-inputs.mjs",
    "experiments/decision-gate/sampled/plan-live.json",
    "experiments/decision-gate/sampled/results/selection.json",
    "experiments/decision-gate/sampled/results/analysis-qwen15.json",
    "experiments/decision-gate/sampled/results/analysis-llama1b.json",
    "experiments/decision-gate/sampled/results/SHA256SUMS",
    "experiments/decision-gate/serve_llama.py",
    "scripts/ci/check-live-envelope.mjs",
    "scripts/ci/check-measurement-template.mjs",
    "scripts/ci/check-live-quickstart.mjs",
    "scripts/ci/check-provenance-manifest.mjs",
    "scripts/ci/experiment-evidence-boundary.mjs",
    "experiments/measurement-runtime/envelope.mjs",
    "experiments/measurement-runtime/envelope.schema.json",
    "experiments/measurement-runtime/serve_llama_v2.py",
    "experiments/measurement-runtime/requirements-build.lock",
    "experiments/measurement-runtime/requirements-live.lock",
    "experiments/measurement-runtime/test/live-envelope.test.mjs",
    "experiments/measurement-runtime/fixture-server.mjs",
    "scripts/repro/models.json",
    "scripts/repro/fetch-models.mjs",
    "scripts/repro/live.mjs",
    "scripts/repro/checksums.mjs",
    "scripts/repro/cutoff.mjs",
    "scripts/repro/preflight-shared-host.mjs",
    "provenance/persona-scenario-manifest.json",
    "provenance/experiment-evidence-boundary.json",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "tsconfig.base.json",
    "eslint.config.mjs",
    ".nvmrc",
  ]) files.add(rel);
  for (const rel of [
    "experiments/measurement-runtime/fixtures",
    "packages/shared/src",
    "packages/eval/src",
    "packages/server/src",
    "packages/engine/src",
    "packages/hotel/src",
    "examples/simulations/live-quickstart",
  ]) {
    for (const file of walkTrackedClosure(rel)) files.add(file);
  }
  for (const rel of [
    "packages/shared/package.json",
    "packages/eval/package.json",
    "packages/server/package.json",
    "packages/engine/package.json",
    "packages/hotel/package.json",
    "packages/shared/tsconfig.json",
    "packages/eval/tsconfig.json",
    "packages/server/tsconfig.json",
    "packages/engine/tsconfig.json",
    "packages/hotel/tsconfig.json",
  ]) if (existsSync(join(REPO_ROOT, rel))) files.add(rel);
  return [...files].sort();
}

function frozenLines(files) {
  return files.map((rel) => `${sha256File(freezeTarget(rel))}  ${rel}`);
}

function writeFrozen() {
  const files = freezeDependencyClosure({ includePreregistration: true });
  const missing = files.filter((rel) => !existsSync(freezeTarget(rel)));
  if (missing.length > 0) throw new Error(`freeze dependency closure is incomplete; missing ${missing.join(", ")}`);
  const lines = frozenLines(files);
  writeFileSync(join(HERE, "FROZEN.sha256"), lines.join("\n") + "\n");
  console.error(`FROZEN.sha256 written with ${lines.length} dependency-closure entries; this local file is not a tag or freeze proof by itself`);
}

if (process.argv.includes("--dry-run-frozen") || process.argv.includes("--write-frozen-draft")) {
  const finalMode = process.argv.includes("--write-frozen");
  const files = freezeDependencyClosure({ includePreregistration: finalMode }).filter((rel) => existsSync(freezeTarget(rel)));
  const missingDraft = [existsSync(join(HERE, "DRAFT-PRE-REGISTRATION.md")) ? null : "DRAFT-PRE-REGISTRATION.md", existsSync(join(HERE, "pilot/operational-summary.json")) ? null : "pilot/operational-summary.json"].filter(Boolean);
  const lines = frozenLines(files);
  if (process.argv.includes("--dry-run-frozen")) {
    process.stdout.write(lines.join("\n") + "\n");
    console.error(`dry-run freeze dependency closure contains ${lines.length} existing files; no freeze artifact was created${missingDraft.length ? `; missing draft input ${missingDraft.join(", ")}` : ""}`);
  } else {
    writeFileSync(join(HERE, "FROZEN.draft.sha256"), lines.join("\n") + "\n");
    console.error(`FROZEN.draft.sha256 written with ${lines.length} dependency-closure entries; this is explicitly unfrozen draft plumbing, not proof`);
  }
  process.exit(0);
}

if (process.argv.includes("--write-frozen")) {
  writeFrozen();
  process.exit(0);
}

verifyDeterministicInputs();
verifyFrozen();
const resultFiles = existsSync(RESULTS) ? readdirSync(RESULTS).sort() : [];
const rowFiles = resultFiles.filter((f) => /^rows-.+\.jsonl$/.test(f));
const evidenceArtifacts = resultFiles.filter((f) => /^(rows|calls|sessions)-.+\.jsonl$/.test(f) || /^analysis-.+\.json$/.test(f) || /^live-envelope-.+\.json$/.test(f) || /^(server|run)-.+\.log$/.test(f) || /^runtime/.test(f));
verifySha256Sums(evidenceArtifacts);
verifyLiveEvidenceIfRowsExist(rowFiles);
verifyAnalysesIfRowsExist(rowFiles);
negativeControls();
runnerStaticControls();

if (problems.length > 0) {
  console.error(`[replication-check] FAIL — ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
for (const note of notes) console.error(`[replication-check] note: ${note}`);
console.log("[replication-check] PASS — prefreeze plumbing, report boundary, and synthetic negative controls are intact.");
