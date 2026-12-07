#!/usr/bin/env node
/** Directional power arithmetic fixed in experiment 6's pre-registration. */
import { writeFileSync } from "node:fs";

const n = 24;
const familySize = 2;
const alpha = 0.05;
const fact = (x) => {
  let out = 1;
  for (let i = 2; i <= x; i++) out *= i;
  return out;
};
const comb = (a, b) => fact(a) / (fact(b) * fact(a - b));
const signP = (positives) => {
  const small = Math.min(positives, n - positives);
  let tail = 0;
  for (let j = 0; j <= small; j++) tail += comb(n, j);
  return Math.min(1, (2 * tail) / 2 ** n);
};
let maxNegative = -1;
for (let neg = 0; neg <= n; neg++) if (n - neg > n / 2 && familySize * signP(n - neg) < alpha) maxNegative = neg;
const power = (q) => {
  let out = 0;
  for (let neg = 0; neg <= maxNegative; neg++) out += comb(n, neg) * (1 - q) ** neg * q ** (n - neg);
  return out;
};
const binom = (nn, k, p) => comb(nn, k) * p ** k * (1 - p) ** (nn - k);
let positiveProbability70vs20 = 0;
let tieProbability70vs20 = 0;
for (let a = 0; a <= 3; a++) for (let b = 0; b <= 3; b++) {
  const p = binom(3, a, 0.7) * binom(3, b, 0.2);
  if (a > b) positiveProbability70vs20 += p;
  if (a === b) tieProbability70vs20 += p;
}
const doc = {
  scenes: n,
  replicatesPerScene: 3,
  primaryFamilySize: familySize,
  alpha,
  conservativeHolmIngredient: alpha / familySize,
  homogeneousMagnitudeSignDecision: {
    maxNegativeResultsPassingWorstCaseHolm: maxNegative,
    minimumPositiveResultsWhenNoTies: n - maxNegative,
    exactPowerByPositiveSceneProbability: Object.fromEntries([0.5, 0.6, 0.7, 0.8, 0.83216, 0.9, 0.95, 1].map((q) => [q.toFixed(5), power(q)])),
    exactPerTestTypeIAtPointNull: power(0.5),
  },
  illustrativeIndependentBinaryNoiseModel: {
    assumption: "three independent replicates in each arm, run-level success probabilities 0.70 versus 0.20, homogeneous across scenes; not an empirical claim and ties are not folded into the sign-model power rows",
    positiveSceneMeanDifferenceProbability: positiveProbability70vs20,
    tiedSceneMeanDifferenceProbability: tieProbability70vs20,
  },
  computeCost: {
    rows: 216,
    basis: "experiment-4 committed Qwen effort.json: 406 completions, 24744.35 model CPU seconds, 26651.129 server wall seconds over 75 rows; token means scaled by the same per-completion rule",
    hardWireCallCapPerRow: 12,
    decisionConsultsBeforeGuardRetriesPerRow: 6,
    extrapolatedPlanningAtSixCompletionsPerRow: {
      modelCpuSeconds: 79100,
      serverWallSeconds: 85200,
      promptTokens: 3859747,
      completionTokens: 99087,
    },
    naiveLinearPlanningAtTwelveWireCallsPerRow: {
      modelCpuSeconds: 158200,
      serverWallSeconds: 170400,
      promptTokens: 7719493,
      completionTokens: 198173,
    },
    hardUpperBoundWarning: "Only the 12 provider-wire-call row cap is enforced. Token, CPU and wall figures are extrapolated planning values, not hard upper bounds.",
    gpuSeconds: 0,
    usd: 0,
    humanLabels: 0,
  },
  tiesAndMagnitudeWarning: "Ties reduce the effective sign count. Unequal magnitudes, holder clustering and adaptive dependence can move the registered sign-flip result in either direction; these numbers are exact only for the homogeneous directional model named in the pre-registration.",
};
const text = JSON.stringify(doc, null, 1) + "\n";
if (process.argv.includes("--out")) writeFileSync(process.argv[process.argv.indexOf("--out") + 1], text);
else process.stdout.write(text);
