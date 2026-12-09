#!/usr/bin/env node
/** Prefreeze h2h integrity checks: input fixture currency, scaffold presence, no fabricated outcomes. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = process.cwd();
const dir = join(ROOT, "experiments/related-work-h2h");
const fail = (msg) => {
  console.error(`check:h2h failed: ${msg}`);
  process.exit(1);
};

for (const rel of [
  "PRE-REGISTRATION-DRAFT.md",
  "plan-h2h.json",
  "arms-h2h.mjs",
  "analyze-h2h.mjs",
  "report-h2h.mjs",
  "fixtures/mask-requests.json",
  "sotopia/requirements.txt",
  "sotopia/masks.py",
  "sotopia/test_masks.py",
  "autogen/requirements.txt",
  "autogen/selector_sidecar.py",
]) if (!existsSync(join(dir, rel))) fail(`${rel} is missing`);

const regen = spawnSync(process.execPath, [join(dir, "write-mask-requests.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" });
if (regen.status !== 0) fail(`mask request currency check failed: ${regen.stderr.trim()}`);
const req = JSON.parse(readFileSync(join(dir, "fixtures/mask-requests.json"), "utf8"));
if (req.requests.length !== 59) fail(`mask request count ${req.requests.length}, expected 59`);
if (new Set(req.requests.map((r) => `${r.scene}|${r.rep}`)).size !== req.requests.length) fail("duplicate mask request keys");
if (existsSync(join(dir, "fixtures/sotopia-masks.json"))) fail("sotopia-masks.json is present before the pinned external fixture run; remove it rather than trusting unverified provenance");
if (existsSync(join(dir, "PRE-REGISTRATION.md"))) fail("final PRE-REGISTRATION.md exists; this branch may carry only the draft");
if (readdirSync(join(dir, "results")).some((n) => n.startsWith("rows-"))) fail("live outcome rows are present in a prefreeze branch");
if (!readFileSync(join(dir, "PRE-REGISTRATION-DRAFT.md"), "utf8").includes("NOT FROZEN")) fail("draft registration lacks NOT FROZEN label");
const plan = JSON.parse(readFileSync(join(dir, "plan-h2h.json"), "utf8"));
if (plan.outcomeRowsPresent !== false) fail("plan claims outcome rows in prefreeze state");
console.log("h2h prefreeze scaffold checks passed (59 mask requests; no external fixture, freeze, or outcome rows)");
