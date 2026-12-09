#!/usr/bin/env node
/** Renders experiment-5 RESULTS.md. Before rows exist it is an explicit prefreeze unavailable report. */
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const results = join(HERE, "results");

export function renderReport() {
  const rowFiles = existsSync(results) ? readdirSync(results).filter((f) => /^rows-.+\.jsonl$/.test(f)).sort() : [];
  const lines = [
    "# Experiment 5 decision-hold replication",
    "",
    `Status: prefreeze harness. ${REGISTERED_FRAME.frameCells} census cells are registered in draft form after excluding pilot cell \`${REGISTERED_FRAME.pilotCellExcluded}\`; no live rows, freeze tag, issue comment, or confirmatory result exists in this branch.`,
    "",
    "The first sentence of any future model section must be its validity status. No outcome is reported here because no experiment-5 row exists.",
    "",
    "## Registered draft design",
    "",
    `- Cells: ${REGISTERED_FRAME.frameCells} (3 recipes × 5 holders × 4 ordered speakers, census after pilot exclusion).`,
    `- Planned rows per model: ${REGISTERED_PLAN.plannedRowsPerModel}.`,
    "- Arms: engine; always-act; coin-act; always-act-blind; always-act-state-blind; yoked-random; never-act.",
    "- Primary metric: holderSpeech. Unit: scene, averaging registered replicates.",
    "- P5 is read only after the yoked-random holder/speaker consult counts exactly equal the engine row in every scene.",
    "",
    "## Current artifact boundary",
    "",
    "- `pilot/mock-consults.json` contains engine consult counts under the deterministic mock only. It is not an outcome analysis.",
    "- `results/power.json` is a prefreeze power draft using that census and experiment-4 per-consult rates.",
    "- Live pilot cost and contentless-speech measurements are unavailable; the freeze cannot honestly proceed without them.",
  ];
  if (rowFiles.length === 0) lines.push("", "Model results: registered-live-result-unavailable (no rows files).");
  else for (const f of rowFiles) {
    const analysisPath = join(results, f.replace(/^rows-/, "analysis-").replace(/\.jsonl$/, ".json"));
    const analysis = existsSync(analysisPath) ? JSON.parse(readFileSync(analysisPath, "utf8")) : null;
    lines.push("", `## ${f.replace(/^rows-/, "").replace(/\.jsonl$/, "")}`, "", `Status: ${analysis?.status ?? "analysis missing"}.`);
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = join(HERE, "RESULTS.md");
  const text = renderReport();
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("experiments/decision-gate/replication/RESULTS.md is stale; run report-replication.mjs");
      process.exit(1);
    }
    console.log("replication RESULTS.md is current");
  } else {
    writeFileSync(out, text);
    console.log(`wrote ${out}`);
  }
}
