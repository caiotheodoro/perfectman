#!/usr/bin/env node
/** Render plan-status harness report. It is not evidence of language-model behavior. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function render(root = process.cwd()) {
  const path = join(root, "experiments/plan-status/results/mock-validation.json");
  const doc = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  const lines = [
    "# Plan-status measurement — PRE-FREEZE",
    "",
    "No `prereg-plan-status` tag exists and no language-model rows exist on this branch.",
    "The only committed validation is a mock-only comparison of original scenes with their clean-room recasts.",
    "",
    "| scene pair | changed mock pass states |",
    "|---|---|",
  ];
  for (const row of doc?.rows ?? []) lines.push(`| ${row.sourceId} -> ${row.recastId} | ${row.changedPassingSignals} |`);
  lines.push("", "Blocked before measurement: live pilot, final owner-approved pre-registration, annotated freeze tag, authorized model inference, rows and analysis.");
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = join(process.cwd(), "experiments/plan-status/RESULTS.md");
  const text = render();
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("experiments/plan-status/RESULTS.md is stale; run report-plan-status.mjs");
      process.exit(1);
    }
    console.log("experiments/plan-status/RESULTS.md is current");
  } else {
    writeFileSync(out, text);
    console.log(`${out} written`);
  }
}
