#!/usr/bin/env node
/**
 * Paired analysis of decision-gate rows (written by run.mjs). Protocol: PRE-REGISTRATION.md.
 *
 * The unit is the scene: every run of a scene (its rotations and replicates) is averaged into
 * one number per arm, and an arm is compared with a reference arm on the same scenes and seeds.
 * For each comparison and metric:
 *   - mean paired difference across scenes;
 *   - percentile bootstrap 95% interval, resampling scenes (20,000 draws, PRNG seed 20260517);
 *   - two-sided sign-flip permutation p (exact when 2^scenes <= 65,536, else 100,000 draws);
 *   - Holm-adjusted p within the family named by the plan.
 *
 * Usage: node experiments/decision-gate/analyze.mjs --rows out/rows.jsonl --plan plan.json --out result.json
 * plan.json: { "comparisons": [{ "arm": "...", "reference": "...", "metrics": ["callRate", ...] }] }
 * Every (comparison, metric) in the plan is one member of one Holm family.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const METRICS = {
  /** provider consults per agent-pulse: how often the decision let the character act */
  callRate: (r) => (r.agentPulses > 0 ? r.calls / r.agentPulses : 0),
  /** messages and replies committed per agent-pulse: what the room saw */
  speechRate: (r) => (r.agentPulses > 0 ? r.speech / r.agentPulses : 0),
  /** share of provider answers that chose silence; scenes with no answers contribute 0 */
  providerSilenceShare: (r) => (r.providerAnswers > 0 ? r.providerSilence / r.providerAnswers : 0),
  /** share of gated signals that pass */
  signalPassRate: (r) => (r.signalsTotal > 0 ? r.signalsPassed / r.signalsTotal : 0),
  /** largest minus smallest per-agent speech share: 0 when everyone talks equally */
  speechSpread: (r) => {
    const v = Object.values(r.speechByAgent);
    const total = v.reduce((a, b) => a + b, 0);
    return total > 0 ? (Math.max(...v) - Math.min(...v)) / total : 0;
  },
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** scene -> mean metric over that scene's runs, for one arm */
export function sceneMeans(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push(METRICS[metric](r));
  }
  return new Map([...by].map(([k, v]) => [k, mean(v)]));
}

/** Runs present in both arms, matched on (run id, replicate); anything unmatched is dropped and counted. */
export function pairRows(rows, arm, reference) {
  const key = (r) => `${r.id}|${r.rep}`;
  const a = new Map(rows.filter((r) => r.arm === arm).map((r) => [key(r), r]));
  const b = new Map(rows.filter((r) => r.arm === reference).map((r) => [key(r), r]));
  const both = [...a.keys()].filter((k) => b.has(k));
  return { arm: both.map((k) => a.get(k)), reference: both.map((k) => b.get(k)), unmatched: a.size + b.size - 2 * both.length };
}

export function bootstrapCI(diffs, draws = 20000, seed = 20260517) {
  const rnd = mulberry32(seed);
  const n = diffs.length;
  const means = new Float64Array(draws);
  for (let d = 0; d < draws; d++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += diffs[Math.floor(rnd() * n)];
    means[d] = s / n;
  }
  means.sort();
  return [means[Math.floor(0.025 * draws)], means[Math.ceil(0.975 * draws) - 1]];
}

/** Two-sided sign-flip test of mean(diffs) = 0. */
export function signFlipP(diffs, draws = 100000, seed = 20260517) {
  const n = diffs.length;
  const observed = Math.abs(mean(diffs));
  const eps = 1e-12;
  if (n <= 16) {
    let hit = 0;
    const total = 1 << n;
    for (let mask = 0; mask < total; mask++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += mask & (1 << i) ? -diffs[i] : diffs[i];
      if (Math.abs(s / n) >= observed - eps) hit++;
    }
    return { p: hit / total, exact: true };
  }
  const rnd = mulberry32(seed);
  let hit = 0;
  for (let d = 0; d < draws; d++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += rnd() < 0.5 ? -diffs[i] : diffs[i];
    if (Math.abs(s / n) >= observed - eps) hit++;
  }
  return { p: (hit + 1) / (draws + 1), exact: false };
}

/** Holm step-down adjusted p-values, in input order. */
export function holm(ps) {
  const order = ps.map((p, i) => [p, i]).sort((x, y) => x[0] - y[0]);
  const out = new Array(ps.length);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (ps.length - rank) * p));
    out[i] = running;
  });
  return out;
}

export function compare(rows, { arm, reference, metrics }) {
  const paired = pairRows(rows, arm, reference);
  const all = [...paired.arm, ...paired.reference];
  return metrics.map((metric) => {
    const a = sceneMeans(all, arm, metric);
    const b = sceneMeans(all, reference, metric);
    const scenes = [...a.keys()].sort();
    const diffs = scenes.map((s) => a.get(s) - b.get(s));
    const [lo, hi] = bootstrapCI(diffs);
    const { p, exact } = signFlipP(diffs);
    return {
      arm,
      reference,
      metric,
      scenes: scenes.length,
      runsPerArm: paired.arm.length,
      unmatchedRuns: paired.unmatched,
      armMean: mean(scenes.map((s) => a.get(s))),
      referenceMean: mean(scenes.map((s) => b.get(s))),
      difference: mean(diffs),
      ci95: [lo, hi],
      scenesHigher: diffs.filter((d) => d > 0).length,
      scenesLower: diffs.filter((d) => d < 0).length,
      p,
      pExact: exact,
    };
  });
}

/** Per-arm run-level tallies that need no pairing. */
export function armSummary(rows) {
  const out = {};
  for (const r of rows) {
    const o = (out[r.arm] ??= { runs: 0, scenes: new Set(), agentPulses: 0, calls: 0, speech: 0, providerAnswers: 0, providerSilence: 0, fallbacks: 0, signalsPassed: 0, signalsTotal: 0 });
    o.runs++;
    o.scenes.add(r.scene);
    for (const k of ["agentPulses", "calls", "speech", "providerAnswers", "providerSilence", "fallbacks", "signalsPassed", "signalsTotal"]) o[k] += r[k];
  }
  for (const o of Object.values(out)) o.scenes = o.scenes.size;
  return out;
}

/** Runs of `arm` whose failed-signal set differs from the same run under `reference`. */
export function failedSetChanges(rows, arm, reference) {
  const p = pairRows(rows, arm, reference);
  let changed = 0;
  const scenes = new Set();
  p.arm.forEach((r, i) => {
    if (JSON.stringify(r.failed) !== JSON.stringify(p.reference[i].failed)) {
      changed++;
      scenes.add(r.scene);
    }
  });
  return { runs: p.arm.length, changed, scenesChanged: scenes.size };
}

export function analyze(rows, plan) {
  const results = plan.comparisons.flatMap((c) => compare(rows, c));
  const adj = holm(results.map((r) => r.p));
  results.forEach((r, i) => (r.pHolm = adj[i]));
  const failedSets = plan.comparisons.map((c) => ({ arm: c.arm, reference: c.reference, ...failedSetChanges(rows, c.arm, c.reference) }));
  return { rows: rows.length, familySize: results.length, arms: armSummary(rows), comparisons: results, failedSets };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (f) => {
    const i = process.argv.indexOf(f);
    if (i < 0 || !process.argv[i + 1]) {
      console.error("usage: analyze.mjs --rows rows.jsonl --plan plan.json --out result.json");
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const rows = readFileSync(arg("--rows"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const plan = JSON.parse(readFileSync(arg("--plan"), "utf8"));
  const result = analyze(rows, plan);
  writeFileSync(arg("--out"), JSON.stringify(result, null, 2) + "\n");
  for (const r of result.comparisons) {
    console.log(`${r.arm} - ${r.reference}  ${r.metric}: ${r.difference.toFixed(4)} [${r.ci95[0].toFixed(4)}, ${r.ci95[1].toFixed(4)}]  p=${r.p.toPrecision(3)} holm=${r.pHolm.toPrecision(3)}  scenes=${r.scenes} (+${r.scenesHigher}/-${r.scenesLower})`);
  }
}
