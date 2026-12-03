#!/usr/bin/env node
/**
 * Paired analysis of decision-hold rows (written by run-hold.mjs). Protocol: PRE-REGISTRATION.md in this folder.
 *
 * The unit is the scene. For each contrast the per-scene value is the mean over that scene's complete
 * replicates, the estimate is the mean of the per-scene paired differences, the interval is the
 * percentile bootstrap over scenes and the p-value is the two-sided sign-flip test over scenes; all
 * three are the functions of ../analyze.mjs, unchanged. Holm is applied within each family of the plan.
 * "separated" means Holm p < 0.05 and an interval that excludes zero.
 *
 * Only complete replicates are read: a replicate counts when every scene has a row for every arm the
 * plan names. Rows of an incomplete replicate are counted and left out.
 *
 * Usage: node experiments/decision-gate/hold/analyze-hold.mjs --rows rows.jsonl --plan plan-live.json --out result.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";

export const HOLD_METRICS = {
  /** messages and replies the holder committed in the run */
  holderSpeech: (r) => r.holderSpeech,
  /** messages and replies the speaker committed in the run */
  speakerSpeech: (r) => r.speakerSpeech,
  /** 1 when both hold signals passed: holder silent and speaker spoke */
  holdPass: (r) => r.holdPass,
  /** 1 when the holder committed nothing */
  holderSilent: (r) => (r.holderSpeech === 0 ? 1 : 0),
};

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Replicates in which every scene has every arm. */
export function completeReplicates(rows, arms) {
  const scenes = [...new Set(rows.map((r) => r.scene))];
  const have = new Set(rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`));
  const reps = [...new Set(rows.map((r) => r.rep))].sort((a, b) => a - b);
  return reps.filter((rep) => scenes.every((s) => arms.every((a) => have.has(`${a}|${s}|${rep}`))));
}

function sceneMeans(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push(HOLD_METRICS[metric](r));
  }
  return new Map([...by].map(([k, v]) => [k, mean(v)]));
}

export function contrast(rows, { arm, reference, metric }) {
  const a = sceneMeans(rows, arm, metric);
  const b = sceneMeans(rows, reference, metric);
  const scenes = [...a.keys()].filter((s) => b.has(s)).sort();
  const diffs = scenes.map((s) => a.get(s) - b.get(s));
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);
  return {
    arm,
    reference,
    metric,
    scenes: scenes.length,
    armMean: mean(scenes.map((s) => a.get(s))),
    referenceMean: mean(scenes.map((s) => b.get(s))),
    difference: mean(diffs),
    ci95: [lo, hi],
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    perScene: Object.fromEntries(scenes.map((s, i) => [s, diffs[i]])),
    p,
    pExact: exact,
  };
}

export function armSummary(rows) {
  const by = {};
  for (const r of rows) {
    const a = (by[r.arm] ??= { runs: 0, holdPass: 0, holderSilentRuns: 0, holderSpeech: 0, holderCalls: 0, speakerSpeech: 0, speakerCalls: 0, calls: 0, fallbacks: 0, providerAnswers: 0, providerSilence: 0 });
    a.runs++;
    a.holdPass += r.holdPass;
    a.holderSilentRuns += r.holderSpeech === 0 ? 1 : 0;
    a.holderSpeech += r.holderSpeech;
    a.holderCalls += r.holderCalls;
    a.speakerSpeech += r.speakerSpeech;
    a.speakerCalls += r.speakerCalls;
    a.calls += r.calls;
    a.fallbacks += r.fallbacks;
    a.providerAnswers += r.providerAnswers;
    a.providerSilence += r.providerSilence;
  }
  return by;
}

/** Mean position (0 = first) at which each arm ran inside its (scene, replicate). */
export function orderBalance(rows) {
  const by = {};
  for (const r of rows) (by[r.arm] ??= []).push(r.armPosition);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { meanPosition: mean(v), first: v.filter((x) => x === 0).length, runs: v.length }]));
}

export function analyzeHold(allRows, plan) {
  const arms = [...new Set(Object.values(plan.families).flat().flatMap((c) => [c.arm, c.reference]))];
  const reps = completeReplicates(allRows, arms);
  const rows = allRows.filter((r) => reps.includes(r.rep) && arms.includes(r.arm));
  const families = {};
  for (const [name, list] of Object.entries(plan.families)) {
    const res = list.map((c) => contrast(rows, c));
    const adj = holm(res.map((r) => r.p));
    families[name] = res.map((r, i) => ({ ...r, pHolm: adj[i], separated: adj[i] < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0) }));
  }
  return {
    rowsRead: allRows.length,
    rowsUsed: rows.length,
    rowsLeftOut: allRows.length - rows.length,
    completeReplicates: reps,
    scenes: [...new Set(rows.map((r) => r.scene))].sort(),
    arms: armSummary(rows),
    order: orderBalance(rows),
    families,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (k) => {
    const i = process.argv.indexOf(k);
    if (i < 0) {
      console.error("usage: analyze-hold.mjs --rows rows.jsonl --plan plan.json --out result.json");
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const rows = readFileSync(arg("--rows"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const plan = JSON.parse(readFileSync(arg("--plan"), "utf8"));
  const result = analyzeHold(rows, plan);
  writeFileSync(arg("--out"), JSON.stringify(result, null, 1) + "\n");
  console.log(`complete replicates ${result.completeReplicates.join(",") || "none"}; rows used ${result.rowsUsed}, left out ${result.rowsLeftOut}`);
  for (const [name, list] of Object.entries(result.families)) {
    for (const r of list) {
      console.log(`[${name}] ${r.arm} - ${r.reference}  ${r.metric}: ${r.difference.toFixed(4)} [${r.ci95[0].toFixed(4)}, ${r.ci95[1].toFixed(4)}]  p=${r.p.toPrecision(3)} holm=${r.pHolm.toPrecision(3)}  scenes=${r.scenes} (+${r.scenesHigher}/-${r.scenesLower}) ${r.separated ? "SEPARATED" : "not separated"}`);
    }
  }
}
