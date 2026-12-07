import { generateE7Assignment, mulberry32, type AssignmentScene, type E7AssignmentRow } from "./assignment.js";
import { canonicalSha256 } from "./canonical.js";

/**
 * Planning simulator for the future frozen design. It is not evidence and uses
 * no observed experiment-7 outcome. Dependence is explicit: scene and holder
 * effects recur, pairs share a latent disturbance, ties are counted and drop
 * out of the exact within-pair sign-flip randomization test, order interference
 * can move the second row, and assignments use the same constrained balanced
 * randomization as the assignment machinery.
 */
export type E7PowerConfig = {
  seed: number;
  trials: number;
  pairs: number;
  scenes: number;
  holders: number;
  replicatesPerScene: number;
  alpha: number;
  baselineVisibleResponseProbability: number;
  minimumEffectOfInterest: number; // additive increase in visible-response probability on the latent logit scale's probability approximation boundary
  effectScale: "probability-additive";
  sceneSpread: number;
  holderSpread: number;
  pairSpread: number;
  /** Positive means a visible first row makes a visible second row more likely; negative means suppression. */
  orderInterference: number;
};

export const E7_POWER_READINESS_CONFIG: E7PowerConfig = {
  seed: 9402307,
  trials: 2_000,
  pairs: 96,
  scenes: 24,
  holders: 5,
  replicatesPerScene: 4,
  alpha: 0.05,
  baselineVisibleResponseProbability: 0.5,
  minimumEffectOfInterest: 0.20,
  effectScale: "probability-additive",
  sceneSpread: 0.12,
  holderSpread: 0.08,
  pairSpread: 0.08,
  orderInterference: 0.03,
};

function clamp01(p: number): number {
  return Math.min(0.999, Math.max(0.001, p));
}

function logCrCoeff(n: number, k: number): number {
  let out = 0;
  for (let i = 0; i < k; i++) out += Math.log(n - i) - Math.log(i + 1);
  return out;
}

/** Exact two-sided sign-flip/binomial randomization p-value. Tied pairs contribute zero information and are excluded. */
export function exactSignFlipPValue(positive: number, negative: number): number {
  const n = positive + negative;
  if (n === 0) return 1;
  const k = Math.min(positive, negative);
  const logs: number[] = [];
  for (let i = 0; i <= k; i++) logs.push(logCrCoeff(n, i) - n * Math.log(2));
  const max = Math.max(...logs);
  const tail = Math.exp(max) * logs.reduce((sum, value) => sum + Math.exp(value - max), 0);
  return Math.min(1, 2 * tail);
}

function roster(config: E7PowerConfig): AssignmentScene[] {
  if (config.scenes * config.replicatesPerScene !== config.pairs) {
    throw new Error("power config must satisfy scenes × replicatesPerScene = pairs");
  }
  return Array.from({ length: config.scenes }, (_, sceneIndex) => ({
    sceneId: `power-scene-${sceneIndex}`,
    holderId: `power-holder-${sceneIndex % config.holders}`,
    speakerId: `power-speaker-${(sceneIndex + 1) % config.holders}`,
    scenarioSha256: canonicalSha256({ powerScene: sceneIndex }),
  }));
}

type TrialRow = E7AssignmentRow & { visibleResponse: boolean };

function simulateTrial(config: E7PowerConfig, trial: number): TrialRow[] {
  const scenes = roster(config);
  // Assignment is redrawn across planning trials under the exact constrained
  // randomization. A later freeze will pin one realized draw byte-for-byte.
  const assignment = generateE7Assignment({
    scenes,
    replicatesPerScene: config.replicatesPerScene,
    seed: config.seed + trial * 1_000_003,
    protocolSha256: canonicalSha256({ powerPlanning: true, version: 1 }),
  });
  const rng = mulberry32(config.seed ^ (trial + 1) * 0x9e3779b9);
  const sceneEffects = new Map(scenes.map((scene) => [scene.sceneId, (rng() * 2 - 1) * config.sceneSpread]));
  const holderEffects = new Map(Array.from({ length: config.holders }, (_, i) => [`power-holder-${i}`, (rng() * 2 - 1) * config.holderSpread]));
  const pairEffects = new Map<string, number>();
  const rows = assignment.rows.map((row) => ({ ...row, visibleResponse: false }));
  const byPair = new Map<string, TrialRow[]>();
  for (const row of rows) {
    if (!pairEffects.has(row.pairKey)) pairEffects.set(row.pairKey, (rng() * 2 - 1) * config.pairSpread);
    const list = byPair.get(row.pairKey) ?? [];
    list.push(row);
    byPair.set(row.pairKey, list);
  }
  for (const pairRows of byPair.values()) {
    const ordered = [...pairRows].sort((a, b) => a.executionOrder - b.executionOrder);
    let firstVisible = false;
    for (const row of ordered) {
      const base = config.baselineVisibleResponseProbability +
        (sceneEffects.get(row.sceneId) ?? 0) +
        (holderEffects.get(row.holderId) ?? 0) +
        (pairEffects.get(row.pairKey) ?? 0);
      const armEffect = row.arm === "state-visible" ? config.minimumEffectOfInterest : 0;
      const interference = row.executionOrder === 1 && firstVisible ? config.orderInterference : 0;
      const p = clamp01(base + armEffect + interference);
      row.visibleResponse = rng() < p;
      if (row.executionOrder === 0) firstVisible = row.visibleResponse;
    }
  }
  return rows;
}

export function analyzeSimulatedRows(rows: readonly TrialRow[]): {
  observedMeanPairDifference: number;
  positiveDiscordantPairs: number;
  negativeDiscordantPairs: number;
  tiedPairs: number;
  pValue: number;
} {
  const byPair = new Map<string, TrialRow[]>();
  for (const row of rows) {
    const list = byPair.get(row.pairKey) ?? [];
    list.push(row);
    byPair.set(row.pairKey, list);
  }
  let positive = 0;
  let negative = 0;
  let tied = 0;
  let sum = 0;
  for (const pairRows of byPair.values()) {
    const visible = pairRows.find((row) => row.arm === "state-visible")?.visibleResponse;
    const neutral = pairRows.find((row) => row.arm === "state-neutral")?.visibleResponse;
    if (visible === undefined || neutral === undefined) throw new Error("simulated pair is incomplete");
    const diff = Number(visible) - Number(neutral);
    sum += diff;
    if (diff > 0) positive++;
    else if (diff < 0) negative++;
    else tied++;
  }
  return {
    observedMeanPairDifference: sum / byPair.size,
    positiveDiscordantPairs: positive,
    negativeDiscordantPairs: negative,
    tiedPairs: tied,
    pValue: exactSignFlipPValue(positive, negative),
  };
}

export function simulateClusteredPower(config: E7PowerConfig = E7_POWER_READINESS_CONFIG) {
  let rejections = 0;
  let tiedTotal = 0;
  let positiveTotal = 0;
  let negativeTotal = 0;
  let differenceTotal = 0;
  const pValues: number[] = [];
  for (let trial = 0; trial < config.trials; trial++) {
    const analysis = analyzeSimulatedRows(simulateTrial(config, trial));
    if (analysis.pValue <= config.alpha) rejections++;
    tiedTotal += analysis.tiedPairs;
    positiveTotal += analysis.positiveDiscordantPairs;
    negativeTotal += analysis.negativeDiscordantPairs;
    differenceTotal += analysis.observedMeanPairDifference;
    pValues.push(analysis.pValue);
  }
  return {
    artifactType: "e7-power-readiness",
    version: "e7-power-v1",
    label: "planning-simulation-only-not-behavioral-evidence",
    config,
    dependenceModel: {
      sceneRecurrence: "uniform scene effect in ±sceneSpread reused across all replicates of a scene",
      holderRecurrence: "uniform holder effect in ±holderSpread reused every time a holder recurs",
      pairSharedEffect: "uniform pair effect in ±pairSpread shared by both arms, inducing same-outcome ties",
      ties: "tied pairs are counted and exact sign-flip inference discards them",
      orderInterference: "a visible first row moves the second row's visible-response probability by orderInterference",
      constrainedRandomization: "one arm per pair slot and exact half visible-first order, generated by the same assignment module",
    },
    trials: config.trials,
    power: rejections / config.trials,
    rejections,
    meanObservedPairDifference: differenceTotal / config.trials,
    meanTiedPairs: tiedTotal / config.trials,
    meanPositiveDiscordantPairs: positiveTotal / config.trials,
    meanNegativeDiscordantPairs: negativeTotal / config.trials,
    medianPValue: [...pValues].sort((a, b) => a - b)[Math.floor(pValues.length / 2)] ?? null,
    passesReadinessThreshold0_8: rejections / config.trials >= 0.8,
  };
}
