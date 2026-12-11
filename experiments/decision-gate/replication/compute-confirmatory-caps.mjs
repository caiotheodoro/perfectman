#!/usr/bin/env node
/**
 * Computes confirmatory CPU-cap inputs from the operational pilot summary.
 * This is cap-planning arithmetic only; it never reads or emits outcomes.
 */
import { basename, dirname, resolve } from "node:path";
import { isDirectExecution } from "./direct-entry.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import {
  CONFIRMATORY_SCIENTIFIC_BUDGET_MULTIPLIER,
  PILOT_ARTIFACT_CLASS,
  PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
  PILOT_ROWS_PER_MODEL,
} from "./pilot-operational.mjs";
import { readControlledUtf8, writeExclusiveControlledFile } from "./evidence-kernel.mjs";
import { parseStrictJson } from "../../measurement-runtime/strict-json.mjs";
import { validateSealedPilotQuarantine } from "./pilot-evidence-validation.mjs";

export function computeConfirmatoryCaps(summary) {
  if (summary?.artifactClass !== PILOT_ARTIFACT_CLASS || summary.outcomeDataRead !== false || summary.analysisPermitted !== false) {
    throw new Error("operational summary lacks exact nonconfirmatory/no-analysis markers");
  }
  const problems = [];
  const models = {};
  for (const [modelKey, model] of Object.entries(summary.models ?? {})) {
    const modelProblems = [];
    if (model.valid !== true) modelProblems.push("pilot model artifact set is not structurally valid");
    if (model.rows?.completed !== PILOT_ROWS_PER_MODEL) modelProblems.push("pilot model rows are incomplete");
    if (model.setupFailures?.provenanceBlockedCount !== 0) modelProblems.push("pilot provenance-blocked count is nonzero");
    const perArm = {};
    for (const arm of REGISTERED_PLAN.arms) {
      const pilotCost = model.costExtrapolationInputs?.perArmCostInputs?.[arm]?.serverCpuSeconds;
      if (!Number.isFinite(pilotCost) || pilotCost < 0) {
        modelProblems.push(`missing valid pilot server CPU cost for arm ${arm}`);
        continue;
      }
      const replicateRatio = REGISTERED_PLAN.replicates[arm].length;
      const scaled = pilotCost * REGISTERED_FRAME.frameCells * replicateRatio;
      perArm[arm] = { pilotServerCpuSeconds: pilotCost, replicateRatio, scaledConfirmatoryServerCpuSeconds: scaled };
    }
    const estimated = Object.values(perArm).reduce((sum, arm) => sum + arm.scaledConfirmatoryServerCpuSeconds, 0);
    const scientificBudget = CONFIRMATORY_SCIENTIFIC_BUDGET_MULTIPLIER * estimated;
    const rowStartThreshold = Math.max(0, scientificBudget - PILOT_MAX_IN_ROW_OVERRUN_SECONDS);
    const hardHostCap = scientificBudget + PILOT_MAX_IN_ROW_OVERRUN_SECONDS;
    models[modelKey] = {
      valid: modelProblems.length === 0,
      problems: modelProblems,
      perArm,
      estimatedConfirmatoryServerCpuSeconds: estimated,
      scientificBudgetCpuSeconds: scientificBudget,
      scientificBudgetSemantics: "exactly twice the pilot-extrapolated complete-design server CPU cost; row-start checks use rowStartThresholdCpuSeconds and do not pretend completed-call CPU cannot overrun within a row",
      rowStartThresholdCpuSeconds: rowStartThreshold,
      rowStartThresholdSemantics: `max(0, scientificBudgetCpuSeconds - ${PILOT_MAX_IN_ROW_OVERRUN_SECONDS}) because one row can contain up to six calls of 900 seconds at one thread`,
      hardHostCpuCapSeconds: hardHostCap,
      hardHostCapSemantics: "host protection only; hitting it invalidates that model rather than truncating evidence",
      maxInRowOverrunSecondsAtOneThread: PILOT_MAX_IN_ROW_OVERRUN_SECONDS,
    };
    if (modelProblems.length > 0) problems.push(`${modelKey}: ${modelProblems.length} problem(s)`);
  }
  return {
    schemaVersion: 1,
    artifactClass: "prefreeze_confirmatory_cap_planning_non_evidence",
    outcomeDataRead: false,
    analysisPermitted: false,
    source: "pilot operational summary only",
    valid: problems.length === 0,
    problems,
    confirmatoryFrameCells: REGISTERED_FRAME.frameCells,
    plannedRowsPerModel: REGISTERED_FRAME.frameCells * REGISTERED_PLAN.arms.reduce((sum, arm) => sum + REGISTERED_PLAN.replicates[arm].length, 0),
    structuralRowsPerModel: REGISTERED_FRAME.frameCells * REGISTERED_PLAN.arms.reduce((sum, arm) => sum + REGISTERED_PLAN.replicates[arm].length, 0),
    structuralAcceptedProviderCallsPerModel: REGISTERED_FRAME.frameCells * REGISTERED_PLAN.arms.reduce((sum, arm) => sum + REGISTERED_PLAN.replicates[arm].length, 0) * 6,
    models,
  };
}

function main(argv) {
  let input = null;
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--operational-summary") input = resolve(argv[++i]);
    else if (argv[i] === "--out") out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!input || !out) throw new Error("usage: compute-confirmatory-caps.mjs --operational-summary operational-summary.json --out confirmatory-caps.json");
  const sealed = validateSealedPilotQuarantine(dirname(input));
  if (!sealed.ok) throw new Error(`sealed pilot evidence validation failed with ${sealed.problems.length} structural problem(s); refusing cap arithmetic`);
  const result = computeConfirmatoryCaps(parseStrictJson(readControlledUtf8(dirname(input), basename(input), { rejectHardLinks: true }), { label: "operational summary input" }));
  if (!result.valid) {
    console.error("confirmatory cap planning not written: input validation failed; canonical output creation is forbidden");
    process.exitCode = 1;
    return;
  }
  writeExclusiveControlledFile(dirname(out), basename(out), JSON.stringify(result, null, 1) + "\n");
  console.error("confirmatory cap planning written: valid");
}

if (isDirectExecution(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
