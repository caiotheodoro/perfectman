/**
 * Pinned registered inputs for experiment 4's confirmatory analysis.
 *
 * These constants are enforcement pins, not a re-registration: the selection and plan files are
 * frozen protocol artifacts. Loading this module fails closed if either committed file does not hash
 * to the value fixed here. The hashes also let analysis artifacts and reports bind a result to the
 * exact registered population and contrast plan rather than to a caller-supplied lookalike.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REGISTERED_SELECTION_PATH = "experiments/decision-gate/sampled/results/selection.json";
export const REGISTERED_PLAN_PATH = "experiments/decision-gate/sampled/plan-live.json";
export const REGISTERED_SELECTION_SHA256 = "bfcc0063ca3a2f78a64f8225bf651dbc2b92859eb51de8aad4d45c995181b861";
export const REGISTERED_PLAN_SHA256 = "5a32ef02d80a8ae4bfa61bb74f31dd6473785c024ca14c91b06d0182770a702b";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readPinned = (url, expected, label) => {
  const bytes = readFileSync(fileURLToPath(url));
  const actual = sha256(bytes);
  if (actual !== expected) {
    throw new Error(`registered ${label} pin mismatch: expected sha256 ${expected}, got ${actual}; refusing confirmatory analysis/reporting`);
  }
  return bytes;
};

export const REGISTERED_SELECTION_BYTES = readPinned(new URL("results/selection.json", import.meta.url), REGISTERED_SELECTION_SHA256, "selection");
export const REGISTERED_PLAN_BYTES = readPinned(new URL("plan-live.json", import.meta.url), REGISTERED_PLAN_SHA256, "plan");
const deepFreeze = (x) => {
  if (x && typeof x === "object") {
    for (const v of Object.values(x)) deepFreeze(v);
    Object.freeze(x);
  }
  return x;
};
export const REGISTERED_SELECTION = deepFreeze(JSON.parse(REGISTERED_SELECTION_BYTES.toString("utf8")));
export const REGISTERED_PLAN = deepFreeze(JSON.parse(REGISTERED_PLAN_BYTES.toString("utf8")));
export const REGISTERED_SCENE_IDS = Object.freeze(REGISTERED_SELECTION.selectedScenes.map((s) => s.id).sort());

export const REGISTERED_INPUT_PROVENANCE = Object.freeze({
  selection: Object.freeze({
    path: REGISTERED_SELECTION_PATH,
    sha256: REGISTERED_SELECTION_SHA256,
    seed: REGISTERED_SELECTION.seed,
    sceneIds: Object.freeze([...REGISTERED_SCENE_IDS]),
  }),
  plan: Object.freeze({
    path: REGISTERED_PLAN_PATH,
    sha256: REGISTERED_PLAN_SHA256,
  }),
});

/**
 * Validate a CLI-supplied provenance assertion. The accepted bytes are exactly the committed frozen
 * file's bytes; a semantically similar or reformatted file is not the registered input. Returns the
 * pinned hash on success and throws with both hashes on mismatch.
 */
export function assertRegisteredFileBytes(kind, path) {
  const canonical = kind === "selection" ? REGISTERED_SELECTION_BYTES : kind === "plan" ? REGISTERED_PLAN_BYTES : null;
  const expected = kind === "selection" ? REGISTERED_SELECTION_SHA256 : kind === "plan" ? REGISTERED_PLAN_SHA256 : null;
  if (!canonical) throw new Error(`unknown registered input kind ${kind}`);
  const actualBytes = readFileSync(path);
  const actual = sha256(actualBytes);
  if (actualBytes.length !== canonical.length || Buffer.compare(actualBytes, canonical) !== 0) {
    const err = new Error(`supplied ${kind} is not byte-identical to the pinned registered ${kind}: supplied sha256 ${actual}, pinned sha256 ${expected}`);
    err.actualSha256 = actual;
    err.expectedSha256 = expected;
    throw err;
  }
  return expected;
}
