/** Registered input pins for the experiment-5 replication prefreeze build. */
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readControlledRegularFile, readControlledUtf8 } from "./evidence-kernel.mjs";
import { parseStrictJson } from "../../measurement-runtime/strict-json.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const readJson = (rel) => parseStrictJson(readControlledUtf8(HERE, rel), { label: rel });
export const sha256Text = (text) => createHash("sha256").update(text).digest("hex");
export const sha256File = (path) => createHash("sha256").update(readControlledRegularFile(dirname(path), path.split("/").at(-1))).digest("hex");

export const REGISTERED_FRAME = readJson("results/frame.json");
export const REGISTERED_PLAN = readJson("plan-replication.json");
export const REGISTERED_INPUT_PROVENANCE = {
  frame: { path: "experiments/decision-gate/replication/results/frame.json", sha256: sha256File(join(HERE, "results/frame.json")) },
  plan: { path: "experiments/decision-gate/replication/plan-replication.json", sha256: sha256File(join(HERE, "plan-replication.json")) },
  status: "prefreeze-inputs-not-frozen",
  note: "These pins identify deterministic prefreeze inputs. They are not a freeze proof and not outcome evidence.",
};
