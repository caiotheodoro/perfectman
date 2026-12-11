#!/usr/bin/env node
/** Generated experiment-5 report. Prefreeze form: unavailable is a first-class honest result state. */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectExecution } from "./direct-entry.mjs";
import { classifyPath, compareUtf8Bytes, readControlledUtf8, walkEvidenceTree } from "./evidence-kernel.mjs";
import { parseStrictJson } from "../../measurement-runtime/strict-json.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(HERE, "results");
const OUT = join(HERE, "RESULTS.md");
const controlledFileExists = (root, rel) => {
  const type = classifyPath(join(root, rel));
  if (type === "absent") return false;
  if (type !== "regular-file") throw new Error(`boundary violation: expected regular file is ${type}: ${rel}`);
  return true;
};

const readJsonIf = (root, rel) => {
  if (!controlledFileExists(root, rel)) return null;
  return parseStrictJson(readControlledUtf8(root, rel, { rejectHardLinks: true }), { label: rel });
};

function controlledInventoryFiles(root) {
  const type = classifyPath(root);
  if (type === "absent") return [];
  if (type !== "directory") throw new Error(`boundary violation: results root is ${type}`);
  const inventory = walkEvidenceTree(root);
  if (inventory.violations.length > 0) {
    const first = inventory.violations[0];
    throw new Error(`boundary violation: results inventory contains ${first.type} at ${first.path}`);
  }
  if (inventory.directories.length > 0) throw new Error(`boundary violation: results inventory contains unexpected directory ${inventory.directories[0]}`);
  const files = inventory.files.sort(compareUtf8Bytes);
  if (files.some((rel) => rel.includes("/"))) throw new Error("boundary violation: results inventory contains nested evidence");
  return files;
}

function fmt(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "unavailable";
  return String(value);
}

function completeAnalysisSections(file, analysis) {
  const lines = [
    "",
    `## Confirmatory analysis — \`${file}\``,
    "",
    "Validity is read before any contrast. This section is generated only when the analyzer has already accepted exactly the complete registered design; partial or malformed inputs never reach it.",
    "",
    "### Validity first",
    "",
    "| check | value |",
    "|---|---:|",
    `| engine hold-pass runs | ${analysis.validity.engineHoldPass}/${analysis.validity.engineRuns} |`,
    `| engine strict-majority bar met | ${analysis.validity.barMet ? "yes" : "no"} |`,
    `| yoked consult-count exactness | ${analysis.yokedExact ? "exact" : "not exact"} |`,
    `| rows used | ${analysis.rowsUsed} |`,
    "",
    "### Family tables",
  ];
  for (const [family, contrasts] of Object.entries(analysis.families ?? {})) {
    lines.push("", `#### ${family}`, "", "| arm | reference | metric | difference | CI95 low | CI95 high | Holm p | separated |", "|---|---|---|---:|---:|---:|---:|---|");
    for (const contrast of contrasts) {
      lines.push(`| ${contrast.arm} | ${contrast.reference} | ${contrast.metric} | ${fmt(contrast.difference)} | ${fmt(contrast.ci95[0])} | ${fmt(contrast.ci95[1])} | ${fmt(contrast.pHolm)} | ${contrast.separated ? "yes" : "no"} |`);
    }
  }
  lines.push(
    "",
    "### Verdict rule",
    "",
    "A family claim is separated only when its generated row in the table above is marked separated and the validity checks remain honestly reported beside it. The renderer does not suppress an invalidity, a yoked mismatch, or an unflattering null. It prints no raw row, prompt, completion, speech text, or per-scene outcome values.",
  );
  return lines;
}

export function renderReplicationReport(io = { resultsDir: RESULTS }) {
  const files = controlledInventoryFiles(io.resultsDir);
  const rowFiles = files.filter((f) => /^rows-.+\.jsonl$/.test(f));
  const analysisFiles = files.filter((f) => /^analysis-.+\.json$/.test(f));
  const frozenExists = controlledFileExists(HERE, "FROZEN.sha256");
  const analyses = analysisFiles.map((file) => [file, readJsonIf(io.resultsDir, file)]);
  const completeAnalyses = analyses.filter(([, analysis]) => analysis?.status === "complete");
  const hasCompleteAnalysis = completeAnalyses.length > 0;
  const lines = [
    hasCompleteAnalysis ? "# Experiment 5 replication — report" : "# Experiment 5 replication — prefreeze report",
    "",
    hasCompleteAnalysis
      ? "**Status: generated confirmatory report. Validity is reported before contrasts; inspect the validity tables before any family claim.**"
      : "**Status: registered-live-result-unavailable. This generated report is prefreeze plumbing, not evidence.**",
    "",
    hasCompleteAnalysis
      ? "This report was generated from analysis artifacts only after the analyzer accepted exactly the complete registered design. It contains no raw rows, prompts, completions, or speech text. Any absent freeze proof or validity failure remains explicit."
      : "No experiment-5 confirmatory row, outcome, contrast verdict, freeze proof, tag, live pilot, or live inference exists at this revision. Nothing in this report is behavioral evidence.",
    "",
    "## Artifact boundary",
    "",
    `- Confirmatory row files present: ${rowFiles.length === 0 ? "none" : rowFiles.map((f) => `\`${f}\``).join(", ")}`,
    `- Analysis files present: ${analysisFiles.length === 0 ? "none" : analysisFiles.map((f) => `\`${f}\``).join(", ")}`,
    `- Freeze manifest: ${frozenExists ? "present" : "absent (expected prefreeze)"}`,
    "",
    "Partial rows, if any ever appear before design completion, are checkpoint artifacts only. This report does not open them, summarise their outcome fields, or turn them into evidence. Only an exactly complete registered design can produce an analysis.",
    "",
    "## Prefreeze inputs",
    "",
    "The deterministic census frame, consult-count mock census, and power arithmetic are explicitly marked plumbing/non-evidence in their own artifacts. The mock census is read only for holder/speaker consult counts; it is never outcome, contrast, validity, or behavioral evidence.",
    "",
    "## Result",
    "",
    hasCompleteAnalysis
      ? "The complete-design generated analyses are reported below. A separated table row is a numerical result, not a deployment or publication recommendation."
      : "The registered live result is unavailable. There are no rows and no confirmatory analysis to report.",
  ];
  if (analysisFiles.length > 0) {
    lines.push("", "## Analysis file statuses", "");
    for (const file of analysisFiles) {
      const analysis = readJsonIf(io.resultsDir, file);
      lines.push(`- \`${file}\`: ${analysis?.status ?? "malformed or unavailable"}`);
    }
    for (const file of analysisFiles) {
      const analysis = readJsonIf(io.resultsDir, file);
      if (analysis?.status === "complete") lines.push(...completeAnalysisSections(file, analysis));
    }
  }
  lines.push("", "Generated by `report-replication.mjs`; do not edit by hand.", "");
  return lines.join("\n");
}

if (isDirectExecution(import.meta.url)) {
  const text = renderReplicationReport();
  if (process.argv.includes("--check")) {
    const current = controlledFileExists(HERE, "RESULTS.md") ? readControlledUtf8(HERE, "RESULTS.md") : null;
    if (current !== text) {
      console.error("experiments/decision-gate/replication/RESULTS.md is stale or missing; run report-replication.mjs");
      process.exit(1);
    }
    console.log("replication report is current");
  } else {
    writeFileSync(OUT, text);
    console.error("replication report written (prefreeze unavailable state)");
  }
}
