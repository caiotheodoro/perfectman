#!/usr/bin/env node
/** Pre-freeze power computation for experiment 5. Reads committed experiment-4 artifacts and the mock consult census. */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(HERE, p), "utf8"));
const logComb = (n, k) => {
  if (k < 0 || k > n) return -Infinity;
  let out = 0;
  for (let i = 1; i <= k; i++) out += Math.log(n - k + i) - Math.log(i);
  return out;
};
const comb = (n, k) => Math.exp(logComb(n, k));
const signP = (pos, m) => {
  const small = Math.min(pos, m - pos);
  let tail = 0;
  for (let j = 0; j <= small; j++) tail += comb(m, j);
  return Math.min(1, (2 * tail) / 2 ** m);
};
// Abramowitz-Stegun 7.1.26; adequate for the planning powers reported here.
const erf = (x) => {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
};
const phi = (z) => 0.5 * (1 + erf(z / Math.sqrt(2)));

function powerSignWithTies(n, tieRate, positiveRate, familySize = 4, alpha = 0.05) {
  let out = 0;
  for (let m = 1; m <= n; m++) {
    const nonzeroProbability = comb(n, m) * (1 - tieRate) ** m * tieRate ** (n - m);
    let pass = 0;
    for (let pos = 0; pos <= m; pos++) {
      if (pos > m / 2 && familySize * signP(pos, m) < alpha) pass += comb(m, pos) * positiveRate ** pos * (1 - positiveRate) ** (m - pos);
    }
    out += nonzeroProbability * pass;
  }
  return out;
}

function moments(xs) {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
  return { mean, variance };
}

function powerP5({ n, replicates, pa, pe, kMean, kVariance }) {
  const expected = kMean * (pa - pe);
  const variance = (kMean * (pa * (1 - pa) + pe * (1 - pe))) / replicates + (pa - pe) ** 2 * kVariance;
  const z = expected / Math.sqrt(variance / n);
  return { expectedDifference: expected, variance, z, power: phi(z - 1.96) + phi(-z - 1.96) };
}

export function powerDocument() {
  const censusPath = join(HERE, "pilot/mock-consults.json");
  if (!existsSync(censusPath)) throw new Error("pilot/mock-consults.json is missing; run census-mock.mjs (mock only)");
  const census = JSON.parse(readFileSync(censusPath, "utf8"));
  const ks = census.cells.map((c) => c.holderCalls);
  const k = moments(ks);
  const models = {};
  for (const model of ["qwen15", "llama1b"]) {
    const analysis = read(`../sampled/results/analysis-${model}.json`);
    const rowsText = readFileSync(join(HERE, `../sampled/results/rows-${model}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const engineRows = rowsText.filter((r) => r.arm === "engine");
    const engineK = moments(engineRows.map((r) => r.holderCalls));
    const primary = analysis.families.primary;
    const perModel = { experiment4EngineConsultDistribution: engineK, signDecisionPower: {}, exposurePower: null };
    for (const [i, label] of [[0, "P1"], [1, "P2"]]) {
      const c = primary[i];
      const nonTied = c.scenesHigher + c.scenesLower;
      perModel.signDecisionPower[label] = {
        experiment4TieRate: c.scenesTied / c.scenes,
        experiment4PositiveRateGivenNonTie: c.scenesHigher / nonTied,
        n59: powerSignWithTies(59, c.scenesTied / c.scenes, c.scenesHigher / nonTied),
      };
    }
    const aa = analysis.arms["always-act"];
    const en = analysis.arms.engine;
    const pa = aa.holderSpeech / aa.holderCalls;
    const pe = en.holderSpeech / en.holderCalls;
    perModel.exposurePower = {
      perConsultHolderSpeechAlwaysAct: pa,
      perConsultHolderSpeechEngine: pe,
      replicationReplicates: 4,
      mockConsultK: k,
      ...powerP5({ n: 59, replicates: 4, pa, pe, kMean: k.mean, kVariance: k.variance }),
    };
    models[model] = perModel;
  }
  return {
    version: "replication-power-draft-v1",
    status: "prefreeze-draft; live pilot cost and contentless-speech measurements unavailable",
    scenes: 59,
    bootstrapSeed: 20260517,
    primaryFamilyWorstCaseHolmIngredient: 0.0125,
    mockConsultCensus: { cells: census.cells.length, holderCallsMean: k.mean, holderCallsVariance: k.variance, zeroHolderConsultCells: ks.filter((x) => x === 0).length },
    models,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const doc = powerDocument();
  const text = `${JSON.stringify(doc, null, 1)}\n`;
  if (process.argv.includes("--check")) {
    const out = join(HERE, "results/power.json");
    if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
      console.error("results/power.json is stale; run power-replication.mjs");
      process.exit(1);
    }
    console.log("results/power.json is current");
  } else {
    writeFileSync(join(HERE, "results/power.json"), text);
    console.log("wrote results/power.json");
  }
}
