#!/usr/bin/env node
/** Render the h2h report. In this branch there is no freeze and no outcome table. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function render(root = process.cwd()) {
  const dir = join(root, "experiments/related-work-h2h");
  const analyses = ["qwen15", "llama1b"].filter((m) => existsSync(join(dir, `results/analysis-${m}.json`)));
  const lines = [
    "# Related-work head-to-head — PRE-FREEZE",
    "",
    "No `prereg-h2h` tag exists, no external comparator fixture was executed, and no live outcome rows exist on this branch.",
    "This file is a harness report, not evidence that the engine beats SOTOPIA or AutoGen.",
    "",
    "| comparator | model | result |",
    "|---|---|---|",
  ];
  if (!analyses.length) {
    for (const comparator of ["sotopia-round-robin", "sotopia-random", "autogen-selector"]) lines.push(`| ${comparator} | — | blocked before freeze; no registered result |`);
  } else {
    for (const model of analyses) {
      const a = JSON.parse(readFileSync(join(dir, `results/analysis-${model}.json`), "utf8"));
      for (const c of a.families?.primary ?? []) lines.push(`| ${c.arm} | ${model} | difference ${c.difference}, CI ${JSON.stringify(c.ci95)}, Holm p ${c.pHolm} |`);
    }
  }
  lines.push("", "Prefreeze blockers: pinned SOTOPIA fixture generation, pinned AutoGen sidecar installation check, live pilot, final pre-registration, annotated tag and owner-visible hash posting.");
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = join(process.cwd(), "experiments/related-work-h2h/RESULTS.md");
  const text = render();
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("experiments/related-work-h2h/RESULTS.md is stale; run report-h2h.mjs");
      process.exit(1);
    }
    console.log("experiments/related-work-h2h/RESULTS.md is current");
  } else {
    writeFileSync(out, text);
    console.log(`${out} written`);
  }
}
