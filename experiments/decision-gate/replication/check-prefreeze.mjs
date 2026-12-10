#!/usr/bin/env node
/**
 * Prefreeze plumbing gate for experiment 5. This is not a measurement checker:
 * it validates only deterministic inputs and the absence of outcome/freeze
 * artifacts at the phase-1 boundary.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { frameDocument } from "./select-cells.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const problems = [];
const check = (condition, message) => { if (!condition) problems.push(message); };

const expectedFrame = JSON.stringify(frameDocument(), null, 1) + "\n";
const framePath = join(HERE, "results/frame.json");
check(existsSync(framePath), "results/frame.json is missing");
if (existsSync(framePath)) {
  check(readFileSync(framePath, "utf8") === expectedFrame, "results/frame.json does not byte-match select-cells.mjs output");
}

const plan = JSON.parse(readFileSync(join(HERE, "plan-replication.json"), "utf8"));
const requiredArms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
check(JSON.stringify(plan.arms) === JSON.stringify(requiredArms), "plan arms differ from the registered phase-1 arm list");
for (const arm of requiredArms) check(Array.isArray(plan.replicates?.[arm]), `plan replicates missing for ${arm}`);
const rowsPerScene = requiredArms.reduce((sum, arm) => sum + (plan.replicates?.[arm]?.length ?? 0), 0);
check(rowsPerScene === 17, `plan rows per scene are ${rowsPerScene}, expected 17`);
check(rowsPerScene * frameDocument().frameCells === 1003, "planned full-design row count does not equal 1003 per model");
check(plan.outcomeDataRead === false, "plan must declare outcomeDataRead false");
check(plan.artifactStatus === "prefreeze-design-plumbing-non-evidence", "plan is not marked as prefreeze non-evidence");

const forbiddenExact = ["PRE-REGISTRATION.md", "FROZEN.sha256", "RESULTS.md", "pilot"];
for (const name of forbiddenExact) check(!existsSync(join(HERE, name)), `${name} exists at the phase-1 prefreeze boundary`);
const resultFiles = existsSync(join(HERE, "results")) ? readdirSync(join(HERE, "results")) : [];
const forbiddenResults = resultFiles.filter((name) => /^(rows|calls|analysis)-.*\.jsonl?$/.test(name) || name === "power.json" || name === "SHA256SUMS");
check(forbiddenResults.length === 0, `outcome/freeze artifacts present in results/: ${forbiddenResults.join(", ")}`);

if (problems.length > 0) {
  console.error(`[replication-prefreeze] FAIL — ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log("[replication-prefreeze] PASS — deterministic inputs regenerate and no outcome/freeze artifacts exist.");
