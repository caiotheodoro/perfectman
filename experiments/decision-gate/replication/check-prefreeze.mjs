#!/usr/bin/env node
/**
 * Experiment-5 prefreeze phase gate. Machinery only: this check validates
 * typed local artifact boundaries and deterministic plumbing. It creates no
 * files, runs no model, reads no outcome, and a PASS is neither execution
 * provenance nor external freeze proof.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { frameDocument } from "./select-cells.mjs";
import { POWER_JSON_SIGNIFICANT_DIGITS, powerDocument, serializePowerDocument } from "./power-replication.mjs";
import { readControlledUtf8, sortUtf8, validateExactNamespace } from "./evidence-kernel.mjs";
import { PILOT_MODEL_DIRS, PILOT_SEALED_FILES, validateSealedPilotQuarantine } from "./pilot-evidence-validation.mjs";
import { parseStrictJson } from "../../measurement-runtime/strict-json.mjs";
import { checkCompiledHostPlan } from "./plan-compiler/check-row-manifest.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const problems = [];
const check = (condition, message) => { if (!condition) problems.push(message); };
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";
const phaseIndex = process.argv.indexOf("--phase");
const PHASE = phaseIndex >= 0 ? process.argv[phaseIndex + 1] : "plumbing";
check(["plumbing", "pilot", "freeze-preparation"].includes(PHASE), `--phase must be plumbing, pilot, or freeze-preparation (got ${PHASE})`);

function readRequired(rel, label) {
  try {
    return readControlledUtf8(HERE, rel, { rejectHardLinks: true });
  } catch {
    problems.push(`${label}: absent or not a controlled regular file`);
    return null;
  }
}

function validateResultsNamespace() {
  const namespace = validateExactNamespace(`${HERE}/results`, {
    files: ["frame.json", "power.json"],
    directories: [],
    rejectHardLinks: true,
    label: "results exact prefreeze namespace",
  });
  problems.push(...namespace.problems);
  return namespace.ok;
}

function validatePilotNamespace(phase) {
  const sealed = phase !== "plumbing";
  const namespace = validateExactNamespace(`${HERE}/pilot`, {
    files: sealed ? [...PILOT_SEALED_FILES] : ["mock-consults.json"],
    directories: sealed ? [...PILOT_MODEL_DIRS] : [],
    rejectHardLinks: true,
    label: `${phase} pilot exact namespace`,
  });
  problems.push(...namespace.problems);
  return namespace.ok;
}

function validateDeterministicInputs() {
  const frame = readRequired("results/frame.json", "results/frame.json");
  if (frame !== null) check(frame === jsonText(frameDocument()), "results/frame.json does not byte-match select-cells.mjs output");
  const powerText = readRequired("results/power.json", "results/power.json");
  if (powerText !== null) {
    check(powerText === serializePowerDocument(powerDocument()), "results/power.json does not byte-match power-replication.mjs output");
    try {
      const power = parseStrictJson(powerText, { label: "results/power.json" });
      check(power.artifactStatus === "prefreeze-power-plumbing-non-evidence" && power.outcomeDataRead === false, "power artifact is not marked prefreeze non-evidence");
      check(power.canonicalSerialization?.significantDigits === POWER_JSON_SIGNIFICANT_DIGITS && power.canonicalSerialization?.comparison === "strict-byte-equality-no-numeric-tolerance" && power.canonicalSerialization?.scope === "prefreeze-power-planning-artifact-only-never-outcome-rows-or-analyses", "power artifact lacks the governed canonical serialization declaration");
    } catch {
      problems.push("results/power.json: malformed JSON");
    }
  }
  const censusText = readRequired("pilot/mock-consults.json", "pilot/mock-consults.json");
  if (censusText !== null) {
    try {
      const census = parseStrictJson(censusText, { label: "pilot/mock-consults.json" });
      check(census.artifactStatus === "prefreeze-mock-consult-count-plumbing-non-evidence", "mock census is not marked prefreeze non-evidence");
      check(census.consultCountsOnly === true && census.outcomeDataRead === false, "mock census must be explicitly consult-count-only plumbing");
      check(census.cells?.length === 59, "mock census does not cover the 59-cell census");
      check(census.cells?.every((c) => Number.isInteger(c.holderCalls) && Number.isInteger(c.speakerCalls) && !("holderSpeech" in c) && !("speakerSpeech" in c) && !("holdPass" in c)), "mock census carries outcome fields or malformed consult counts");
    } catch {
      problems.push("pilot/mock-consults.json: malformed JSON");
    }
  }
}

function validatePlanAndMachinery() {
  const planText = readRequired("plan-replication.json", "plan-replication.json");
  if (planText !== null) {
    const plan = parseStrictJson(planText, { label: "plan-replication.json" });
    const requiredArms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
    check(JSON.stringify(plan.arms) === JSON.stringify(requiredArms), "plan arms differ from the registered prefreeze arm list");
    for (const arm of requiredArms) check(Array.isArray(plan.replicates?.[arm]), `plan replicates missing for ${arm}`);
    const rowsPerScene = requiredArms.reduce((sum, arm) => sum + (plan.replicates?.[arm]?.length ?? 0), 0);
    check(rowsPerScene === 17, `plan rows per scene are ${rowsPerScene}, expected 17`);
    check(rowsPerScene * frameDocument().frameCells === 1003, "planned full-design row count does not equal 1003 per model");
    check(plan.outcomeDataRead === false, "plan must declare outcomeDataRead false");
    check(plan.artifactStatus === "prefreeze-design-plumbing-non-evidence", "plan is not marked as prefreeze non-evidence");
  }
  const machineryFiles = [
    "evidence-kernel.mjs",
    "external-freeze-proof.mjs",
    "pilot-evidence-validation.mjs",
    "pilot-config.mjs",
    "seal-pilot-artifacts.mjs",
    "analyze-replication.mjs",
    "report-replication.mjs",
    "check-replication.mjs",
    "run-replication.mjs",
    "run-replication-pilot.mjs",
    "pilot-operational.mjs",
    "pilot-operational-summary-core.mjs",
    "summarize-pilot-operational.mjs",
    "compute-confirmatory-caps.mjs",
    "build-draft-preregistration.mjs",
    "pin-pilot-artifacts.mjs",
    "row-journal.mjs",
    "power-replication.mjs",
    "mock-consult-census.mjs",
    "registered-inputs.mjs",
    "plan-compiler/compile-row-manifest.mjs",
    "plan-compiler/check-row-manifest.mjs",
  ];
  for (const file of machineryFiles) {
    try {
      readControlledUtf8(HERE, file, { rejectHardLinks: false });
    } catch {
      problems.push(`${file} is missing from the prefreeze plumbing build or is not a regular file`);
    }
  }
  const hostPlan = checkCompiledHostPlan();
  for (const problem of hostPlan.problems) problems.push(`host execution plan: ${problem}`);
}

function validateReportSkeleton() {
  const report = readRequired("RESULTS.md", "prefreeze RESULTS.md skeleton");
  if (report !== null) check(report.includes("registered-live-result-unavailable") && report.includes("not evidence"), "prefreeze report does not honestly report unavailable/non-evidence");
}

function validateFreezePreparation() {
  const draft = readRequired("DRAFT-PRE-REGISTRATION.md", "DRAFT-PRE-REGISTRATION.md");
  if (draft !== null) {
    check(draft.includes("DRAFT — unfrozen — not evidence — not authorization"), "draft pre-registration lacks its exact unfrozen/non-evidence status");
    check(!draft.includes("ARTIFACT-MISSING"), "freeze-preparation draft still contains artifact-missing placeholders");
    check(draft.includes("Exact stop and cap semantics") && draft.includes("Provenance-blocked invalidation") && draft.includes("Contentless speech limitation"), "freeze-preparation draft lacks required cap/provenance/contentless-speech sections");
    check(draft.includes("engine-committed `message_sent` and `reply_sent` events created during measured pulses; scenario-seed prior events are excluded") && draft.includes("Raw provider completions and uncommitted parse attempts are neither the numerator nor the denominator"), "freeze-preparation draft does not state the exact committed-event contentless-speech measurement");
  }
  const frozen = readRequired("FROZEN.draft.sha256", "FROZEN.draft.sha256");
  if (frozen !== null) {
    check(frozen.endsWith("\n") && !frozen.endsWith("\n\n"), "FROZEN.draft.sha256 final newline format mismatch");
    const lines = frozen.split("\n").filter((line) => line.length > 0);
    check(lines.length > 100, "FROZEN.draft.sha256 is implausibly small for the expanded dependency closure");
    check(lines.every((line) => /^[0-9a-f]{64}  [A-Za-z0-9_.\-/]+$/.test(line)), "FROZEN.draft.sha256 has malformed lines");
    const paths = lines.map((line) => line.slice(66));
    check(JSON.stringify(paths) === JSON.stringify(sortUtf8(paths)), "FROZEN.draft.sha256 is not in deterministic UTF-8-byte order");
    check(new Set(paths).size === paths.length, "FROZEN.draft.sha256 contains duplicate paths");
    check(paths.includes("experiments/decision-gate/replication/DRAFT-PRE-REGISTRATION.md"), "FROZEN.draft.sha256 does not pin the draft pre-registration");
    check(paths.includes("experiments/decision-gate/replication/pilot/operational-summary.json"), "FROZEN.draft.sha256 does not pin the operational summary");
    check(!paths.includes("experiments/decision-gate/replication/FROZEN.draft.sha256") && !paths.includes("experiments/decision-gate/replication/FROZEN.sha256"), "draft freeze closure must not pin itself or the final freeze manifest");
  }
}

// Validate exact types before opening any controlled content. If a namespace
// has a violation, this pass stops rather than parsing, hashing, or inferring
// from any ambiguous object.
const resultsOk = validateResultsNamespace();
const pilotOk = validatePilotNamespace(PHASE);
if (resultsOk && pilotOk) {
  validateDeterministicInputs();
  validatePlanAndMachinery();
  validateReportSkeleton();
}

if (PHASE === "pilot" && pilotOk) {
  const validation = validateSealedPilotQuarantine(`${HERE}/pilot`);
  problems.push(...validation.problems);
}
if (PHASE === "freeze-preparation" && pilotOk) {
  const validation = validateSealedPilotQuarantine(`${HERE}/pilot`);
  problems.push(...validation.problems);
  validateFreezePreparation();
}

if (problems.length > 0) {
  console.error(`[replication-prefreeze] FAIL — ${problems.length} structural problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`[replication-prefreeze] PASS — phase ${PHASE}: typed exact namespaces, deterministic plumbing, closed pilot schemas when present, and the no-outcome boundary hold. Machinery only; local hashes are not execution provenance or external freeze proof.`);
