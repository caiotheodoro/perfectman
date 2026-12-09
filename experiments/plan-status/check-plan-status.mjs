#!/usr/bin/env node
/** Prefreeze plan-status integrity checks. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const dir = join(ROOT, "experiments/plan-status");
const fail = (msg) => {
  console.error(`check:plan-status failed: ${msg}`);
  process.exit(1);
};
for (const rel of ["PRE-REGISTRATION-DRAFT.md", "validate-recast-mock.mjs", "results/mock-validation.json"]) {
  if (!existsSync(join(dir, rel))) fail(`${rel} is missing`);
}
if (existsSync(join(dir, "PRE-REGISTRATION.md"))) fail("final PRE-REGISTRATION.md exists; only the draft is allowed before owner freeze");
if (readdirSync(join(dir, "results")).some((n) => n.startsWith("rows-"))) fail("language-model outcome rows are present in a prefreeze branch");
if (!readFileSync(join(dir, "PRE-REGISTRATION-DRAFT.md"), "utf8").includes("NOT FROZEN")) fail("draft registration lacks NOT FROZEN label");
const r = spawnSync(process.execPath, [join(dir, "validate-recast-mock.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" });
if (r.status !== 0) fail(r.stderr.trim() || r.stdout.trim());
console.log("plan-status prefreeze checks passed (mock-only validation; no freeze or live rows)");
