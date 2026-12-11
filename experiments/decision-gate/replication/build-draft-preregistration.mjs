#!/usr/bin/env node
/**
 * Generates DRAFT-PRE-REGISTRATION.md only. The output is explicitly unfrozen
 * and not evidence; this script refuses the frozen filename. Every numeric
 * value is read programmatically from a named artifact or rendered as an
 * artifact-missing placeholder.
 */
import { createHash } from "node:crypto";

import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectExecution } from "./direct-entry.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";
import { powerDocument } from "./power-replication.mjs";
import { computeConfirmatoryCaps } from "./compute-confirmatory-caps.mjs";
import { CONFIRMATORY_SCIENTIFIC_BUDGET_MULTIPLIER, MEASUREMENT_HOST_SHAPE, PILOT_ARTIFACT_CLASS, PILOT_MAX_CALLS_PER_ROW, PILOT_MAX_IN_ROW_OVERRUN_SECONDS, PILOT_MODEL_ORDER, PILOT_PER_CALL_TIMEOUT_MS, PILOT_ROWS_PER_MODEL, PILOT_STRUCTURAL_CALL_CAP_PER_MODEL } from "./pilot-operational.mjs";
import { readControlledRegularFile, readControlledUtf8, writeExclusiveControlledFile } from "./evidence-kernel.mjs";
import { parseStrictJson } from "../../measurement-runtime/strict-json.mjs";
import { validateSealedPilotQuarantine } from "./pilot-evidence-validation.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const sha256File = (path) => createHash("sha256").update(readControlledRegularFile(dirname(path), basename(path))).digest("hex");
const pin = (rel) => ({ path: rel, sha256: sha256File(join(ROOT, rel)) });

function readOperationalSummary(path) {
  if (!path) return null;
  const summary = parseStrictJson(readControlledUtf8(dirname(path), basename(path), { rejectHardLinks: true }), { label: "operational summary input" });
  if (summary.artifactClass !== PILOT_ARTIFACT_CLASS || summary.outcomeDataRead !== false || summary.analysisPermitted !== false) {
    throw new Error("operational summary is missing its exact nonconfirmatory/no-analysis markers");
  }
  const banned = new Set(["holderSpeech", "speakerSpeech", "holdPass", "failed", "eventTypes", "perScene", "families", "pHolm", "completion", "messages", "visibleContent", "privateMotiveSummary"]);
  const scan = (value) => {
    if (!value || typeof value !== "object") return false;
    return Object.entries(value).some(([key, child]) => banned.has(key) || scan(child));
  };
  if (scan(summary)) throw new Error("operational summary carries a prohibited outcome/content field");
  return summary;
}

function confirmatoryCapPlan(summary) {
  if (!summary) return null;
  const caps = computeConfirmatoryCaps(summary);
  if (!caps.valid) throw new Error(`operational summary cannot support draft cap generation: ${caps.problems.join("; ")}`);
  return caps;
}

function scientificBudgetEstimate(capPlan, modelKey) {
  const value = capPlan?.models?.[modelKey]?.scientificBudgetCpuSeconds;
  return Number.isFinite(value) ? value : "ARTIFACT-MISSING";
}

export function draftPreregistration({ operationalSummary = null, operationalSummaryPath = null, generatedAt = "GENERATED-AT-BUILD-TIME" }) {
  const framePin = pin("experiments/decision-gate/replication/results/frame.json");
  const planPin = pin("experiments/decision-gate/replication/plan-replication.json");
  const powerPin = pin("experiments/decision-gate/replication/results/power.json");
  const modelsPin = pin("scripts/repro/models.json");
  const buildLockPin = pin("experiments/measurement-runtime/requirements-build.lock");
  const liveLockPin = pin("experiments/measurement-runtime/requirements-live.lock");
  const power = powerDocument();
  const operationalSummarySha256 = operationalSummaryPath ? sha256File(operationalSummaryPath) : null;
  const capPlan = confirmatoryCapPlan(operationalSummary);
  const summaryState = operationalSummary ? "present-validated-operational-schema" : "ARTIFACT-MISSING";
  const budgetLines = PILOT_MODEL_ORDER.map((model) => `- \`${model}\`: scientific budget placeholder \`${scientificBudgetEstimate(capPlan, model)}\` CPU-seconds, derived only from \`${operationalSummaryPath ?? "operational-summary.json"}\` when present; otherwise unresolved.`);

  return `# Experiment 5 replication — draft pre-registration

**DRAFT — unfrozen — not evidence — not authorization.** Generated at \`${generatedAt}\` by \`build-draft-preregistration.mjs\`. This file must not be renamed to \`PRE-REGISTRATION.md\`, tagged, or treated as freeze proof before maintainer review and explicit owner authorization.

## Artifact-bound generation inputs

| artifact | sha256 |
|---|---|
| \`${framePin.path}\` | \`${framePin.sha256}\` |
| \`${planPin.path}\` | \`${planPin.sha256}\` |
| \`${powerPin.path}\` | \`${powerPin.sha256}\` |
| \`${modelsPin.path}\` | \`${modelsPin.sha256}\` |
| \`${buildLockPin.path}\` | \`${buildLockPin.sha256}\` |
| \`${liveLockPin.path}\` | \`${liveLockPin.sha256}\` |
| pilot operational summary | ${operationalSummaryPath ? `\`${operationalSummaryPath}\` sha256 \`${operationalSummarySha256}\`` : "ARTIFACT-MISSING"} |

## Estimand and frame

The unit is one scene-cell row in the registered census frame. The confirmatory frame contains ${REGISTERED_FRAME.frameCells} cells after exactly excluding pilot cell \`${REGISTERED_FRAME.pilotCellExcluded}\`. The pilot cell is outside the confirmatory frame and is never analysed as a contrast. The estimand compares registered arm behavior over those scene-cells under the registered replicate design, separately within each registered model.

## Arms and replicates

The arms are exactly: ${REGISTERED_PLAN.arms.map((arm) => `\`${arm}\``).join(", ")}. Registered replicate counts are ${Object.entries(REGISTERED_PLAN.replicates).map(([arm, reps]) => `\`${arm}\`: ${reps.length}`).join("; ")}. The planned full design is ${REGISTERED_FRAME.frameCells * REGISTERED_PLAN.arms.reduce((sum, arm) => sum + REGISTERED_PLAN.replicates[arm].length, 0)} rows per model.

## Outcomes, manipulation checks, families, and reading rule

The primary outcome is \`holderSpeech\`; secondary outcomes are \`holdPass\` and \`speakerSpeech\`; manipulation fields are \`holderCalls\` and \`speakerCalls\`. Families and directional questions are machine-read from \`${planPin.path}\`. Holm adjustment is within each registered family. A claim is read only from exactly complete, schema-valid, measurement-bound rows; partial rows always produce \`registered-live-result-unavailable\`.

## Power artifact

The power artifact is planning arithmetic only, marked \`${power.artifactStatus}\`. Its deterministic byte serialization is governed by \`power-replication.mjs\`; it is not a pilot or outcome artifact.

## Models, licenses, and runtime

The two registered models and exact artifact pins are machine-read from \`${modelsPin.path}\`: \`qwen15\` then \`llama1b\` in the pilot order. The license strings are artifact fields, not owner acceptance. Llama license review/acceptance remains an owner responsibility before fetch or execution. Python runtime construction uses the hash-locked files named above with \`--require-hashes\` and the build lock's no-isolation procedure. The historical un-hashed requirements file is not confirmatory runtime setup evidence.

## Host shape and serialization

One host; one server process at a time; ${MEASUREMENT_HOST_SHAPE.threads} llama.cpp inference thread; \`nice -n ${MEASUREMENT_HOST_SHAPE.nice}\`; \`--n-ctx ${MEASUREMENT_HOST_SHAPE.nCtx}\`; \`--contexts ${MEASUREMENT_HOST_SHAPE.contexts}\`; loopback only; no paid endpoint; no concurrent models. Server rows are opened before calls, every completion carries exactly six measurement-binding fields, close requires exact accepted-call count, and row commit follows close acceptance.

## Exact stop and cap semantics

Pilot structural caps are exactly ${PILOT_ROWS_PER_MODEL} rows per model and ${PILOT_STRUCTURAL_CALL_CAP_PER_MODEL} accepted provider calls per model. The per-call timeout is ${PILOT_PER_CALL_TIMEOUT_MS} milliseconds. Maximum structural in-row overrun at one thread is ${PILOT_MAX_CALLS_PER_ROW} calls times ${PILOT_PER_CALL_TIMEOUT_MS / 1000} seconds, or ${PILOT_MAX_IN_ROW_OVERRUN_SECONDS} seconds; this arithmetic is explicit and is not a guarantee that a row-start threshold cannot be exceeded.

The pilot scientific row-start budget and hard host cap are operational settings recorded in the pilot measurement config. Reaching the scientific budget stops new rows and leaves the pilot incomplete; hitting the hard host CPU cap invalidates that model's pilot. A wall-clock watchdog, if used, is host protection only and invalidates rather than truncates evidence.

Confirmatory budget placeholders:

${budgetLines.join("\n")}

For a valid pilot, the confirmatory scientific budget for each model is exactly ${CONFIRMATORY_SCIENTIFIC_BUDGET_MULTIPLIER} times the sum of pilot per-arm server CPU costs scaled by ${REGISTERED_FRAME.frameCells} cells and the registered replicate-count ratio. Unless stronger in-call enforcement is registered, the row-start threshold is \`max(0, budget - ${PILOT_MAX_IN_ROW_OVERRUN_SECONDS})\`. Completed-call totals may exceed a row-start threshold by in-row overrun; this draft does not pretend otherwise. A separate hard host cap may be higher, and hitting it invalidates the model. A model without the complete ${REGISTERED_FRAME.frameCells * REGISTERED_PLAN.arms.reduce((sum, arm) => sum + REGISTERED_PLAN.replicates[arm].length, 0)}-row design has no confirmatory analysis.

## Validity bars and yoked manipulation check

The engine validity bar is strict majority hold-pass over engine runs. The yoked-random arm is valid only when its holder and speaker consult counts exactly match the paired engine row for every scene and replicate. A mismatch is reported as failed validity machinery, never repaired.

## Contentless speech limitation

The operational pilot counts engine-committed \`message_sent\` and \`reply_sent\` events created during measured pulses; scenario-seed prior events are excluded. Its contentless-speech operational rate is exactly the number of those measured-pulse committed events whose committed event payload has an absent or zero-length \`content\` member, divided by all measured-pulse committed events of those two types. Raw provider completions and uncommitted parse attempts are neither the numerator nor the denominator. Counting is done in memory before the run artifact is discarded; payload text is not retained in rows or the operational summary. This operational rate is not a behavioral outcome, does not identify intent or meaning, and is not a confirmatory contrast.

## Provenance-blocked invalidation

Any \`persona_provenance_blocked\` event or fallback motive beginning \`Persona provenance blocked\` invalidates the entire pilot attempt as setup evidence before row commit. No substitution, silent retry, behavioral interpretation, or aggregation is permitted.

## Known prefreeze inputs and fixed limits

Pilot operational summary state: \`${summaryState}\`. The pilot is nonconfirmatory setup evidence only. Peak force, external timestamping, independent reviewer attestation, human outcome labels, owner authorization, and freeze proof are absent unless separately documented through the governed path. No outcome rows may be opened or summarised before freeze proof. Public model artifact availability is neither licence acceptance nor owner authorization.

## Freeze boundary

This draft becomes a candidate freeze input only after maintainer review. The freeze commit, pushed annotated tag, and required issue comment are the proof boundary; a local draft or local checksum file is not proof.
`;
}

function main(argv) {
  let out = null;
  let summary = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = resolve(argv[++i]);
    else if (argv[i] === "--operational-summary") summary = resolve(argv[++i]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!out || !summary) throw new Error("usage: build-draft-preregistration.mjs --out DRAFT-PRE-REGISTRATION.md --operational-summary operational-summary.json");
  if (out.endsWith("PRE-REGISTRATION.md") && !out.endsWith("DRAFT-PRE-REGISTRATION.md")) throw new Error("refusing to write the frozen filename; output must be DRAFT-PRE-REGISTRATION.md or another clearly unfrozen draft path");
  const sealed = validateSealedPilotQuarantine(dirname(summary), { repoRoot: ROOT });
  if (!sealed.ok) throw new Error(`sealed pilot evidence validation failed with ${sealed.problems.length} structural problem(s); refusing draft generation`);
  const parsed = readOperationalSummary(summary);
  const text = draftPreregistration({ operationalSummary: parsed, operationalSummaryPath: summary, generatedAt: new Date().toISOString() });
  writeExclusiveControlledFile(dirname(out), basename(out), text);
  console.error("draft pre-registration written; it is unfrozen and not evidence");
}

if (isDirectExecution(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
