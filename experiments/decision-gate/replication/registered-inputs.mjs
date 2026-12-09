import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REGISTERED_FRAME = JSON.parse(readFileSync(join(HERE, "results/frame.json"), "utf8"));
export const REGISTERED_PLAN = JSON.parse(readFileSync(join(HERE, "plan-replication.json"), "utf8"));
