import { generateE7Assignment, mulberry32, type AssignmentScene, type E7AssignmentRow } from "./assignment.js";
import { canonicalSha256 } from "./canonical.js";

/**
 * Planning simulator for the future frozen design. It is not evidence and uses
 * no observed experiment-7 outcome. Dependence is explicit: scene and holder
 * effects recur, pairs share a latent disturbance, ties are counted and drop
 * out of the exact within-pair randomization test, order interference can move
 * the second row, assignments use the exact constrained half-order design, and
 * replicate rows are not treated as independent noise draws. The registered
 * assignment uses row-specific derived model seeds; `replicateLatentSharing`
 * nevertheless models the remaining deterministic prompt/model recurrence that
 * independent seeds cannot remove. The sensitivity grid also includes the
 * rejected shared-fixed-seed policy so its cost is visible rather than hidden.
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
  minimumEffectOfInterest: number;
  effectScale: "probability-additive";
  sceneSpread: number;
  holderSpread: number;
  pairSpread: number;
  /** Positive means a visible first row makes a visible second row more likely; negative means suppression. */
  orderInterference: number;
  /** Registered stochasticization policy. Row-specific seeds are in the assignment; shared-fixed is retained only as a sensitivity arm. */
  modelSeedPolicy: "row-specific-derived" | "shared-fixed";
  /**
   * Probability that a replicate uses the shared scene×arm latent uniform rather
   * than an independent row uniform. At 1, same-scene/same-arm replicates are
   * maximally coupled conditional on their pair-specific probability shifts;
   * at 0 they are conditionally independent given scene/holder/pair effects.
   * For a shared fixed model seed this is the fixed-seed replication coupling;
   * for row-specific seeds it is the conservative residual deterministic
   * prompt/model recurrence that seed randomization cannot eliminate.
   */
  replicateLatentSharing: number;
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
  modelSeedPolicy: "row-specific-derived",
  replicateLatentSharing: 0.5,
};

function clamp01(p: number): number {
  return Math.min(0.999, Math.max(0.001, p));
}

function logCrCoeff(n: number, k: number): number {
  let out = 0;
  for (let i = 0; i < k; i++) out += Math.log(n - i) - Math.log(i + 1);
  return out;
}

/**
 * Unconstrained exact two-sided sign-flip/binomial randomization p-value.
 * Retained as a reference primitive only; experiment-7 power uses the
 * constrained half-order test below because the assignment is not independent
 * per-pair sign flips.
 */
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

/**
 * Exact randomization p-value under the registered constraint that exactly
 * half of all pairs execute state-visible first. The input is orientation-
 * aware because positive/negative/tied marginal counts alone are not enough:
 * under the sharp null, reversing a pair's execution order reverses that
 * pair's sign, and the exact-half constraint makes orientation changes across
 * pairs dependent. Weights are the observed sign multiplied by the realized
 * orientation (+1 for visible-first, -1 for neutral-first). The exact support
 * is enumerated by dynamic programming over the number of visible-first
 * orientations and the sign-statistic sum. Tied pairs have weight zero but
 * still consume orientation slots. Counts are represented as floating-point
 * enumerators; the combinatorial support is exact and no independent sign-flip
 * approximation is used.
 */
export type E7ConstrainedOrientationCounts = {
  positiveVisibleFirst: number;
  positiveNeutralFirst: number;
  negativeVisibleFirst: number;
  negativeNeutralFirst: number;
  tied: number;
};

export function exactConstrainedHalfOrderPValue(counts: E7ConstrainedOrientationCounts): number {
  const weights: number[] = [];
  for (let i = 0; i < counts.positiveVisibleFirst; i++) weights.push(1);
  for (let i = 0; i < counts.positiveNeutralFirst; i++) weights.push(-1);
  for (let i = 0; i < counts.negativeVisibleFirst; i++) weights.push(-1);
  for (let i = 0; i < counts.negativeNeutralFirst; i++) weights.push(1);
  for (let i = 0; i < counts.tied; i++) weights.push(0);
  const total = weights.length;
  if (total === 0) return 1;
  if (total % 2 !== 0) throw new Error(`constrained half-order test requires an even pair count, got ${total}`);
  const positive = counts.positiveVisibleFirst + counts.positiveNeutralFirst;
  const negative = counts.negativeVisibleFirst + counts.negativeNeutralFirst;
  const observed = positive - negative;
  // Weight w is observed sign × realized orientation. There are a positive
  // weights, b negative weights, and z zero weights. If xPlus positive-weight
  // and xMinus negative-weight pairs are assigned visible-first, the exact
  // constrained randomization statistic is 2(xPlus-xMinus)-(a-b): selected
  // pairs contribute +w and unselected pairs -w. The sampling distribution is
  // multivariate hypergeometric because exactly half of all orientation slots,
  // including those consumed by ties, are visible-first. Summing this finite
  // support is the exact enumeration; no independent-sign-flip approximation
  // or Monte Carlo randomization p-value is involved.
  const a = counts.positiveVisibleFirst + counts.negativeNeutralFirst;
  const b = counts.positiveNeutralFirst + counts.negativeVisibleFirst;
  const z = counts.tied;
  const visibleSlots = total / 2;
  const denominatorLog = logCrCoeff(total, visibleSlots);
  const terms: number[] = [];
  for (let xPlus = Math.max(0, visibleSlots - b - z); xPlus <= Math.min(a, visibleSlots); xPlus++) {
    for (let xMinus = Math.max(0, visibleSlots - xPlus - z); xMinus <= Math.min(b, visibleSlots - xPlus); xMinus++) {
      const zeroHits = visibleSlots - xPlus - xMinus;
      if (zeroHits < 0 || zeroHits > z) continue;
      const statistic = 2 * (xPlus - xMinus) - (a - b);
      const logProbability = logCrCoeff(a, xPlus) + logCrCoeff(b, xMinus) + logCrCoeff(z, zeroHits) - denominatorLog;
      if (Math.abs(statistic) >= Math.abs(observed) - 1e-12) terms.push(logProbability);
    }
  }
  if (terms.length === 0) return 0;
  const max = Math.max(...terms);
  return Math.min(1, terms.reduce((sum, term) => sum + Math.exp(term - max), 0) * Math.exp(max));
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
    protocolSha256: canonicalSha256({ powerPlanning: true, version: 2 }),
  });
  const rng = mulberry32(config.seed ^ (trial + 1) * 0x9e3779b9);
  const sceneEffects = new Map(scenes.map((scene) => [scene.sceneId, (rng() * 2 - 1) * config.sceneSpread]));
  const holderEffects = new Map(Array.from({ length: config.holders }, (_, i) => [`power-holder-${i}`, (rng() * 2 - 1) * config.holderSpread]));
  const pairEffects = new Map<string, number>();
  const sharedSceneArmUniforms = new Map<string, number>();
  const independentRowUniforms = new Map<string, number>();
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
      const sceneArmKey = `${row.sceneId}:${row.arm}`;
      if (!sharedSceneArmUniforms.has(sceneArmKey)) sharedSceneArmUniforms.set(sceneArmKey, rng());
      if (!independentRowUniforms.has(row.rowKey)) independentRowUniforms.set(row.rowKey, rng());
      // Under the rejected shared-fixed-seed policy, the shared uniform is a
      // fixed-seed replicate coupling. Under row-specific seeds it is a
      // conservative prompt/model recurrence coupling. Either way the same
      // monotone uniform coupling is the correct dependence object, not four
      // independent Bernoulli draws by fiat.
      const useShared = config.modelSeedPolicy === "shared-fixed" ? true : rng() < config.replicateLatentSharing;
      const latentUniform = useShared
        ? sharedSceneArmUniforms.get(sceneArmKey)!
        : independentRowUniforms.get(row.rowKey)!;
      row.visibleResponse = latentUniform < p;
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
  inferentialRandomization: "exact-constrained-half-order";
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
  const orientationCounts: E7ConstrainedOrientationCounts = {
    positiveVisibleFirst: 0,
    positiveNeutralFirst: 0,
    negativeVisibleFirst: 0,
    negativeNeutralFirst: 0,
    tied: 0,
  };
  for (const pairRows of byPair.values()) {
    const visible = pairRows.find((row) => row.arm === "state-visible")?.visibleResponse;
    const neutral = pairRows.find((row) => row.arm === "state-neutral")?.visibleResponse;
    if (visible === undefined || neutral === undefined) throw new Error("simulated pair is incomplete");
    const first = pairRows.find((row) => row.executionOrder === 0);
    if (!first) throw new Error("simulated pair is missing execution order zero");
    const visibleFirst = first.arm === "state-visible";
    const diff = Number(visible) - Number(neutral);
    sum += diff;
    if (diff > 0) {
      positive++;
      if (visibleFirst) orientationCounts.positiveVisibleFirst++;
      else orientationCounts.positiveNeutralFirst++;
    } else if (diff < 0) {
      negative++;
      if (visibleFirst) orientationCounts.negativeVisibleFirst++;
      else orientationCounts.negativeNeutralFirst++;
    } else {
      tied++;
      orientationCounts.tied++;
    }
  }
  return {
    observedMeanPairDifference: sum / byPair.size,
    positiveDiscordantPairs: positive,
    negativeDiscordantPairs: negative,
    tiedPairs: tied,
    pValue: exactConstrainedHalfOrderPValue(orientationCounts),
    inferentialRandomization: "exact-constrained-half-order",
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
    artifactType: "e7-power-readiness-arm",
    version: "e7-power-v2",
    label: "planning-simulation-only-not-behavioral-evidence",
    config,
    dependenceModel: {
      sceneRecurrence: "uniform scene effect in ±sceneSpread reused across all replicates of a scene",
      holderRecurrence: "uniform holder effect in ±holderSpread reused every time a holder recurs",
      pairSharedEffect: "uniform pair effect in ±pairSpread shared by both arms, inducing same-outcome ties",
      ties: "tied pairs are counted and exact constrained half-order inference discards their numerical contribution while retaining them in the constrained orientation population",
      orderInterference: "a visible first row moves the second row's visible-response probability by orderInterference",
      constrainedRandomization: "one arm per pair slot and exact half visible-first order; inference enumerates the exact constrained-orientation randomization support by dynamic programming, not independent sign flips",
      replicateDependence: "scene×arm latent uniforms are shared with probability replicateLatentSharing; replicates are never assumed to be independent noise draws",
      modelSeedPolicy: config.modelSeedPolicy === "shared-fixed"
        ? "sensitivity arm: one shared fixed model seed makes the scene×arm latent coupling a fixed-seed replication coupling"
        : "registered assignment arm: row-specific derived model seeds; replicateLatentSharing models residual deterministic prompt/model recurrence rather than shared-seed identity",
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

function scaledClusterConfig(config: E7PowerConfig, clusterScale: number): E7PowerConfig {
  return {
    ...config,
    sceneSpread: config.sceneSpread * clusterScale,
    holderSpread: config.holderSpread * clusterScale,
    pairSpread: config.pairSpread * clusterScale,
  };
}

export type E7PowerSensitivityResult = {
  baselineVisibleResponseProbability: number;
  replicateLatentSharing: number;
  clusterScale: number;
  modelSeedPolicy: E7PowerConfig["modelSeedPolicy"];
  trials: number;
  power: number;
  meanTiedPairs: number;
  passesReadinessThreshold0_8: boolean;
};

/**
 * Cluster/seed sensitivity grid. It is deliberately pre-specified here rather
 * than tuned after rows: baseline response rate, latent replicate coupling,
 * scene/holder/pair spread scale, and the rejected shared-fixed-seed policy.
 */
export function runPowerSensitivity(config: E7PowerConfig = E7_POWER_READINESS_CONFIG, trialsPerCell = 250): E7PowerSensitivityResult[] {
  const out: E7PowerSensitivityResult[] = [];
  for (const modelSeedPolicy of ["row-specific-derived", "shared-fixed"] as const) {
    for (const baselineVisibleResponseProbability of [0.35, 0.5, 0.65]) {
      const sharingValues = modelSeedPolicy === "shared-fixed" ? [1] : [0, 0.5, 1];
      for (const replicateLatentSharing of sharingValues) {
        for (const clusterScale of [0.5, 1, 1.5]) {
          const cell = scaledClusterConfig({
            ...config,
            trials: trialsPerCell,
            baselineVisibleResponseProbability,
            replicateLatentSharing,
            modelSeedPolicy,
          }, clusterScale);
          const result = simulateClusteredPower(cell);
          out.push({
            baselineVisibleResponseProbability,
            replicateLatentSharing,
            clusterScale,
            modelSeedPolicy,
            trials: trialsPerCell,
            power: result.power,
            meanTiedPairs: result.meanTiedPairs,
            passesReadinessThreshold0_8: result.passesReadinessThreshold0_8,
          });
        }
      }
    }
  }
  return out;
}

export function buildPowerReadinessArtifact(config: E7PowerConfig = E7_POWER_READINESS_CONFIG) {
  const primary = simulateClusteredPower(config);
  const sensitivity = runPowerSensitivity(config);
  const powers = sensitivity.map((entry) => entry.power);
  return {
    ...primary,
    artifactType: "e7-power-readiness",
    sensitivity: {
      trialsPerCell: 250,
      dimensions: {
        baselineVisibleResponseProbability: [0.35, 0.5, 0.65],
        replicateLatentSharing: [0, 0.5, 1],
        clusterScale: [0.5, 1, 1.5],
        modelSeedPolicy: ["row-specific-derived", "shared-fixed"],
      },
      cells: sensitivity,
      minPower: Math.min(...powers),
      maxPower: Math.max(...powers),
      cellsPassing0_8: sensitivity.filter((entry) => entry.passesReadinessThreshold0_8).length,
      cellCount: sensitivity.length,
      monteCarloNote: "sensitivity cells use 250 trials and are planning sweeps, not measurements or fitted evidence",
    },
  };
}
