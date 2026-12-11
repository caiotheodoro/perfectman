#!/usr/bin/env node
/**
 * Prefreeze plumbing gate for experiment 5. This is not a measurement checker:
 * it validates deterministic inputs, explicit non-evidence metadata, and the
 * absence of freeze/live/outcome artifacts. It never creates files and never
 * requires rows, calls, analyses, SHA256SUMS, or a freeze manifest prefreeze.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameDocument } from "./select-cells.mjs";
import { POWER_JSON_SIGNIFICANT_DIGITS, powerDocument, serializePowerDocument } from "./power-replication.mjs";
import { PILOT_PINNED_ARTIFACTS } from "./pin-pilot-artifacts.mjs";
import { PILOT_PROHIBITED_OUTPUT_NAMES } from "./pilot-operational.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const problems = [];
const check = (condition, message) => { if (!condition) problems.push(message); };
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";
const phaseIndex = process.argv.indexOf("--phase");
const PHASE = phaseIndex >= 0 ? process.argv[phaseIndex + 1] : "plumbing";
check(["plumbing", "pilot", "freeze-preparation"].includes(PHASE), `--phase must be plumbing, pilot, or freeze-preparation (got ${PHASE})`);

function walkFiles(dir, base = "") {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${name.name}` : name.name;
    if (name.isDirectory()) out.push(...walkFiles(join(dir, name.name), rel));
    else if (name.isFile()) out.push(rel);
  }
  return out.sort();
}

function validateOperationalSummary(path) {
  const banned = ["holderSpeech", "speakerSpeech", "holdPass", "failed", "eventTypes", "perScene", "families", "pHolm", "completion", "messages", "visibleContent", "privateMotiveSummary"];
  const scan = (value, pathName) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (banned.includes(key)) problems.push(`operational summary carries prohibited outcome/content field ${pathName}.${key}`);
      scan(child, `${pathName}.${key}`);
    }
  };
  try {
    const summary = JSON.parse(readFileSync(path, "utf8"));
    check(summary.artifactClass === "prefreeze_operational_pilot_nonconfirmatory_setup_evidence", "operational summary has the wrong artifact class");
    check(summary.outcomeDataRead === false && summary.analysisPermitted === false, "operational summary lacks explicit no-outcome/no-analysis markers");
    check(summary.schemaVersion === 1 && summary.models && typeof summary.models === "object", "operational summary lacks its schemaVersion/models operational shape");
    for (const [modelKey, model] of Object.entries(summary.models && typeof summary.models === "object" ? summary.models : {})) {
      check(JSON.stringify(model?.prohibitedOutputsAbsent) === JSON.stringify(PILOT_PROHIBITED_OUTPUT_NAMES), `operational summary model ${modelKey} does not declare prohibited outputs as the exact non-colliding value list`);
    }
    scan(summary, "operational-summary");
  } catch {
    problems.push("pilot operational-summary.json is not parseable JSON");
  }
}

function validatePilotRowsOpaqueShape(path) {
  const banned = ["holderSpeech", "speakerSpeech", "holdPass", "failed", "eventTypes", "speech", "speechByAgent", "signalsPassed", "signalsTotal", "providerSilence", "visibleContent", "privateMotiveSummary", "completion"];
  try {
    for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
      if (!line.trim()) continue;
      const row = JSON.parse(line);
      for (const field of banned) if (Object.hasOwn(row, field)) problems.push(`${path}:${index + 1} carries prohibited outcome/content field ${field}`);
      if (row.artifactClass !== "prefreeze_operational_pilot_nonconfirmatory_setup_evidence" || row.analysisPermitted !== false || row.outcomeFieldsPersisted !== false) problems.push(`${path}:${index + 1} lacks exact pilot operational/non-analysis markers`);
    }
  } catch {
    problems.push(`${path}: pilot rows are not parseable JSONL`);
  }
}

const expectedFrame = jsonText(frameDocument());
const framePath = join(HERE, "results/frame.json");
check(existsSync(framePath), "results/frame.json is missing");
if (existsSync(framePath)) {
  check(readFileSync(framePath, "utf8") === expectedFrame, "results/frame.json does not byte-match select-cells.mjs output");
}

const plan = JSON.parse(readFileSync(join(HERE, "plan-replication.json"), "utf8"));
const requiredArms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
check(JSON.stringify(plan.arms) === JSON.stringify(requiredArms), "plan arms differ from the registered prefreeze arm list");
for (const arm of requiredArms) check(Array.isArray(plan.replicates?.[arm]), `plan replicates missing for ${arm}`);
const rowsPerScene = requiredArms.reduce((sum, arm) => sum + (plan.replicates?.[arm]?.length ?? 0), 0);
check(rowsPerScene === 17, `plan rows per scene are ${rowsPerScene}, expected 17`);
check(rowsPerScene * frameDocument().frameCells === 1003, "planned full-design row count does not equal 1003 per model");
check(plan.outcomeDataRead === false, "plan must declare outcomeDataRead false");
check(plan.artifactStatus === "prefreeze-design-plumbing-non-evidence", "plan is not marked as prefreeze non-evidence");

for (const file of ["analyze-replication.mjs", "report-replication.mjs", "check-replication.mjs", "run-replication.mjs", "run-replication-pilot.mjs", "pilot-operational.mjs", "summarize-pilot-operational.mjs", "compute-confirmatory-caps.mjs", "build-draft-preregistration.mjs", "pin-pilot-artifacts.mjs", "row-journal.mjs", "power-replication.mjs", "mock-consult-census.mjs", "registered-inputs.mjs"]) {
  check(existsSync(join(HERE, file)), `${file} is missing from the prefreeze plumbing build`);
}

const censusPath = join(HERE, "pilot/mock-consults.json");
check(existsSync(censusPath), "pilot/mock-consults.json is missing");
if (existsSync(censusPath)) {
  const census = JSON.parse(readFileSync(censusPath, "utf8"));
  check(census.artifactStatus === "prefreeze-mock-consult-count-plumbing-non-evidence", "mock census is not marked prefreeze non-evidence");
  check(census.consultCountsOnly === true && census.outcomeDataRead === false, "mock census must be explicitly consult-count-only plumbing");
  check(census.cells?.length === 59, "mock census does not cover the 59-cell census");
  check(census.cells?.every((c) => Number.isInteger(c.holderCalls) && Number.isInteger(c.speakerCalls) && !("holderSpeech" in c) && !("speakerSpeech" in c) && !("holdPass" in c)), "mock census carries outcome fields or malformed consult counts");
}

const powerPath = join(HERE, "results/power.json");
check(existsSync(powerPath), "results/power.json is missing");
if (existsSync(powerPath) && existsSync(censusPath)) {
  check(readFileSync(powerPath, "utf8") === serializePowerDocument(powerDocument()), "results/power.json does not byte-match power-replication.mjs output");
  const power = JSON.parse(readFileSync(powerPath, "utf8"));
  check(power.artifactStatus === "prefreeze-power-plumbing-non-evidence" && power.outcomeDataRead === false, "power artifact is not marked prefreeze non-evidence");
  check(power.canonicalSerialization?.significantDigits === POWER_JSON_SIGNIFICANT_DIGITS && power.canonicalSerialization?.comparison === "strict-byte-equality-no-numeric-tolerance" && power.canonicalSerialization?.scope === "prefreeze-power-planning-artifact-only-never-outcome-rows-or-analyses", "power artifact lacks the governed canonical serialization declaration");
}

const reportPath = join(HERE, "RESULTS.md");
check(existsSync(reportPath), "prefreeze RESULTS.md skeleton is missing");
if (existsSync(reportPath)) {
  const report = readFileSync(reportPath, "utf8");
  check(report.includes("registered-live-result-unavailable") && report.includes("not evidence"), "prefreeze report does not honestly report unavailable/non-evidence");
}

for (const name of ["PRE-REGISTRATION.md", "FROZEN.sha256"]) {
  check(!existsSync(join(HERE, name)), `${name} exists before the freeze boundary`);
}
const pilotFiles = walkFiles(join(HERE, "pilot"));
const exactPilotArtifactNames = new Set(["mock-consults.json", "SHA256SUMS", ...PILOT_PINNED_ARTIFACTS]);
const forbiddenPilot = PHASE === "plumbing"
  ? pilotFiles.filter((name) => name !== "mock-consults.json")
  : pilotFiles.filter((name) => !exactPilotArtifactNames.has(name));
check(forbiddenPilot.length === 0, `unexpected pilot artifacts present in ${PHASE} phase: ${forbiddenPilot.join(", ")}`);
if (PHASE === "plumbing") {
  check(pilotFiles.length === 1 && pilotFiles[0] === "mock-consults.json", "plumbing phase keeps the old pilot-artifact prohibition exactly: only mock-consults.json may exist");
}
const summaryPath = join(HERE, "pilot/operational-summary.json");
const pilotRowArtifacts = pilotFiles.filter((name) => /^pilot-live-(qwen15|llama1b)\/rows\.jsonl$/.test(name));
if ((PHASE === "pilot" || PHASE === "freeze-preparation") && pilotRowArtifacts.length > 0) {
  check(existsSync(summaryPath), "pilot rows exist without pilot/operational-summary.json; the operational summary is the only numeric product");
  for (const name of pilotRowArtifacts) validatePilotRowsOpaqueShape(join(HERE, "pilot", name));
}
if ((PHASE === "pilot" || PHASE === "freeze-preparation") && existsSync(summaryPath)) validateOperationalSummary(summaryPath);
if (PHASE === "freeze-preparation") {
  const draftPath = join(HERE, "DRAFT-PRE-REGISTRATION.md");
  const draftFrozenPath = join(HERE, "FROZEN.draft.sha256");
  check(existsSync(draftPath), "freeze-preparation phase requires DRAFT-PRE-REGISTRATION.md");
  check(existsSync(draftFrozenPath), "freeze-preparation phase requires FROZEN.draft.sha256");
  check(existsSync(summaryPath), "freeze-preparation phase requires a pilot operational summary");
  if (existsSync(draftPath)) {
    const draft = readFileSync(draftPath, "utf8");
    check(draft.includes("DRAFT — unfrozen — not evidence — not authorization"), "draft pre-registration lacks its exact unfrozen/non-evidence status");
    check(!draft.includes("ARTIFACT-MISSING"), "freeze-preparation draft still contains artifact-missing placeholders");
    check(draft.includes("Exact stop and cap semantics") && draft.includes("Provenance-blocked invalidation") && draft.includes("Contentless speech limitation"), "freeze-preparation draft lacks required cap/provenance/contentless-speech sections");
    check(draft.includes("engine-committed `message_sent` and `reply_sent` events created during measured pulses; scenario-seed prior events are excluded") && draft.includes("Raw provider completions and uncommitted parse attempts are neither the numerator nor the denominator"), "freeze-preparation draft does not state the exact committed-event contentless-speech measurement");
  }
  if (existsSync(draftFrozenPath)) {
    const lines = readFileSync(draftFrozenPath, "utf8").split("\n").filter((line) => line.trim());
    check(lines.length > 100, "FROZEN.draft.sha256 is implausibly small for the expanded dependency closure");
    check(lines.every((line) => /^[0-9a-f]{64}  \S+$/.test(line)), "FROZEN.draft.sha256 has malformed lines");
    check(lines.some((line) => line.endsWith("  experiments/decision-gate/replication/DRAFT-PRE-REGISTRATION.md")), "FROZEN.draft.sha256 does not pin the draft pre-registration");
    check(lines.some((line) => line.endsWith("  experiments/decision-gate/replication/pilot/operational-summary.json")), "FROZEN.draft.sha256 does not pin the operational summary");
    check(!lines.some((line) => line.endsWith("  experiments/decision-gate/replication/FROZEN.draft.sha256") || line.endsWith("  experiments/decision-gate/replication/FROZEN.sha256")), "draft freeze closure must not pin itself or the final freeze manifest");
  }
  if (existsSync(summaryPath)) {
    try {
      const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
      check(["qwen15", "llama1b"].every((model) => summary.models?.[model]?.valid === true && summary.models?.[model]?.rows?.completed === 7), "freeze preparation requires exactly valid complete operational summaries for qwen15 and llama1b");
    } catch {
      problems.push("freeze-preparation operational summary is not parseable for validity checks");
    }
  }
} else {
  check(!existsSync(join(HERE, "FROZEN.draft.sha256")), "FROZEN.draft.sha256 exists before the freeze-preparation phase");
}
const resultFiles = walkFiles(join(HERE, "results"));
const forbiddenResults = resultFiles.filter((name) => /^(rows|calls|analysis)-.*\.jsonl?$/.test(name) || name === "SHA256SUMS" || /^runtime/.test(name) || /^live-/.test(name));
check(forbiddenResults.length === 0, `outcome/freeze artifacts present in results/: ${forbiddenResults.join(", ")}`);

if (problems.length > 0) {
  console.error(`[replication-prefreeze] FAIL — ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`[replication-prefreeze] PASS — phase ${PHASE}: deterministic plumbing regenerates, non-evidence metadata is explicit, and the artifact boundary holds.`);
