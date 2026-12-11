#!/usr/bin/env node
/**
 * Creates pilot/SHA256SUMS exactly once for the registered quarantined pilot
 * inventory. This is machinery only: pins authenticate local bytes at creation
 * time and never prove sanctioned execution or external freeze provenance.
 * Validation precedes hashing; no prompt, completion, row payload, or outcome
 * bytes are printed or summarized.
 */
import { resolve } from "node:path";
import { isDirectExecution } from "./direct-entry.mjs";
import {
  sha256ControlledRegularFile,
  validateExactNamespace,
  writeExclusiveControlledFile,
} from "./evidence-kernel.mjs";
import { PILOT_MODEL_CHILD_FILES, PILOT_MODEL_DIRS, PILOT_MODEL_KEYS, validatePilotPayloads } from "./pilot-evidence-validation.mjs";

export const PILOT_PINNED_ARTIFACTS = Object.freeze([
  "operational-summary.json",
  ...PILOT_MODEL_KEYS.flatMap((model) => PILOT_MODEL_CHILD_FILES(model).map((name) => `pilot-live-${model}/${name}`)),
]);

function validatePrePinNamespace(pilotDir) {
  const files = ["mock-consults.json", "operational-summary.json", ...PILOT_PINNED_ARTIFACTS.filter((rel) => rel !== "operational-summary.json")];
  const namespace = validateExactNamespace(pilotDir, {
    files,
    directories: [...PILOT_MODEL_DIRS],
    rejectHardLinks: true,
    label: "pre-pin pilot namespace",
  });
  if (!namespace.ok) throw new Error(`cannot pin invalid pilot namespace: ${namespace.problems.length} structural problem(s)`);
}

export function pinPilotArtifacts(pilotDir) {
  validatePrePinNamespace(pilotDir);
  const payloadValidation = validatePilotPayloads(pilotDir);
  if (!payloadValidation.ok) throw new Error(`cannot pin invalid pilot evidence: ${payloadValidation.problems.length} structural problem(s)`);
  // Validate first, hash second, write last. The pin writer never repairs an
  // existing or partial manifest and never overwrites one.
  const lines = PILOT_PINNED_ARTIFACTS.map((rel) => `${sha256ControlledRegularFile(pilotDir, rel, { rejectHardLinks: true })}  ${rel}`);
  writeExclusiveControlledFile(pilotDir, "SHA256SUMS", lines.join("\n") + "\n");
  return lines.length;
}

if (isDirectExecution(import.meta.url)) {
  try {
    const index = process.argv.indexOf("--pilot-dir");
    if (index < 0 || !process.argv[index + 1]) throw new Error("usage: pin-pilot-artifacts.mjs --pilot-dir experiments/decision-gate/replication/pilot");
    const count = pinPilotArtifacts(resolve(process.argv[index + 1]));
    console.error(`pilot artifact pins written for ${count} exact opaque artifacts; local pins are not execution provenance`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
