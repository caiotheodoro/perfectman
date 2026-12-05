#!/usr/bin/env node
/**
 * Paired analysis of experiment-4 rows. Protocol: PRE-REGISTRATION.md in this folder.
 *
 * The confirmatory unit is the sampled scene. For each contrast the per-scene value is the mean over
 * that scene's complete replicates (the registered design uses replicate 0 only), the estimate is the
 * mean paired difference, the interval is the percentile bootstrap over scenes and the p-value is the
 * two-sided exact sign-flip test over scenes; these are the functions of ../analyze.mjs, unchanged.
 * Holm is applied within each family. "separated" means Holm p < 0.05 and an interval excluding zero.
 *
 * Because the 15 scenes revisit each of five holders in three recipes, every contrast also carries a
 * descriptive holder-cluster sensitivity: scene differences are averaged within holder, then the same
 * interval/test is computed over the five holders. It is not part of the confirmatory decision.
 *
 * Usage: node experiments/decision-gate/sampled/analyze-sampled.mjs --rows rows.jsonl --plan plan-live.json --out result.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";

export const SAMPLED_METRICS = {
  holderSpeech: (r) => r.holderSpeech,
  speakerSpeech: (r) => r.speakerSpeech,
  holdPass: (r) => r.holdPass,
  holderSilent: (r) => (r.holderSpeech === 0 ? 1 : 0),
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  calls: (r) => r.calls,
  fallbacks: (r) => r.fallbacks,
  providerSilence: (r) => r.providerSilence,
};

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function completeReplicates(rows, arms) {
  const scenes = [...new Set(rows.map((r) => r.scene))];
  const have = new Set(rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`));
  const reps = [...new Set(rows.map((r) => r.rep))].sort((a, b) => a - b);
  return reps.filter((rep) => scenes.every((s) => arms.every((a) => have.has(`${a}|${s}|${rep}`))));
}

function sceneValues(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push({ value: SAMPLED_METRICS[metric](r), holder: r.holder });
  }
  return new Map([...by].map(([k, v]) => [k, { value: mean(v.map((x) => x.value)), holder: v[0].holder }]));
}

export function contrast(rows, { arm, reference, metric }) {
  const a = sceneValues(rows, arm, metric);
  const b = sceneValues(rows, reference, metric);
  const scenes = [...a.keys()].filter((s) => b.has(s)).sort();
  const diffs = scenes.map((s) => a.get(s).value - b.get(s).value);
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);

  const byHolder = new Map();
  scenes.forEach((s, i) => {
    const h = a.get(s).holder;
    if (!byHolder.has(h)) byHolder.set(h, []);
    byHolder.get(h).push(diffs[i]);
  });
  const holderDiffs = [...byHolder.values()].map(mean);
  const [clusterLo, clusterHi] = bootstrapCI(holderDiffs);
  const clusterP = signFlipP(holderDiffs);

  return {
    arm,
    reference,
    metric,
    scenes: scenes.length,
    armMean: mean(scenes.map((s) => a.get(s).value)),
    referenceMean: mean(scenes.map((s) => b.get(s).value)),
    difference: mean(diffs),
    ci95: [lo, hi],
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    scenesTied: diffs.filter((d) => d === 0).length,
    perScene: Object.fromEntries(scenes.map((s, i) => [s, diffs[i]])),
    p,
    pExact: exact,
    holderClusterSensitivity: {
      holders: byHolder.size,
      difference: mean(holderDiffs),
      ci95: [clusterLo, clusterHi],
      p: clusterP.p,
      pExact: clusterP.exact,
      perHolder: Object.fromEntries([...byHolder.entries()].map(([h, v]) => [h, mean(v)])),
    },
  };
}

export function armSummary(rows) {
  const by = {};
  for (const r of rows) {
    const a = (by[r.arm] ??= { runs: 0, holdPass: 0, holderSilentRuns: 0, holderSpeech: 0, holderCalls: 0, speakerSpeech: 0, speakerCalls: 0, calls: 0, fallbacks: 0, providerAnswers: 0, providerSilence: 0 });
    a.runs++;
    a.holdPass += r.holdPass;
    a.holderSilentRuns += r.holderSpeech === 0 ? 1 : 0;
    for (const k of ["holderSpeech", "holderCalls", "speakerSpeech", "speakerCalls", "calls", "fallbacks", "providerAnswers", "providerSilence"]) a[k] += r[k];
  }
  return by;
}

export function orderBalance(rows) {
  const by = {};
  for (const r of rows) (by[r.arm] ??= []).push(r.armPosition);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { meanPosition: mean(v), first: v.filter((x) => x === 0).length, runs: v.length }]));
}

export function analyzeSampled(allRows, plan) {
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
      console.error("usage: analyze-sampled.mjs --rows rows.jsonl --plan plan.json --out result.json");
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const rows = readFileSync(arg("--rows"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const plan = JSON.parse(readFileSync(arg("--plan"), "utf8"));
  const result = analyzeSampled(rows, plan);
  writeFileSync(arg("--out"), JSON.stringify(result, null, 1) + "\n");
  console.log(`complete replicates ${result.completeReplicates.join(",") || "none"}; rows used ${result.rowsUsed}, left out ${result.rowsLeftOut}`);
  for (const [name, list] of Object.entries(result.families)) {
    for (const r of list) {
      console.log(`[${name}] ${r.arm} - ${r.reference}  ${r.metric}: ${r.difference.toFixed(4)} [${r.ci95[0].toFixed(4)}, ${r.ci95[1].toFixed(4)}]  p=${r.p.toPrecision(3)} holm=${r.pHolm.toPrecision(3)}  scenes=${r.scenes} (+${r.scenesHigher}/-${r.scenesLower}/0${r.scenesTied}) ${r.separated ? "SEPARATED" : "not separated"}`);
    }
  }
}
