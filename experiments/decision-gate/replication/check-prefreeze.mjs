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

const HERE = dirname(fileURLToPath(import.meta.url));
const problems = [];
const check = (condition, message) => { if (!condition) problems.push(message); };
const jsonText = (value) => JSON.stringify(value, null, 1) + "\n";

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

for (const file of ["analyze-replication.mjs", "report-replication.mjs", "check-replication.mjs", "run-replication.mjs", "power-replication.mjs", "mock-consult-census.mjs", "registered-inputs.mjs"]) {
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
const pilotFiles = existsSync(join(HERE, "pilot")) ? readdirSync(join(HERE, "pilot")) : [];
const forbiddenPilot = pilotFiles.filter((name) => name !== "mock-consults.json");
check(forbiddenPilot.length === 0, `unexpected pilot artifacts present prefreeze: ${forbiddenPilot.join(", ")}`);
const resultFiles = existsSync(join(HERE, "results")) ? readdirSync(join(HERE, "results")) : [];
const forbiddenResults = resultFiles.filter((name) => /^(rows|calls|analysis)-.*\.jsonl?$/.test(name) || name === "SHA256SUMS" || /^runtime/.test(name) || /^live-/.test(name));
check(forbiddenResults.length === 0, `outcome/freeze artifacts present in results/: ${forbiddenResults.join(", ")}`);

if (problems.length > 0) {
  console.error(`[replication-prefreeze] FAIL — ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log("[replication-prefreeze] PASS — deterministic plumbing regenerates, non-evidence metadata is explicit, and no outcome/freeze artifacts exist.");
