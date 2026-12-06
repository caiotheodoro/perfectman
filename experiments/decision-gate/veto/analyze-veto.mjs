#!/usr/bin/env node
/** Registered experiment-5 analysis. It is all-or-unavailable per model: partial rows never yield causal contrasts. */
import { readFileSync, existsSync } from "node:fs";

const ARMS = ["engine-veto-full", "release-full", "release-inhibition-blind", "release-state-blind"];
const MATERIALITY = 0.5;
const SIGN_THRESHOLD = 21;
const N_CLUSTERS = 30;
const BOOT_DRAWS = 50_000;
const SIGNFLIP_DRAWS = 200_000;

const u32 = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const rng = (seed) => { let a = u32(seed); return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const quantile = (xs, q) => { const a = [...xs].sort((x, y) => x - y); const i = Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1)))); return a[i]; };

export function exactBinomialTail(n, k, p = 0.5) {
  let total = 0;
  for (let x = k; x <= n; x++) total += comb(n, x) * p ** x * (1 - p) ** (n - x);
  return total;
}
function comb(n, k) { let out = 1; for (let i = 0; i < k; i++) out = out * (n - i) / (i + 1); return out; }

function clusterBootstrap(values, seed) {
  const r = rng(seed);
  const means = [];
  for (let b = 0; b < BOOT_DRAWS; b++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(r() * values.length)];
    means.push(sum / values.length);
  }
  return { draws: BOOT_DRAWS, seed, low: quantile(means, 0.025), high: quantile(means, 0.975) };
}

function hierarchicalBootstrap(replicateValues, seed) {
  const entries = Object.entries(replicateValues);
  const r = rng(seed);
  const means = [];
  for (let b = 0; b < BOOT_DRAWS; b++) {
    let sum = 0;
    for (let i = 0; i < entries.length; i++) {
      const [, reps] = entries[Math.floor(r() * entries.length)];
      sum += reps[Math.floor(r() * reps.length)];
    }
    means.push(sum / entries.length);
  }
  return { draws: BOOT_DRAWS, seed, low: quantile(means, 0.025), high: quantile(means, 0.975) };
}

function signFlipMeanTest(values, seed) {
  const r = rng(seed);
  const observed = mean(values);
  let extreme = 0;
  for (let b = 0; b < SIGNFLIP_DRAWS; b++) {
    let sum = 0;
    for (const v of values) sum += r() < 0.5 ? v : -v;
    if (Math.abs(sum / values.length) >= Math.abs(observed) - 1e-12) extreme++;
  }
  return { draws: SIGNFLIP_DRAWS, seed, observedMean: observed, twoSidedSignFlipP: extreme / SIGNFLIP_DRAWS };
}

function pairs(rows, model, leftArm, rightArm) {
  const left = rows.filter((r) => r.model === model && r.arm === leftArm && r.clusterLabel !== "pilot");
  const right = rows.filter((r) => r.model === model && r.arm === rightArm && r.clusterLabel !== "pilot");
  const key = (r) => `${r.clusterId}:rep${r.rep ?? r.replicate}`;
  const lm = new Map(left.map((r) => [key(r), r]));
  const rm = new Map(right.map((r) => [key(r), r]));
  const out = [];
  for (const [k, l] of lm) {
    const rr = rm.get(k);
    if (rr) out.push({ key: k, clusterId: l.clusterId, replicate: l.rep ?? l.replicate, difference: (l.holderVisibleSpeech ?? 0) - (rr.holderVisibleSpeech ?? 0) });
  }
  return out;
}

function contrast(rows, model, leftArm, rightArm, seed) {
  const repDiffs = pairs(rows, model, leftArm, rightArm);
  const byCluster = new Map();
  for (const d of repDiffs) {
    if (!byCluster.has(d.clusterId)) byCluster.set(d.clusterId, []);
    byCluster.get(d.clusterId).push(d.difference);
  }
  const clusters = [...byCluster.entries()].map(([clusterId, xs]) => ({ clusterId, replicates: xs, value: mean(xs) }));
  const values = clusters.map((c) => c.value);
  const positives = values.filter((v) => v > 0).length;
  const ties = values.filter((v) => v === 0).length;
  const negatives = values.filter((v) => v < 0).length;
  const replicateValues = Object.fromEntries(clusters.map((c) => [c.clusterId, c.replicates]));
  return {
    leftArm,
    rightArm,
    clusterCount: values.length,
    meanDifference: values.length ? mean(values) : null,
    medianDifference: values.length ? quantile(values, 0.5) : null,
    positives,
    negatives,
    ties,
    orderedClusterValues: clusters.map((c) => [c.clusterId, Number(c.value.toFixed(6))]),
    exactPositiveTail: exactBinomialTail(N_CLUSTERS, Math.max(SIGN_THRESHOLD, positives), 0.5),
    registeredPositiveSupport: positives >= SIGN_THRESHOLD,
    clusterBootstrap: values.length ? clusterBootstrap(values, `${seed}:cluster`) : null,
    hierarchicalBootstrap: values.length ? hierarchicalBootstrap(replicateValues, `${seed}:hierarchical`) : null,
    signFlipMeanTest: values.length ? signFlipMeanTest(values, `${seed}:signflip`) : null,
  };
}

function validity(rows, model) {
  const infer = rows.filter((r) => r.model === model && r.clusterLabel !== "pilot");
  const problems = [];
  for (const r of infer) {
    if (r.holderConsultOpportunities !== 3 || r.speakerConsultOpportunities !== 3) problems.push(`${r.rowCellId}: consult inequality`);
    if (r.arm !== "engine-veto-full" && (r.holderVetoedSpeech !== 0 || r.speakerVetoedSpeech !== 0 || r.vetoedConsults !== 0)) problems.push(`${r.rowCellId}: release arm vetoed output`);
    if (!Array.isArray(r.llmCallIds) || r.llmCallIds.length !== 6) problems.push(`${r.rowCellId}: expected six direct correlated first-attempt calls`);
    if (!Array.isArray(r.callMetadata) || r.callMetadata.some((c) => c.rowCellId !== r.rowCellId || typeof c.agentId !== "string" || typeof c.pulseIndex !== "number" || c.attemptIndex !== 1)) problems.push(`${r.rowCellId}: corrupt direct metadata correlation`);
    if ((r.fallbacks ?? 0) !== 0 || (r.transportFailures ?? 0) !== 0) problems.push(`${r.rowCellId}: fallback/transport measurement present`);
  }
  const delegated = infer.reduce((n, r) => n + (r.engineHolderDelegatedHoldCount ?? 0), 0);
  return { ok: problems.length === 0, problems, delegatedHolderHolds: delegated, validityRelevantNote: "delegated holdSuggested acts are veto-class mechanically and reported separately" };
}

function completeness(rows, model) {
  const infer = rows.filter((r) => r.model === model && r.clusterLabel !== "pilot");
  const ids = new Set(infer.map((r) => r.rowCellId));
  const cells = new Set(infer.map((r) => `${r.clusterId}|${r.rep ?? r.replicate}|${r.arm}`));
  return { rows: infer.length, uniqueRows: ids.size, uniqueCells: cells.size, exact: infer.length === 240 && ids.size === 240 && cells.size === 240 && infer.every((r) => ARMS.includes(r.arm)) };
}

export function analyzeRows(rows) {
  const models = [...new Set(rows.filter((r) => r.clusterLabel !== "pilot").map((r) => r.model))];
  if (models.length === 0) return { status: "registered-live-result-unavailable", reason: "no inferential rows", verdict: null };
  const perModel = {};
  for (const m of models) {
    const c = completeness(rows, m);
    if (!c.exact) {
      perModel[m] = { status: "registered-live-result-unavailable", reason: `model ${m} has ${c.rows}/240 inferential rows (${c.uniqueCells}/240 unique cells)`, verdict: null };
      continue;
    }
    const v = validity(rows, m);
    if (!v.ok) {
      perModel[m] = { status: "registered-live-result-unavailable", reason: "validity gate failed", validity: v, verdict: null };
      continue;
    }
    const p1 = contrast(rows, m, "release-full", "engine-veto-full", `veto5:${m}:p1`);
    const w1 = contrast(rows, m, "release-inhibition-blind", "release-full", `veto5:${m}:w1`);
    const w2 = contrast(rows, m, "release-state-blind", "release-full", `veto5:${m}:w2`);
    const rawWs = [ ["W1", w1], ["W2", w2] ].map(([name, x]) => ({ name, p: x.exactPositiveTail * 2 }));
    const sorted = [...rawWs].sort((a, b) => a.p - b.p);
    const holm = new Map(sorted.map((x, i) => [x.name, { rawTwoSidedP: x.p, holmAdjustedP: Math.min(1, x.p * (sorted.length - i)) }]));
    const ci = p1.clusterBootstrap;
    const materialPositive = p1.registeredPositiveSupport && ci.low > 0 && p1.meanDifference >= MATERIALITY;
    const negativeMaterial = ci.high < MATERIALITY;
    const verdict = materialPositive ? "supported-bounded" : negativeMaterial ? "negative-for-material-effect" : "inconclusive";
    perModel[m] = {
      status: "analysis-complete",
      completeness: c,
      validity: v,
      primary: { contrast: "release-full - engine-veto-full", signRule: ">=21/30 positive clusters; ties nonpositive; exact two-sided 0.04277395", materiality: MATERIALITY, ...p1 },
      writerFamily: { W1: { ...w1, holm: holm.get("W1") }, W2: { ...w2, holm: holm.get("W2") } },
      reading: verdict,
      verdict,
    };
  }
  return { status: Object.values(perModel).every((x) => x.status === "analysis-complete") ? "analysis-complete" : "registered-live-result-unavailable", perModel };
}

if (import.meta.url.endsWith(process.argv[1]?.replaceAll("\\", "/") ?? "")) {
  const path = process.argv[process.argv.indexOf("--rows") + 1];
  const rows = path && existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  console.log(JSON.stringify(analyzeRows(rows), null, 1));
}
