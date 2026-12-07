/** Byte-pinned registered inputs for experiment 6. Loading this module fails closed on substitution. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const manifestUrl = new URL("registered-hashes.json", import.meta.url);
const manifest = JSON.parse(readFileSync(fileURLToPath(manifestUrl), "utf8"));
const readPinned = (name) => {
  const spec = manifest[name];
  if (!spec) throw new Error(`registered-hashes.json lacks ${name}`);
  const bytes = readFileSync(fileURLToPath(new URL(spec.file, manifestUrl)));
  const actual = sha256(bytes);
  if (actual !== spec.sha256) throw new Error(`registered ${name} pin mismatch: expected sha256 ${spec.sha256}, got ${actual}; refusing experiment-6 analysis/reporting`);
  return { spec, bytes };
};
const deepFreeze = (x) => {
  if (x && typeof x === "object") {
    for (const v of Object.values(x)) deepFreeze(v);
    Object.freeze(x);
  }
  return x;
};

const selection = readPinned("selection");
const plan = readPinned("plan");
const assignment = readPinned("assignment");
export const REGISTERED_SELECTION_BYTES = selection.bytes;
export const REGISTERED_PLAN_BYTES = plan.bytes;
export const REGISTERED_ASSIGNMENT_BYTES = assignment.bytes;
export const REGISTERED_SELECTION = deepFreeze(JSON.parse(selection.bytes.toString("utf8")));
export const REGISTERED_PLAN = deepFreeze(JSON.parse(plan.bytes.toString("utf8")));
export const REGISTERED_ASSIGNMENT = deepFreeze(JSON.parse(assignment.bytes.toString("utf8")));
export const REGISTERED_SCENE_IDS = Object.freeze(REGISTERED_SELECTION.selectedScenes.map((s) => s.id).sort());
export const REGISTERED_INPUT_PROVENANCE = deepFreeze({
  selection: { path: "experiments/decision-gate/replication-v2/results/selection.json", sha256: selection.spec.sha256, seed: REGISTERED_SELECTION.seed, sceneIds: [...REGISTERED_SCENE_IDS] },
  plan: { path: "experiments/decision-gate/replication-v2/plan-live.json", sha256: plan.spec.sha256 },
  assignment: { path: "experiments/decision-gate/replication-v2/results/joint-assignment.json", sha256: assignment.spec.sha256, seed: REGISTERED_ASSIGNMENT.seed, referenceRowsSha256: REGISTERED_ASSIGNMENT.referenceRowsSha256 },
});

export function assertRegisteredFileBytes(kind, path) {
  const pinned = kind === "selection" ? selection : kind === "plan" ? plan : kind === "assignment" ? assignment : null;
  if (!pinned) throw new Error(`unknown registered input kind ${kind}`);
  const actualBytes = readFileSync(path);
  const actual = sha256(actualBytes);
  if (actualBytes.length !== pinned.bytes.length || Buffer.compare(actualBytes, pinned.bytes) !== 0) {
    const err = new Error(`supplied ${kind} is not byte-identical to the pinned registered ${kind}: supplied sha256 ${actual}, pinned sha256 ${pinned.spec.sha256}`);
    err.actualSha256 = actual;
    err.expectedSha256 = pinned.spec.sha256;
    throw err;
  }
  return pinned.spec.sha256;
}
