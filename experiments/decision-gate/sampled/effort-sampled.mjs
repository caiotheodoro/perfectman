#!/usr/bin/env node
/**
 * Effort and validity record of experiment 4, from rows and server call logs. Observed numbers only.
 *
 * Usage:
 *   node experiments/decision-gate/sampled/effort-sampled.mjs --dir <directory> [--write]
 * The directory is the live output directory while a run is in progress, or results/ after the raw
 * files are copied for the report. With --write it writes effort.json and live-validity.json there.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const dir = resolve(argv[argv.indexOf("--dir") + 1] ?? ".");
const write = argv.includes("--write");
const readJsonl = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const sum = (xs, f) => xs.reduce((a, x) => a + (f(x) ?? 0), 0);
const isoSeconds = (s) => Date.parse(s) / 1000;

const files = readdirSync(dir);
const rowFiles = files.filter((f) => /^rows-.*\.jsonl$/.test(f)).sort();
const callFiles = files.filter((f) => /^calls-.*\.jsonl$/.test(f)).sort();
const modelOf = (f) => f.replace(/^(rows|calls)-/, "").replace(/\.jsonl$/, "");
const parts = [];
const validityModels = {};
let allRows = [];
let allCalls = [];

for (const model of [...new Set([...rowFiles.map(modelOf), ...callFiles.map(modelOf)])].sort()) {
  const rows = readJsonl(join(dir, `rows-${model}.jsonl`));
  const calls = readJsonl(join(dir, `calls-${model}.jsonl`));
  allRows = allRows.concat(rows);
  allCalls = allCalls.concat(calls.map((c) => ({ ...c, fileModel: model })));
  parts.push({
    model,
    runs: rows.length,
    completions: calls.length,
    promptTokens: sum(calls, (c) => c.usage?.prompt_tokens),
    completionTokens: sum(calls, (c) => c.usage?.completion_tokens),
    modelCpuSeconds: sum(calls, (c) => c.cpu_s),
    modelWallSecondsSummedOverServers: sum(calls, (c) => c.wall_s),
    harnessCpuSeconds: sum(rows, (r) => r.harnessCpuSeconds),
  });

  let linked = 0;
  const byArm = {};
  for (const row of rows) {
    const lo = isoSeconds(row.startedAt);
    const hi = isoSeconds(row.finishedAt);
    const mine = calls.filter((c) => c.ts >= lo && c.ts <= hi);
    linked += mine.length;
    const a = (byArm[row.arm] ??= { rows: 0, completions: 0, inhibitionLeakStrings: 0, dynamicStateLeakStrings: 0 });
    a.rows++;
    a.completions += mine.length;
    for (const c of mine) {
      const text = c.request.messages.map((m) => m.content ?? "").join("\n");
      if (/What is holding you back|^- Inhibition:/m.test(text)) a.inhibitionLeakStrings++;
      if (/^- Urge:|^- Motivation \(|^- \[Memory/m.test(text)) a.dynamicStateLeakStrings++;
    }
  }

  const seen = new Map();
  let repeated = 0;
  let different = 0;
  for (const c of calls) {
    const key = JSON.stringify(c.request);
    if (seen.has(key)) {
      repeated++;
      if (seen.get(key) !== c.completion) different++;
    } else seen.set(key, c.completion);
  }
  let unparseable = 0;
  let noContent = 0;
  let noOp = 0;
  let speechIntent = 0;
  for (const c of calls) {
    let o;
    try {
      o = JSON.parse(c.completion);
    } catch {
      unparseable++;
      continue;
    }
    if (o.intentType === "no_op") noOp++;
    if (o.intentType === "send_message" || o.intentType === "reply" || o.intentType === "reply_to_message") {
      speechIntent++;
      if (!(typeof o.visibleContent === "string" && o.visibleContent.trim())) noContent++;
    }
  }
  const walls = calls.map((c) => c.wall_s).sort((a, b) => a - b);
  const loads = calls.map((c) => c.loadavg_1m).sort((a, b) => a - b);
  validityModels[model] = {
    rows: rows.length,
    completeRows: rows.filter((r) => r.arm && r.scene && r.rep === 0).length,
    completions: calls.length,
    completionsLinkedToRows: linked,
    byArm,
    longestCallSeconds: walls.length ? walls[walls.length - 1] : 0,
    callsOver300s: walls.filter((w) => w > 300).length,
    callsOver900s: walls.filter((w) => w > 900).length,
    repeatedRequests: repeated,
    repeatedWithDifferentCompletion: different,
    speechIntent,
    speechIntentWithoutContent: noContent,
    unparseable,
    noOp,
    loadMedian: loads.length ? loads[Math.floor(loads.length / 2)] : null,
    loadMax: loads.length ? loads[loads.length - 1] : null,
  };
}

const effort = { gpuSeconds: 0, usd: 0, humanLabels: 0, observedNotEstimated: true, parts };
const validity = { models: validityModels };
if (write) {
  writeFileSync(join(dir, "effort.json"), JSON.stringify(effort, null, 1) + "\n");
  writeFileSync(join(dir, "live-validity.json"), JSON.stringify(validity, null, 1) + "\n");
}
console.log(JSON.stringify({ effort, validity }, null, 1));
