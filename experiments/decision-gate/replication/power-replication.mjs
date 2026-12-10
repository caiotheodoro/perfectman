#!/usr/bin/env node
/**
 * Experiment-5 prefreeze power arithmetic. Every experiment-4 rate/count is
 * read programmatically from committed artifacts; none is hand-typed here.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const alpha = 0.05;
const primaryFamilySize = 4;
const scenes = 59;
const replicates = 4;

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity;
  let out = 0;
  for (let i = 1; i <= k; i++) out += Math.log(n - k + i) - Math.log(i);
  return out;
}
function binomProb(n, k, p) {
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}
function signP(pos, m) {
  const small = Math.min(pos, m - pos);
  let tail = 0;
  for (let j = 0; j <= small; j++) tail += Math.exp(logChoose(m, j) - m * Math.log(2));
  return Math.min(1, 2 * tail);
}
export function signDecisionPower({ n, tieRate, positiveRate, familySize = primaryFamilySize, alphaLevel = alpha }) {
  let total = 0;
  for (let m = 1; m <= n; m++) {
    const nonTieProb = binomProb(n, m, 1 - tieRate);
    let pass = 0;
    for (let pos = 0; pos <= m; pos++) {
      if (pos > m / 2 && familySize * signP(pos, m) < alphaLevel) pass += binomProb(m, pos, positiveRate);
    }
    total += nonTieProb * pass;
  }
  return Math.min(1, total);
}
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}
const normalCdf = (z) => 0.5 * (1 + erf(z / Math.sqrt(2)));


function summarizeK(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, x) => a + (x - mean) ** 2, 0) / values.length;
  const distribution = {};
  for (const k of values) distribution[String(k)] = (distribution[String(k)] ?? 0) + 1;
  return { mean, variance, distribution };
}

function ratesFromAnalysis(analysis) {
  const always = analysis.arms["always-act"];
  const engine = analysis.arms.engine;
  if (!always || !engine) throw new Error("experiment-4 analysis lacks always-act or engine arm summaries");
  return {
    alwaysActPerConsult: always.holderSpeech / always.holderCalls,
    enginePerConsult: engine.holderSpeech / engine.holderCalls,
    inputs: {
      alwaysActHolderSpeech: always.holderSpeech,
      alwaysActHolderCalls: always.holderCalls,
      engineHolderSpeech: engine.holderSpeech,
      engineHolderCalls: engine.holderCalls,
    },
  };
}
function primaryInputs(analysis, arm) {
  const c = analysis.families.primary.find((x) => x.arm === arm && x.metric === "holderSpeech");
  if (!c) throw new Error(`experiment-4 analysis lacks primary ${arm} contrast`);
  return {
    scenesTied: c.scenesTied,
    scenesHigher: c.scenesHigher,
    scenesLower: c.scenesLower,
    tieRate: c.scenesTied / c.scenes,
    positiveRate: c.scenesHigher / (c.scenesHigher + c.scenesLower),
  };
}
export function exposurePower({ kMean, kVariance, pa, pe, n = scenes, r = replicates }) {
  const expected = kMean * (pa - pe);
  const variance = (kMean * (pa * (1 - pa) + pe * (1 - pe))) / r + (pa - pe) ** 2 * kVariance;
  const z = expected / Math.sqrt(variance / n);
  return { expectedDifference: expected, variancePerSceneMean: variance, z, power: normalCdf(z - 1.96) + normalCdf(-z - 1.96) };
}

export function powerDocument(root = HERE) {
  const censusPath = join(root, "pilot/mock-consults.json");
  const census = readJson(censusPath);
  if (census.artifactStatus !== "prefreeze-mock-consult-count-plumbing-non-evidence" || census.consultCountsOnly !== true) throw new Error("mock census is missing or is not marked consult-count plumbing");
  if (census.cells.length !== 59) throw new Error(`mock census has ${census.cells.length} cells, expected 59`);
  const holderK = summarizeK(census.cells.map((c) => c.holderCalls));
  const speakerK = summarizeK(census.cells.map((c) => c.speakerCalls));
  if (JSON.stringify(holderK) !== JSON.stringify(census.holderK) || JSON.stringify(speakerK) !== JSON.stringify(census.speakerK)) throw new Error("mock census summary does not match its per-cell consult counts");
  const qwenPath = join(root, "../sampled/results/analysis-qwen15.json");
  const llamaPath = join(root, "../sampled/results/analysis-llama1b.json");
  const qwenAnalysis = readJson(qwenPath);
  const llamaAnalysis = readJson(llamaPath);
  const models = {};
  for (const [key, analysis, path] of [["qwen15", qwenAnalysis, qwenPath], ["llama1b", llamaAnalysis, llamaPath]]) {
    const rates = ratesFromAnalysis(analysis);
    const p1 = primaryInputs(analysis, "always-act");
    const p2 = primaryInputs(analysis, "coin-act");
    const p5 = exposurePower({ kMean: holderK.mean, kVariance: holderK.variance, pa: rates.alwaysActPerConsult, pe: rates.enginePerConsult });
    models[key] = {
      experiment4Artifact: { path: "experiments/decision-gate/sampled/results/analysis-" + key + ".json", sha256: sha256File(path) },
      perConsultRates: rates,
      signPower: {
        P1: { inputs: p1, powerN59: signDecisionPower({ n: scenes, tieRate: p1.tieRate, positiveRate: p1.positiveRate }) },
        P2: { inputs: p2, powerN59: signDecisionPower({ n: scenes, tieRate: p2.tieRate, positiveRate: p2.positiveRate }) },
      },
      exposureP5: {
        ...p5,
        expectation: p5.expectedDifference > 0 ? "positive-under-experiment-4-like-rates" : "not-positive-registered-expectation",
      },
    };
  }
  return {
    schemaVersion: 1,
    artifactStatus: "prefreeze-power-plumbing-non-evidence",
    design: { scenes, engineReplicates: replicates, yokedRandomReplicates: replicates, primaryFamilySize, alpha },
    mockConsultInput: {
      path: "experiments/decision-gate/replication/pilot/mock-consults.json",
      sha256: sha256File(censusPath),
      holderK,
      speakerK,
      consultCountsOnly: true,
    },
    models,
    registeredExpectations: {
      qwen15: "P5 is positive under experiment-4-like per-consult rates and the mock census k distribution.",
      llama1b: "P5 is not positive for Llama under experiment-4-like per-consult rates; a null or negative P5 there is a registered expectation, not a surprise.",
    },
    outcomeDataRead: false,
    note: "Power arithmetic only. Experiment-4 artifacts are historical committed inputs; no experiment-5 outcome or contrast evidence exists here.",
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const outIndex = process.argv.indexOf("--out");
  const out = resolve(outIndex >= 0 ? process.argv[outIndex + 1] : join(HERE, "results/power.json"));
  writeFileSync(out, JSON.stringify(powerDocument(), null, 1) + "\n");
  console.error("power arithmetic written; prefreeze plumbing only");
}
