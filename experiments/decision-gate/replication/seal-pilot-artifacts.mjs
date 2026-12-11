#!/usr/bin/env node
/**
 * Dedicated typed transfer from pilot scratch into repository quarantine.
 * Machinery only: sealing proves byte custody of this transfer, not that the
 * original pilot was sanctioned or truthful. No glob copying and no overwrite.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDirectExecution } from "./direct-entry.mjs";
import {
  readControlledRegularFile,
  validateExactNamespace,
  writeExclusiveControlledFile,
} from "./evidence-kernel.mjs";
import {
  PILOT_MODEL_DIRS,
  PILOT_SCRATCH_FILES,
  validatePilotScratch,
} from "./pilot-evidence-validation.mjs";

export function sealPilotArtifacts({ scratchDir, pilotDir }) {
  const scratch = validatePilotScratch(scratchDir);
  if (!scratch.ok) throw new Error(`scratch validation failed with ${scratch.problems.length} structural problem(s); transfer refused`);
  const destination = validateExactNamespace(pilotDir, {
    files: ["mock-consults.json"],
    directories: [],
    rejectHardLinks: true,
    label: "pre-seal pilot quarantine namespace",
  });
  if (!destination.ok) throw new Error(`destination quarantine is not in exact plumbing state: ${destination.problems.length} structural problem(s)`);
  for (const dir of PILOT_MODEL_DIRS) mkdirSync(join(pilotDir, dir), { recursive: false });
  for (const rel of PILOT_SCRATCH_FILES) {
    const bytes = readControlledRegularFile(scratchDir, rel, { rejectHardLinks: true });
    writeExclusiveControlledFile(pilotDir, rel, bytes);
  }
  return PILOT_SCRATCH_FILES.length;
}

if (isDirectExecution(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const scratchIndex = args.indexOf("--scratch");
    const pilotIndex = args.indexOf("--pilot-dir");
    if (scratchIndex < 0 || pilotIndex < 0 || !args[scratchIndex + 1] || !args[pilotIndex + 1]) {
      throw new Error("usage: seal-pilot-artifacts.mjs --scratch <scratch-root> --pilot-dir experiments/decision-gate/replication/pilot");
    }
    const count = sealPilotArtifacts({ scratchDir: resolve(args[scratchIndex + 1]), pilotDir: resolve(args[pilotIndex + 1]) });
    console.error(`sealed ${count} exact pilot scratch artifacts; sealing is custody transfer, not execution provenance`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
