#!/usr/bin/env node
/**
 * The only sanctioned programmatic reader of experiment-5 pilot rows/calls.
 * It emits operational metadata only and never emits prompts, completions,
 * speech text, motives, event-type distributions, outcomes, or contrasts.
 */
import { basename, dirname, resolve } from "node:path";
import { isDirectExecution } from "./direct-entry.mjs";
import { PILOT_ARTIFACT_CLASS } from "./pilot-operational.mjs";
import { PILOT_MODEL_CHILD_FILES, validateClosedPilotRows } from "./pilot-evidence-validation.mjs";
import { readControlledUtf8, validateExactNamespace, writeExclusiveControlledFile } from "./evidence-kernel.mjs";

function readJson(dir, problems, label, filename) {
  try {
    return JSON.parse(readControlledUtf8(dir, filename, { rejectHardLinks: true }));
  } catch {
    problems.push(`${label}: unreadable JSON artifact`);
    return null;
  }
}

import { summarizePilotOperational } from "./pilot-operational-summary-core.mjs";
export { summarizePilotOperational };
function readJsonlControlled(dir, filename, label, problems) {
  try {
    return parseStrictOperationalJsonl(readControlledUtf8(dir, filename, { rejectHardLinks: true }), label, problems);
  } catch {
    problems.push(`${label}: unreadable controlled artifact`);
    return [];
  }
}

function parseStrictOperationalJsonl(text, label, problems) {
  const records = [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) {
      problems.push(`${label}:${index + 1}: blank JSONL record`);
      continue;
    }
    try {
      records.push(JSON.parse(line));
    } catch {
      problems.push(`${label}:${index + 1}: malformed JSONL record`);
    }
  }
  return records;
}

function parseCli(argv) {
  const models = [];
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") {
      const [key, dir] = String(argv[++i] ?? "").split("=");
      if (!key || !dir) throw new Error("--model must be key=directory");
      models.push({ key, dir: resolve(dir) });
    } else if (argv[i] === "--out") out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (models.length === 0 || !out) throw new Error("usage: summarize-pilot-operational.mjs --model qwen15=<pilot-live-qwen15-dir> [--model llama1b=<dir>] --out operational-summary.json");
  return { models, out };
}

async function main(argv) {
  const { models, out } = parseCli(argv);
  const summaries = {};
  for (const { key, dir } of models) {
    const parseProblems = [];
    const namespace = validateExactNamespace(dir, {
      files: [...PILOT_MODEL_CHILD_FILES(key)],
      directories: [],
      rejectHardLinks: true,
      label: `${key} pilot model input namespace`,
    });
    if (!namespace.ok) {
      parseProblems.push(...namespace.problems.map((problem) => `${key}: namespace: ${problem}`));
    }
    const rows = readJsonlControlled(dir, "rows.jsonl", `${key}/rows`, parseProblems);
    const calls = readJsonlControlled(dir, `calls-${key}.jsonl`, `${key}/calls`, parseProblems);
    const sessions = readJsonlControlled(dir, `sessions-${key}.jsonl`, `${key}/sessions`, parseProblems);
    const envelope = readJson(dir, parseProblems, `${key}/envelope`, "live-envelope.json");
    parseProblems.push(...validateClosedPilotRows(rows, key));
    summaries[key] = summarizePilotOperational({ modelKey: key, envelope, rows, calls, sessions, parseProblems });
  }
  const document = {
    schemaVersion: 1,
    artifactClass: PILOT_ARTIFACT_CLASS,
    outcomeDataRead: false,
    analysisPermitted: false,
    models: summaries,
  };
  writeExclusiveControlledFile(dirname(out), basename(out), JSON.stringify(document, null, 1) + "\n");
  const invalid = Object.values(summaries).filter((summary) => !summary.valid).length;
  console.error(`operational pilot summary written: ${models.length - invalid}/${models.length} model artifact sets structurally valid`);
  if (invalid > 0) process.exitCode = 1;
}

if (isDirectExecution(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`operational summary error class: ${error instanceof Error ? error.constructor.name : "UnknownError"}`);
    process.exit(2);
  });
}
