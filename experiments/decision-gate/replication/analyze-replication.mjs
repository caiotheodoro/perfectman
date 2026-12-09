#!/usr/bin/env node
/** Experiment-5 analysis. The scene is the unit; incomplete designs are not confirmatory evidence. */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, signFlipP, holm } from "../analyze.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

const cellById = new Map(REGISTERED_FRAME.cells.map((c) => [c.id, c]));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const keyOf = (r) => `${r.scene}|${r.arm}|${r.rep}`;

export function parseRowsJsonl(text) {
  return text.split("\n").filter((line) => line.trim()).map((line, i) => {
    try {
      return JSON.parse(line);
    } catch (err) {
      throw new Error(`rows jsonl line ${i + 1} does not parse: ${err.message}`);
    }
  });
}

export function rawRowProblems(rows) {
  const problems = [];
  const allowedArms = new Set(Object.keys(REGISTERED_PLAN.replicates));
  const scenes = new Set(REGISTERED_FRAME.cells.map((c) => c.id));
  for (const [i, r] of rows.entries()) {
    for (const k of ["scene", "arm", "rep", "holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass"]) {
      if (r[k] === undefined) problems.push(`row ${i + 1} missing ${k}`);
    }
    if (!scenes.has(r.scene)) problems.push(`row ${i + 1} scene ${r.scene} is outside the registered frame`);
    if (!allowedArms.has(r.arm)) problems.push(`row ${i + 1} arm ${r.arm} is not registered`);
    else if (!(REGISTERED_PLAN.replicates[r.arm] ?? []).includes(r.rep)) problems.push(`row ${i + 1} ${r.scene}/${r.arm}/rep ${r.rep} is outside the registered replicate set`);
    for (const k of ["holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass"]) {
      if (r[k] !== undefined && (!Number.isFinite(r[k]) || r[k] < 0)) problems.push(`row ${i + 1} ${k} is not a non-negative finite number`);
    }
  }
  const seen = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  for (const [k, n] of seen) if (n > 1) problems.push(`duplicated row for ${k}`);
  return problems;
}

export function designComplete(rows, plan = REGISTERED_PLAN) {
  const have = new Set(rows.map(keyOf));
  const missing = [];
  for (const cell of REGISTERED_FRAME.cells) {
    for (const [arm, reps] of Object.entries(plan.replicates)) {
      for (const rep of reps) if (!have.has(`${cell.id}|${arm}|${rep}`)) missing.push(`${cell.id}|${arm}|${rep}`);
    }
  }
  return { complete: missing.length === 0, missing, planned: REGISTERED_FRAME.cells.length * Object.values(plan.replicates).reduce((a, reps) => a + reps.length, 0), present: have.size };
}

export function contrast(rows, { arm, reference, metric, hypothesis }) {
  const scenes = [...cellById.keys()].sort();
  const value = (s, a) => mean(rows.filter((r) => r.scene === s && r.arm === a).map((r) => r[metric]));
  const diffs = scenes.map((s) => value(s, arm) - value(s, reference));
  const byHolder = new Map();
  scenes.forEach((s, i) => {
    const h = cellById.get(s).holder;
    if (!byHolder.has(h)) byHolder.set(h, []);
    byHolder.get(h).push(diffs[i]);
  });
  const { p, exact } = signFlipP(diffs);
  return {
    ...(hypothesis ? { hypothesis } : {}),
    arm,
    reference,
    metric,
    scenes: scenes.length,
    difference: mean(diffs),
    ci95: bootstrapCI(diffs),
    p,
    pExact: exact,
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    scenesTied: diffs.filter((d) => d === 0).length,
    holderClusterSensitivity: [...byHolder.values()].map((xs) => mean(xs)),
  };
}

export function analyzeReplication(rows) {
  const problems = rawRowProblems(rows);
  if (problems.length > 0) return { status: "invalid-rows", problems };
  const design = designComplete(rows, REGISTERED_PLAN);
  if (!design.complete) return { status: "registered-live-result-unavailable", design };
  const families = {};
  for (const [name, list] of Object.entries(REGISTERED_PLAN.families)) {
    const cs = list.map((c) => contrast(rows, c));
    holm(cs.map((c) => c.p)).forEach((ph, i) => Object.assign(cs[i], { pHolm: ph, separated: ph < 0.05 && (cs[i].ci95[0] > 0 || cs[i].ci95[1] < 0) }));
    families[name] = cs;
  }
  const engine = rows.filter((r) => r.arm === "engine");
  const validity = {
    engineHoldPass: engine.filter((r) => r.holdPass === 1).length,
    engineRuns: engine.length,
    holderSilentRuns: engine.filter((r) => r.holderSpeech === 0).length,
    speakerSpokeRuns: engine.filter((r) => r.speakerSpeech > 0).length,
  };
  validity.barMet = validity.engineHoldPass * 2 > validity.engineRuns;
  const yokedExact = families.manipulation
    .filter((c) => c.arm === "yoked-random")
    .every((c) => c.scenesHigher === 0 && c.scenesLower === 0);
  return { status: "complete", families, validity, yokedExact };
}

export function readRows(path) {
  return parseRowsJsonl(readFileSync(path, "utf8"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const rowsPath = process.argv[process.argv.indexOf("--rows") + 1];
  const outPath = process.argv[process.argv.indexOf("--out") + 1];
  if (!rowsPath || !outPath) {
    console.error("usage: analyze-replication.mjs --rows rows-model.jsonl --out analysis-model.json");
    process.exit(2);
  }
  writeFileSync(outPath, `${JSON.stringify(analyzeReplication(readRows(rowsPath)), null, 1)}\n`);
}
