#!/usr/bin/env node
/**
 * Directional power arithmetic fixed before the experiment-4 outcome run.
 *
 * The confirmatory test is the exact sign-flip test of ../analyze.mjs. Its rejection boundary depends
 * on effect magnitudes, so no magnitude-free power function exists for it. This file computes the exact
 * boundary and power of the closely related directional sign decision under the explicit homogeneous-
 * magnitude alternative in PRE-REGISTRATION.md: n independent sampled scenes, no ties, every effect the
 * same size, and each scene positive with probability q. It is a power consequence statement, not a
 * guarantee for heterogeneous magnitudes or clustered effects.
 */
import { writeFileSync } from "node:fs";

const n = 15;
const familySize = 4;
const alpha = 0.05;
const threshold = alpha / familySize;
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
const passingNegatives = [];
for (let neg = 0; neg <= n; neg++) if (n - neg > n / 2 && familySize * signP(n - neg) < alpha) passingNegatives.push(neg);
const maxNegative = Math.max(...passingNegatives);
const power = (q) => {
  let out = 0;
  for (let neg = 0; neg <= maxNegative; neg++) out += comb(n, neg) * (1 - q) ** neg * q ** (n - neg);
  return out;
};
const doc = {
  scenes: n,
  primaryFamilySize: familySize,
  alpha,
  conservativeHolmIngredient: threshold,
  homogeneousMagnitudeSignDecision: {
    maxNegativeResultsPassingWorstCaseHolm: maxNegative,
    minimumPositiveResultsWhenNoTies: n - maxNegative,
    exactPowerByPositiveSceneProbability: Object.fromEntries([0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 1].map((q) => [q.toFixed(2), power(q)])),
    exactPerTestTypeIAtPointNull: power(0.5),
  },
  tiesAndMagnitudeWarning:
    "Ties reduce the effective sign count. Unequal magnitudes can make the registered sign-flip p differ from this sign calculation in either direction; therefore these numbers are exact only for the homogeneous-magnitude directional model named in the pre-registration.",
};
const text = JSON.stringify(doc, null, 1) + "\n";
if (process.argv.includes("--out")) writeFileSync(process.argv[process.argv.indexOf("--out") + 1], text);
else process.stdout.write(text);
