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

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "results");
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
    const target = join(HERE, rel);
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
function writeFrozen() {
  const files = [
    "plan-replication.json",
    "results/frame.json",
    "pilot/mock-consults.json",
    "results/power.json",
    "select-cells.mjs",
    "arms-replication.mjs",
    "registered-inputs.mjs",
    "mock-consult-census.mjs",
    "power-replication.mjs",
    "analyze-replication.mjs",
    "report-replication.mjs",
    "check-replication.mjs",
    "run-replication.mjs",
    "PRE-REGISTRATION.md",
  ];
  const lines = files.map((rel) => `${sha256File(join(HERE, rel))}  ${rel}`);
  writeFileSync(join(HERE, "FROZEN.sha256"), lines.join("\n") + "\n");
  console.error("FROZEN.sha256 written; this local file is not a tag or freeze proof by itself");
}

if (process.argv.includes("--write-frozen")) {
  writeFrozen();
  process.exit(0);
}

verifyDeterministicInputs();
verifyFrozen();
const resultFiles = existsSync(RESULTS) ? readdirSync(RESULTS).sort() : [];
const rowFiles = resultFiles.filter((f) => /^rows-.+\.jsonl$/.test(f));
verifySha256Sums(rowFiles);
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
