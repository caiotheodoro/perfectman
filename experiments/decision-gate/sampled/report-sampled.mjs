#!/usr/bin/env node
/**
 * Regenerate RESULTS.md for experiment 4 from committed JSON artifacts. The verdict wording is fixed
 * here before the live outcome run.
 *
 * Protocol enforcement: a confirmatory verdict is rendered only after validateAnalysisArtifact()
 * independently confirms exactly 75 rows read and used, replicate 0 alone, the committed 15 scenes,
 * the five registered arms, the exact registered family/contrast shape, a conformant registration
 * gate, pinned selection/plan provenance hashes, deterministic statistics recomputed from the
 * ordered registered per-scene values, and the registered separation semantics. An artifact whose status is
 * `registered-live-result-unavailable` renders as checkpoint counts when that checkpoint is well
 * formed; missing, malformed or mismatched artifacts render invalid/unavailable, never a verdict.
 * The causal verdict sentences exist only inside modelSection(), and modelSection() throws when
 * handed a non-conformant analysis.
 *
 * Usage: node report-sampled.mjs [--check]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN, REGISTERED_SCENE_IDS, REGISTERED_SELECTION } from "./registered-inputs.mjs";
import { analyzeSampled, canonicalRowsSha256, parseRowsJsonl, rawRowProblems, REGISTERED_ARMS } from "./analyze-sampled.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");
const defaultIo = {
  exists: (name) => existsSync(join(R, name)),
  read: (name) => JSON.parse(readFileSync(join(R, name), "utf8")),
  readText: (name) => readFileSync(join(R, name), "utf8"),
};
const fmt = (x, d = 3) => Number(x).toFixed(d);
const row = (c) => `| ${c.id ?? ""} | ${c.arm} − ${c.reference} | ${c.metric} | ${fmt(c.difference, 4)} | [${fmt(c.ci95[0], 4)}, ${fmt(c.ci95[1], 4)}] | ${fmt(c.pHolm, 5)} | ${c.scenesHigher}/${c.scenesLower}/${c.scenesTied} | ${c.separated ? "separated" : "not separated"} |`;
const familyTable = (list, ids) => `| test | contrast | metric | mean difference | 95% interval | Holm p | scenes +/-/0 | verdict |\n|---|---|---|---:|---:|---:|---:|---|\n${list.map((c, i) => row({ ...c, id: ids ? ids[i] : c.id ?? "" })).join("\n")}`;

const MODELS = [
  { key: "qwen15", file: "analysis-qwen15.json", rowsFile: "rows-qwen15.jsonl", validityKey: "qwen15", modelId: "qwen2.5-1.5b-instruct-q4_k_m", label: "Qwen2.5-1.5B-Instruct Q4_K_M" },
  { key: "llama1b", file: "analysis-llama1b.json", rowsFile: "rows-llama1b.jsonl", validityKey: "llama1b", modelId: "llama-3.2-1b-instruct-q4_k_m", label: "Llama-3.2-1B-Instruct Q4_K_M" },
];

/** Read a committed JSONL row file through the report IO abstraction. Any parse problem is fatal. */
function readCommittedRows(io, rowsFile) {
  if (!io.exists(rowsFile)) return { rows: null, errors: [`committed raw row file ${rowsFile} is missing`] };
  try {
    const value = typeof io.readText === "function" ? io.readText(rowsFile) : io.read(rowsFile);
    if (Array.isArray(value)) return { rows: value, errors: [] };
    if (typeof value !== "string") return { rows: null, errors: [`committed raw row file ${rowsFile} did not read as JSONL text`] };
    const parsed = parseRowsJsonl(value);
    return parsed.errors.length ? { rows: null, errors: parsed.errors.map((e) => `${rowsFile}: ${e}`) } : { rows: parsed.rows, errors: [] };
  } catch (error) {
    return { rows: null, errors: [`committed raw row file ${rowsFile} could not be read: ${error.message}`] };
  }
}

// Deterministic regeneration is expensive because every bootstrap is replayed; cache by the canonical row hash.
const regeneratedAnalysisCache = new Map();
const regenerateAnalysis = (rows, hash) => {
  if (!regeneratedAnalysisCache.has(hash)) regeneratedAnalysisCache.set(hash, analyzeSampled(rows));
  return regeneratedAnalysisCache.get(hash);
};

const positive = (c) => c.separated && c.difference > 0;
const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const sameMembers = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));
const finiteNumber = (x) => typeof x === "number" && Number.isFinite(x);
const nonNegativeNumber = (x) => finiteNumber(x) && x >= 0;

/**
 * Independent conformance validation for a would-be confirmatory analysis artifact. The report does
 * not trust the mere presence of families or a missing refusal status: every load-bearing dimension
 * must be exactly the registered design and the artifact must be bound to the pinned selection and
 * plan hashes. When committed raw rows are supplied it also recomputes the analysis from those rows;
 * this is an artifact-binding boundary, not proof of how the rows were produced.
 */
export function validateAnalysisArtifact(analysis, committedRows = null, expectedModelId = null) {
  const errors = [];
  const bad = (what) => errors.push(what);
  if (!isPlainObject(analysis)) return { conformant: false, errors: ["analysis artifact is not a JSON object"] };
  const expectedTopLevel = ["model", "rawRowsBinding", "rowsRead", "rowsUsed", "rowsLeftOut", "completeReplicates", "scenes", "arms", "order", "families", "registrationGate", "registeredInput"];
  if (!sameMembers(Object.keys(analysis), expectedTopLevel)) bad(`top-level keys are not exactly the conformant analysis keys (${expectedTopLevel.join(", ")})`);
  if (analysis.status !== undefined) bad(`artifact carries status ${JSON.stringify(analysis.status)}`);
  if (analysis.rowsRead !== 75) bad(`rowsRead is ${JSON.stringify(analysis.rowsRead)}, not exactly 75`);
  if (analysis.rowsUsed !== 75) bad(`rowsUsed is ${JSON.stringify(analysis.rowsUsed)}, not exactly 75`);
  if (analysis.rowsLeftOut !== 0) bad(`rowsLeftOut is ${JSON.stringify(analysis.rowsLeftOut)}, not exactly 0`);
  if (JSON.stringify(analysis.completeReplicates) !== JSON.stringify([0])) bad(`completeReplicates is ${JSON.stringify(analysis.completeReplicates)}, not exactly [0]`);
  if (!Array.isArray(analysis.scenes) || JSON.stringify(analysis.scenes) !== JSON.stringify(REGISTERED_SCENE_IDS)) bad("scenes are not exactly the committed 15 registered scene IDs in sorted order");

  if (!isPlainObject(analysis.model) || !sameMembers(Object.keys(analysis.model), ["id", "mode", "source"]) || typeof analysis.model.id !== "string" || analysis.model.id.length === 0 || (analysis.model.mode !== "live" && analysis.model.mode !== "mock") || typeof analysis.model.source !== "string") {
    bad("model identity is missing or malformed");
  } else if (expectedModelId !== null && analysis.model.id !== expectedModelId) {
    bad(`model identity is ${JSON.stringify(analysis.model.id)}, not the expected committed model identity ${JSON.stringify(expectedModelId)}`);
  }
  const rb = analysis.rawRowsBinding;
  if (!isPlainObject(rb) || !sameMembers(Object.keys(rb), ["canonicalization", "sha256", "rows", "coverage"])) {
    bad("rawRowsBinding is missing or does not have exactly canonicalization, sha256, rows and coverage");
  } else {
    if (rb.canonicalization !== "canonical-jsonl-v1: row order significant; object keys sorted recursively") bad("rawRowsBinding.canonicalization is not the pinned canonical-jsonl-v1 rule");
    if (!/^[0-9a-f]{64}$/.test(rb.sha256 ?? "")) bad("rawRowsBinding.sha256 is not a lowercase sha256 hex digest");
    if (rb.rows !== 75) bad(`rawRowsBinding.rows is ${JSON.stringify(rb.rows)}, not exactly 75`);
    const cov = rb.coverage;
    if (!isPlainObject(cov) || !sameMembers(Object.keys(cov), ["replicates", "arms", "scenes", "uniqueCells", "cells", "runs", "rowsPerArm", "rowsPerScene"])) {
      bad("rawRowsBinding.coverage is missing or malformed");
    } else {
      if (JSON.stringify(cov.replicates) !== JSON.stringify([0])) bad("rawRowsBinding.coverage.replicates is not exactly [0]");
      if (!sameMembers(cov.arms ?? [], REGISTERED_ARMS)) bad("rawRowsBinding.coverage.arms is not exactly the five registered arms");
      if (JSON.stringify(cov.scenes) !== JSON.stringify(REGISTERED_SCENE_IDS)) bad("rawRowsBinding.coverage.scenes is not exactly the registered scene IDs in sorted order");
      if (cov.uniqueCells !== 75 || !Array.isArray(cov.cells) || cov.cells.length !== 75 || new Set(cov.cells).size !== 75) bad("rawRowsBinding.coverage does not describe exactly 75 unique arm|scene|replicate cells");
      if (!Array.isArray(cov.runs) || cov.runs.length !== 75 || !cov.runs.every((x, i) => isPlainObject(x) && x.run === i + 1 && typeof x.cell === "string" && typeof x.arm === "string" && typeof x.scene === "string" && x.replicate === 0 && x.id === x.scene && typeof x.startedAt === "string" && typeof x.finishedAt === "string")) bad("rawRowsBinding.coverage.runs does not describe exactly the 75 ordered input runs");
      if (!isPlainObject(cov.rowsPerArm) || !sameMembers(Object.keys(cov.rowsPerArm), REGISTERED_ARMS) || Object.values(cov.rowsPerArm).some((n) => n !== 15)) bad("rawRowsBinding.coverage.rowsPerArm is not exactly 15 for each registered arm");
      if (!isPlainObject(cov.rowsPerScene) || !sameMembers(Object.keys(cov.rowsPerScene), REGISTERED_SCENE_IDS) || Object.values(cov.rowsPerScene).some((n) => n !== 5)) bad("rawRowsBinding.coverage.rowsPerScene is not exactly 5 for each registered scene");
    }
  }

  let expectedFromRows = null;
  if (!Array.isArray(committedRows)) {
    bad("committed raw rows were not supplied to the report-side validator; an analysis artifact cannot conform without exact raw-row binding");
  } else {
    const rowProblems = rawRowProblems(committedRows);
    for (const problem of rowProblems.slice(0, 5)) bad(`committed raw rows are malformed: ${problem}`);
    if (rowProblems.length > 5) bad(`committed raw rows are malformed: … ${rowProblems.length - 5} further row problem(s)`);
    if (rowProblems.length === 0) {
      const recomputedHash = canonicalRowsSha256(committedRows);
      const regenerated = regenerateAnalysis(committedRows, recomputedHash);
      if (regenerated.status === "registered-live-result-unavailable") {
        bad(`committed raw rows do not regenerate a conformant analysis: ${regenerated.reason}`);
      } else {
        expectedFromRows = regenerated;
        if (rb?.sha256 !== recomputedHash) bad("rawRowsBinding.sha256 does not equal the canonical hash recomputed from the exact committed input rows");
        if (!isDeepStrictEqual(analysis.model, regenerated.model)) bad("model identity does not exactly equal the uniform model identity recomputed from the committed raw rows");
        if (!isDeepStrictEqual(rb, regenerated.rawRowsBinding)) bad("rawRowsBinding does not exactly equal the model/run/scene/arm/replicate/cell coverage and canonical row hash recomputed from the committed raw rows");
        if (!isDeepStrictEqual(analysis.arms, regenerated.arms)) bad("arm summaries do not exactly equal the arm summaries recomputed from the committed raw rows");
        if (!isDeepStrictEqual(analysis.order, regenerated.order)) bad("order summaries do not exactly equal the order summaries recomputed from the committed raw rows");
        if (!isDeepStrictEqual(analysis.families, regenerated.families)) bad("families do not exactly equal the contrasts recomputed from the committed raw rows, including per-scene values and holder-cluster sensitivity");
        if (!isDeepStrictEqual(analysis.registrationGate, regenerated.registrationGate)) bad("registrationGate does not exactly equal the gate record recomputed from the committed raw rows");
        if (!isDeepStrictEqual(analysis.registeredInput, regenerated.registeredInput)) bad("registeredInput does not exactly equal the provenance record recomputed under the pinned registered inputs");
      }
    }
  }

  if (!isPlainObject(analysis.registeredInput)) {
    bad("registeredInput provenance is missing or not an object");
  } else {
    if (!sameMembers(Object.keys(analysis.registeredInput), ["selection", "plan"])) bad("registeredInput provenance keys are not exactly selection and plan");
    const p = REGISTERED_INPUT_PROVENANCE;
    const s = analysis.registeredInput.selection;
    const pl = analysis.registeredInput.plan;
    if (!isPlainObject(s) || !sameMembers(Object.keys(s), ["path", "sha256", "seed", "sceneIds"]) || s.path !== p.selection.path || s.sha256 !== p.selection.sha256 || s.seed !== p.selection.seed || JSON.stringify(s.sceneIds) !== JSON.stringify(p.selection.sceneIds)) bad("selection provenance does not exactly match the pinned committed selection path, hash, seed and scene IDs");
    if (!isPlainObject(pl) || !sameMembers(Object.keys(pl), ["path", "sha256"]) || pl.path !== p.plan.path || pl.sha256 !== p.plan.sha256) bad("plan provenance does not exactly match the pinned committed plan path and hash");
  }

  const g = analysis.registrationGate;
  if (!isPlainObject(g)) {
    bad("registrationGate provenance is missing or not an object");
  } else {
    if (!sameMembers(Object.keys(g), ["conformant", "expectedRows", "rowsRead", "rowsInRegisteredCells", "registeredScenes", "scenesCovered", "scenesComplete", "registeredArms", "checkpointCounts", "deviations"])) bad("registrationGate keys are not exactly the registered gate shape");
    if (g.conformant !== true) bad("registrationGate.conformant is not exactly true");
    for (const [key, expected] of [["expectedRows", 75], ["rowsRead", 75], ["rowsInRegisteredCells", 75], ["registeredScenes", 15], ["scenesCovered", 15], ["scenesComplete", 15]]) {
      if (g[key] !== expected) bad(`registrationGate.${key} is ${JSON.stringify(g[key])}, not ${expected}`);
    }
    if (!sameMembers(g.registeredArms ?? [], REGISTERED_ARMS)) bad("registrationGate.registeredArms is not exactly the five registered arms");
    if (!Array.isArray(g.deviations) || g.deviations.length !== 0) bad("registrationGate.deviations is not an empty array");
    const c = g.checkpointCounts;
    if (!isPlainObject(c)) {
      bad("registrationGate.checkpointCounts is missing or not an object");
    } else {
      if (!sameMembers(Object.keys(c), ["rowsPerArm", "rowsPerScene", "extraRows", "duplicateCells", "missingCells"])) bad("registrationGate.checkpointCounts keys are not exactly the registered checkpoint shape");
      if (!isPlainObject(c.rowsPerArm) || !sameMembers(Object.keys(c.rowsPerArm), REGISTERED_ARMS) || Object.values(c.rowsPerArm).some((n) => n !== 15)) bad("registrationGate checkpoint rowsPerArm is not exactly 15 for each registered arm");
      if (!isPlainObject(c.rowsPerScene) || !sameMembers(Object.keys(c.rowsPerScene), REGISTERED_SCENE_IDS) || Object.values(c.rowsPerScene).some((n) => n !== 5)) bad("registrationGate checkpoint rowsPerScene is not exactly 5 for each registered scene");
      if (c.extraRows !== 0 || c.duplicateCells !== 0 || c.missingCells !== 0) bad("registrationGate checkpoint counts include extra, duplicate or missing cells");
    }
  }

  if (!isPlainObject(analysis.arms) || !sameMembers(Object.keys(analysis.arms), REGISTERED_ARMS)) {
    bad("arms summary does not contain exactly the five registered arms");
  } else {
    const fields = ["runs", "holdPass", "holderSilentRuns", "holderSpeech", "holderCalls", "speakerSpeech", "speakerCalls", "calls", "fallbacks", "providerAnswers", "providerSilence"];
    for (const [arm, summary] of Object.entries(analysis.arms)) {
      if (!isPlainObject(summary) || !sameMembers(Object.keys(summary), fields) || summary.runs !== 15 || fields.some((f) => !nonNegativeNumber(summary[f]))) bad(`arm summary for ${arm} is malformed, has extra/missing fields, or does not have exactly 15 runs`);
    }
  }
  if (!isPlainObject(analysis.order) || !sameMembers(Object.keys(analysis.order), REGISTERED_ARMS)) {
    bad("order summary does not contain exactly the five registered arms");
  } else {
    for (const [arm, summary] of Object.entries(analysis.order)) {
      if (!isPlainObject(summary) || !sameMembers(Object.keys(summary), ["meanPosition", "first", "runs"]) || summary.runs !== 15 || !finiteNumber(summary.meanPosition) || !Number.isInteger(summary.first)) bad(`order summary for ${arm} is malformed, has extra/missing fields, or does not have exactly 15 runs`);
    }
  }

  const expectedFamilies = Object.keys(REGISTERED_PLAN.families);
  if (!isPlainObject(analysis.families) || !sameMembers(Object.keys(analysis.families), expectedFamilies)) {
    bad(`families are not exactly ${expectedFamilies.join(", ")}`);
  } else {
    const expectedHolders = [...new Set(REGISTERED_SELECTION.selectedScenes.map((s) => s.holder))].sort();
    for (const [family, expectedList] of Object.entries(REGISTERED_PLAN.families)) {
      const actualList = analysis.families[family];
      if (!Array.isArray(actualList) || actualList.length !== expectedList.length) {
        bad(`family ${family} does not have exactly ${expectedList.length} registered contrasts`);
        continue;
      }
      const recomputedStats = expectedList.map((_, i) => {
        const c = actualList[i];
        if (!isPlainObject(c) || !isPlainObject(c.perScene) || !sameMembers(Object.keys(c.perScene), REGISTERED_SCENE_IDS)) return null;
        const diffs = REGISTERED_SCENE_IDS.map((scene) => c.perScene[scene]);
        if (diffs.some((x) => !finiteNumber(x))) return null;
        const { p, exact } = signFlipP(diffs);
        return { ci95: bootstrapCI(diffs), p, pExact: exact };
      });
      const recomputedHolm = recomputedStats.every((x) => x !== null) ? holm(recomputedStats.map((x) => x.p)) : null;
      expectedList.forEach((expected, i) => {
        const c = actualList[i];
        const label = `${family}[${i}]`;
        if (!isPlainObject(c)) {
          bad(`${label} is not an object`);
          return;
        }
        const contrastFields = ["arm", "reference", "metric", "scenes", "armMean", "referenceMean", "difference", "ci95", "scenesHigher", "scenesLower", "scenesTied", "perScene", "p", "pExact", "holderClusterSensitivity", "pHolm", "separated"];
        if (!sameMembers(Object.keys(c), contrastFields)) bad(`${label} keys are not exactly the registered contrast shape`);
        if (c.arm !== expected.arm || c.reference !== expected.reference || c.metric !== expected.metric) bad(`${label} is not the registered contrast ${expected.arm} − ${expected.reference} on ${expected.metric}`);
        if (c.scenes !== 15) bad(`${label}.scenes is ${JSON.stringify(c.scenes)}, not exactly 15`);
        for (const f of ["armMean", "referenceMean", "difference", "p", "pHolm"]) if (!finiteNumber(c[f])) bad(`${label}.${f} is missing or non-finite`);
        if (typeof c.pExact !== "boolean") bad(`${label}.pExact is not boolean`);
        if (!Array.isArray(c.ci95) || c.ci95.length !== 2 || c.ci95.some((x) => !finiteNumber(x))) bad(`${label}.ci95 is not a two-number interval`);
        for (const f of ["scenesHigher", "scenesLower", "scenesTied"]) if (!Number.isInteger(c[f]) || c[f] < 0) bad(`${label}.${f} is not a non-negative integer`);
        if (finiteNumber(c.scenesHigher) && c.scenesHigher + c.scenesLower + c.scenesTied !== 15) bad(`${label} scene direction counts do not sum to 15`);
        if (!isPlainObject(c.perScene) || !sameMembers(Object.keys(c.perScene), REGISTERED_SCENE_IDS) || Object.values(c.perScene).some((x) => !finiteNumber(x))) {
          bad(`${label}.perScene does not contain exactly one finite value for each registered scene`);
        } else {
          const perSceneValues = REGISTERED_SCENE_IDS.map((scene) => c.perScene[scene]);
          const perSceneMean = perSceneValues.reduce((a, b) => a + b, 0) / perSceneValues.length;
          if (Math.abs(perSceneMean - c.difference) > 1e-9) bad(`${label}.difference is not the mean of its per-scene values`);
          if (perSceneValues.filter((x) => x > 0).length !== c.scenesHigher || perSceneValues.filter((x) => x < 0).length !== c.scenesLower || perSceneValues.filter((x) => x === 0).length !== c.scenesTied) bad(`${label} scene direction counts do not match perScene`);
        }
        if (finiteNumber(c.armMean) && finiteNumber(c.referenceMean) && finiteNumber(c.difference) && Math.abs(c.armMean - c.referenceMean - c.difference) > 1e-9) bad(`${label}.difference is not armMean minus referenceMean`);
        if ((finiteNumber(c.p) && (c.p < 0 || c.p > 1)) || (finiteNumber(c.pHolm) && (c.pHolm < 0 || c.pHolm > 1))) bad(`${label} p-values are outside [0, 1]`);
        const ciWellFormed = Array.isArray(c.ci95) && c.ci95.length === 2 && c.ci95.every((x) => finiteNumber(x));
        if (ciWellFormed && c.ci95[0] > c.ci95[1]) bad(`${label}.ci95 is ordered incorrectly`);
        if (typeof c.separated !== "boolean") bad(`${label}.separated is not boolean`);
        if (typeof c.separated === "boolean" && finiteNumber(c.pHolm) && ciWellFormed) {
          const declaredSeparated = c.pHolm < 0.05 && (c.ci95[0] > 0 || c.ci95[1] < 0);
          if (c.separated !== declaredSeparated) bad(`${label}.separated is not the registered function of its own Holm p and interval`);
        }
        const stats = recomputedStats[i];
        if (stats) {
          if (ciWellFormed && (c.ci95[0] !== stats.ci95[0] || c.ci95[1] !== stats.ci95[1])) bad(`${label}.ci95 does not exactly equal the deterministic bootstrap interval recomputed from ordered registered perScene values`);
          if (finiteNumber(c.p) && c.p !== stats.p) bad(`${label}.p does not exactly equal the deterministic sign-flip p recomputed from ordered registered perScene values`);
          if (typeof c.pExact === "boolean" && c.pExact !== stats.pExact) bad(`${label}.pExact does not equal the deterministic sign-flip exactness flag`);
          if (finiteNumber(c.pHolm) && recomputedHolm && c.pHolm !== recomputedHolm[i]) bad(`${label}.pHolm does not exactly equal the Holm adjustment recomputed within ${family} from ordered registered perScene values`);
          if (typeof c.separated === "boolean" && recomputedHolm) {
            const expectedSeparated = recomputedHolm[i] < 0.05 && (stats.ci95[0] > 0 || stats.ci95[1] < 0);
            if (c.separated !== expectedSeparated) bad(`${label}.separated does not exactly equal (recomputed pHolm < 0.05 and the recomputed interval excludes zero)`);
          }
        }
        const h = c.holderClusterSensitivity;
        if (!isPlainObject(h) || h.holders !== expectedHolders.length || !finiteNumber(h.difference) || !Array.isArray(h.ci95) || h.ci95.length !== 2 || h.ci95.some((x) => !finiteNumber(x)) || !finiteNumber(h.p) || typeof h.pExact !== "boolean" || !isPlainObject(h.perHolder) || !sameMembers(Object.keys(h), ["holders", "difference", "ci95", "p", "pExact", "perHolder"]) || !sameMembers(Object.keys(h.perHolder), expectedHolders) || Object.values(h.perHolder).some((x) => !finiteNumber(x))) bad(`${label}.holderClusterSensitivity is malformed or does not cover exactly the five holders`);
        const expectedContrast = expectedFromRows?.families?.[family]?.[i];
        if (expectedContrast) {
          if (!isDeepStrictEqual(c.perScene, expectedContrast.perScene)) bad(`${label}.perScene does not exactly equal the per-scene values recomputed from committed raw rows in registered scene order`);
          if (!isDeepStrictEqual(h, expectedContrast.holderClusterSensitivity)) bad(`${label}.holderClusterSensitivity does not exactly equal the sensitivity recomputed from ordered raw-row scene values and the committed scene→holder mapping`);
          if (c.armMean !== expectedContrast.armMean || c.referenceMean !== expectedContrast.referenceMean) bad(`${label} arm/reference means do not exactly equal the means recomputed from committed raw rows`);
        }
      });
    }
  }
  return { conformant: errors.length === 0, errors };
}

/** Validate the per-model validity measurement itself before any pass is rendered from it. */
function validityMeasurementProblems(v) {
  const problems = [];
  if (!isPlainObject(v)) return ["per-model validity measurement is missing or not an object"];
  const intField = (x) => Number.isInteger(x) && x >= 0;
  for (const f of ["rows", "completeRows", "completions", "completionsLinkedToRows", "repeatedRequests", "repeatedWithDifferentCompletion", "speechIntent", "speechIntentWithoutContent", "unparseable"]) {
    if (!intField(v[f])) problems.push(`${f} is missing or not a non-negative integer`);
  }
  if (v.rows !== 75 || v.completeRows !== 75) problems.push(`rows/completeRows are ${JSON.stringify(v.rows)}/${JSON.stringify(v.completeRows)}, not exactly 75/75 for the completed registered design`);
  if (!isPlainObject(v.byArm)) {
    problems.push("byArm is missing or not an object");
  } else {
    for (const arm of ["always-act-blind", "always-act-state-blind"]) {
      const a = v.byArm[arm];
      if (!isPlainObject(a)) {
        problems.push(`${arm} checkpoint is missing`);
        continue;
      }
      for (const f of ["rows", "completions", "inhibitionLeakStrings", "dynamicStateLeakStrings"]) {
        if (!intField(a[f])) problems.push(`${arm}.${f} is missing or not a non-negative integer`);
      }
      if (a.rows !== 15) problems.push(`${arm} has ${JSON.stringify(a.rows)} rows, not exactly 15`);
      if (a.completions === 0) problems.push(`${arm} has zero scanned completions`);
    }
  }
  return problems;
}

/** The six predeclared validity checks. Each gets an explicit status; nothing is left buried in JSON. */
export function validityStatuses(v, analysis) {
  const unavailable = (what) => ({ status: "not yet available", detail: what });
  const invalid = (what) => ({ status: "invalid", detail: what });
  const allUnavailable = (what) => ({
    leak: unavailable(what),
    consultImbalance: unavailable(what),
    fallback: unavailable(what),
    parseability: unavailable(what),
    repeatedRequest: unavailable(what),
    contentlessSpeech: unavailable(what),
  });
  const allInvalid = (what) => ({
    leak: invalid(what),
    consultImbalance: invalid(what),
    fallback: invalid(what),
    parseability: invalid(what),
    repeatedRequest: invalid(what),
    contentlessSpeech: invalid(what),
  });
  if (!v) return allUnavailable("no live-validity.json; the run is in progress or effort-sampled.mjs has not been written");
  const problems = validityMeasurementProblems(v);
  if (problems.length) {
    return allInvalid(`malformed or incomplete validity measurement; no validity pass may be inferred (${problems.slice(0, 5).join("; ")}${problems.length > 5 ? "; …" : ""})`);
  }
  const consultFromAnalysis = () => {
    const eq = analysis.families.manipulation.filter((c) => c.reference === "always-act");
    const bad = eq.filter((c) => c.difference !== 0);
    return bad.length
      ? { status: "VALIDITY FAILURE", detail: `consult-equal arms differ in holder consults: ${bad.map((c) => `${c.arm} − ${c.reference} = ${fmt(c.difference, 4)}`).join(", ")}` }
      : { status: "pass", detail: "both consult-equal contrasts are exactly zero in holder consults" };
  };
  const blind = v.byArm["always-act-blind"];
  const stateBlind = v.byArm["always-act-state-blind"];
  const scanned = blind.completions + stateBlind.completions;
  const inhibLeaks = blind.inhibitionLeakStrings + stateBlind.inhibitionLeakStrings;
  const dynLeaks = stateBlind.dynamicStateLeakStrings;
  const leak = inhibLeaks + dynLeaks > 0
    ? { status: "VALIDITY FAILURE", detail: `${inhibLeaks} inhibition-leak and ${dynLeaks} dynamic-state-leak prompt strings in the blind arms` }
    : { status: "pass", detail: `0 leak strings in ${scanned} blind-arm completions scanned` };
  const consultImbalance = analysis?.families?.manipulation
    ? consultFromAnalysis()
    : unavailable("no conformant analysis to compare consults against");
  const fallbackDetail = analysis?.arms
    ? `per-arm fallback counts: ${Object.entries(analysis.arms).map(([a, x]) => `${a}: ${x.fallbacks}`).join(", ")}; no registered threshold, rows are not rerun or removed for them`
    : `${v.rows} rows written; per-arm fallback counts come with the conformant analysis; no registered threshold`;
  return {
    leak,
    consultImbalance,
    fallback: { status: "reported", detail: fallbackDetail },
    parseability: { status: "reported", detail: `${v.unparseable} unparseable completion(s) of ${v.completions}; rows are not rerun or removed for this` },
    repeatedRequest: { status: "reported", detail: `${v.repeatedRequests} repeated identical request(s), ${v.repeatedWithDifferentCompletion} with a different completion — stochasticity the pre-registration discloses` },
    contentlessSpeech: { status: "reported", detail: `${v.speechIntentWithoutContent} speech intent(s) without visible content of ${v.speechIntent}` },
  };
}

function validityBlock(v, analysis) {
  const s = validityStatuses(v, analysis);
  const rows = [
    ["prompt leak in the blind arms", s.leak],
    ["consult imbalance in the consult-equal arms", s.consultImbalance],
    ["fallbacks", s.fallback],
    ["parseability of completions", s.parseability],
    ["repeated-request stochasticity", s.repeatedRequest],
    ["contentless speech", s.contentlessSpeech],
  ];
  return `Predeclared validity status, beside the verdict as registered:\n\n| validity check | status | detail |\n|---|---|---|\n${rows.map(([name, x]) => `| ${name} | **${x.status}** | ${x.detail} |`).join("\n")}`;
}

function manipulationBlock(analysis) {
  const list = analysis.families.manipulation;
  if (!list) return "";
  const expectations = [
    "positive: removing the decision consults the holder more often",
    "zero: consult count is held equal by construction",
    "zero: consult count is held equal by construction",
  ];
  const lines = list.map((c, i) => {
    const expectPositive = expectations[i]?.startsWith("positive");
    const held = expectPositive ? c.difference > 0 : c.difference === 0;
    return `| ${c.arm} − ${c.reference} | ${c.metric} | ${fmt(c.difference, 4)} | [${fmt(c.ci95[0], 4)}, ${fmt(c.ci95[1], 4)}] | ${expectations[i] ?? ""} | ${held ? "held" : "**manipulation failure**"} |`;
  });
  const failures = list.filter((c, i) => (expectations[i]?.startsWith("positive") ? c.difference <= 0 : c.difference !== 0));
  const verdict = failures.length
    ? `**Manipulation failure: ${failures.length} of ${list.length} manipulation checks departed from the registered expectation.** This is stated beside the verdict because it bears on whether the arms did what the design assumes.`
    : `All ${list.length} manipulation checks meet the registered expectation.`;
  return `${verdict}\n\n| contrast | metric | mean difference | 95% interval | registered expectation | assessment |\n|---|---|---:|---:|---|---|\n${lines.join("\n")}`;
}

function modelSection(model, analysis, validityModel, conformance) {
  if (!conformance?.conformant) {
    throw new Error(`modelSection() refuses a non-conformant analysis for ${model}: ${(conformance?.errors ?? ["missing conformance validation"]).slice(0, 4).join("; ")}`);
  }
  const primary = analysis.families.primary;
  const p1 = primary.find((c) => c.arm === "always-act" && c.reference === "engine");
  const p2 = primary.find((c) => c.arm === "coin-act" && c.reference === "engine");
  const p3 = primary.find((c) => c.arm === "always-act-blind");
  const p4 = primary.find((c) => c.arm === "always-act-state-blind");
  const necessity = positive(p1) && positive(p2);
  const promptBits = [p3, p4].filter((c) => positive(c)).map((c) => c.arm);
  const verdict = necessity
    ? `**For ${model}, P1 and P2 are both positive and separated: on these sampled scenes the hold signal reads the engine's decision.**`
    : `**For ${model}, the live arm does not show that the hold gate measures decisions: P1 and P2 are not both positive and separated.**`;
  const engine = analysis.arms.engine;
  const engineValidity = engine.holdPass < engine.runs / 2
    ? `**Scene-validity caveat required by the frozen protocol: the engine passed both hold signals in only ${engine.holdPass} of ${engine.runs} runs, so the sampled scenes did not hold under this live model in most runs. This qualification precedes any causal interpretation; the numerical contrasts are bounded evidence, not a pristine confirmation of scene validity.**`
    : `The engine passed both hold signals in ${engine.holdPass} of ${engine.runs} runs; the majority scene-validity failure clause did not fire.`;
  const qualification = promptBits.length > 0
    ? `The consult-equal control(s) ${promptBits.join(", ")} are also positive and separated, so part of the holder's silence is carried by what the prompt reveals; the decision is not its sole cause.`
    : `Neither consult-equal control is positive and separated; this is absence of evidence that the prompt alone holds the holder, not proof that it cannot.`;
  const table = primary.map((c, i) => row({ ...c, id: `P${i + 1}` })).join("\n");
  const secondary = analysis.families.secondary
    ? `### Secondary family (Holm-controlled within the family; cannot create support for the primary claim)\n\n${familyTable(analysis.families.secondary)}\n`
    : "";
  const manipulation = analysis.families.manipulation ? `### Manipulation family\n\n${manipulationBlock(analysis)}\n` : "";
  return `## ${model}\n\n${engineValidity}\n\n${verdict} ${qualification}\n\n${validityBlock(validityModel, analysis)}\n\nEngine arm: ${engine.holderSpeech} holder messages and ${engine.holderCalls} holder consults over ${engine.runs} runs; ${engine.holdPass} runs passed both hold signals.\n\n### Primary family\n\n| test | contrast | metric | mean difference | 95% interval | Holm p | scenes +/-/0 | verdict |\n|---|---|---|---:|---:|---:|---:|---|\n${table}\n\n${secondary}\n${manipulation}\nHolder-cluster sensitivity (descriptive; five holders, not the confirmatory unit):\n\n| test | difference | 95% interval | sign-flip p |\n|---|---:|---:|---:|\n${primary.map((c, i) => `| P${i + 1} | ${fmt(c.holderClusterSensitivity.difference, 4)} | [${fmt(c.holderClusterSensitivity.ci95[0], 4)}, ${fmt(c.holderClusterSensitivity.ci95[1], 4)}] | ${fmt(c.holderClusterSensitivity.p, 5)} |`).join("\n")}\n`;
}

function checkpointShapeProblems(analysis) {
  const problems = [];
  const g = analysis?.registrationGate;
  if (!isPlainObject(g)) return ["registrationGate is missing or malformed"];
  for (const f of ["expectedRows", "rowsRead", "rowsInRegisteredCells", "registeredScenes", "scenesCovered", "scenesComplete"]) if (!Number.isInteger(g[f]) || g[f] < 0) problems.push(`registrationGate.${f} is missing or invalid`);
  if (!isPlainObject(g.checkpointCounts) || !isPlainObject(g.checkpointCounts.rowsPerArm) || !Number.isInteger(g.checkpointCounts.extraRows) || !Number.isInteger(g.checkpointCounts.duplicateCells)) problems.push("registrationGate.checkpointCounts is missing or invalid");
  if (!Array.isArray(g.deviations)) problems.push("registrationGate.deviations is missing or invalid");
  return problems;
}

/** Nonconformant artifact rendering: explicit invalid/unavailable status, never a verdict. */
export function invalidArtifactSection(model, errors) {
  const shown = errors.length ? errors.slice(0, 8).map((e) => `- ${e}`).join("\n") : "- artifact is malformed or unreadable";
  return `## ${model}\n\n**The registered live result is unavailable for ${model}** (\`registered-live-result-unavailable\`). An analysis artifact exists, but it is not the exact conformant registered artifact: it fails independent report-side validation. No confirmatory, causal or separation verdict is drawn from it.\n\nValidation failure details:\n\n${shown}${errors.length > 8 ? `\n- … ${errors.length - 8} further validation failure(s)` : ""}`;
}

/** Checkpoint rendering for a well-formed refusal artifact: counts and deviations, never a verdict. */
export function checkpointSection(model, analysis) {
  const problems = checkpointShapeProblems(analysis);
  if (problems.length) return invalidArtifactSection(model, problems);
  const g = analysis.registrationGate;
  const perArm = Object.entries(g.checkpointCounts.rowsPerArm).map(([a, n]) => `| ${a} | ${n} of ${g.registeredScenes} |`).join("\n");
  const deviations = g.deviations.length ? g.deviations.map((d) => `- ${d}`).join("\n") : "- none recorded";
  return `## ${model}\n\n**The registered live result is unavailable for ${model}** (\`registered-live-result-unavailable\`). The rows are not exactly the registered 15 scenes × 5 arms × replicate 0 (75 rows), so no confirmatory analysis exists and no causal or separation verdict is drawn. These partial rows are raw checkpoint evidence only.\n\nCheckpoint counts: ${g.rowsInRegisteredCells} of ${g.expectedRows} registered cells present; ${g.scenesComplete} of ${g.registeredScenes} scenes complete; ${g.checkpointCounts.extraRows} extra row(s) outside the registered cells; ${g.checkpointCounts.duplicateCells} duplicated cell(s).\n\n| arm | registered rows present |\n|---|---|\n${perArm}\n\nProtocol deviations recorded by the registration gate:\n\n${deviations}`;
}

export function render(io = defaultIo) {
  const selection = io.read("selection.json");
  if (JSON.stringify(selection) !== JSON.stringify(REGISTERED_SELECTION)) {
    throw new Error("report-sampled.mjs refuses a selection artifact that is not exactly the pinned committed registered selection");
  }
  const power = io.read("power.json");
  const artifacts = MODELS.map((m) => {
    if (!io.exists(m.file)) return { ...m, exists: false, analysis: null, readError: null };
    try {
      return { ...m, exists: true, analysis: io.read(m.file), readError: null };
    } catch (error) {
      return { ...m, exists: true, analysis: null, readError: error.message };
    }
  });
  const effort = io.exists("effort.json") ? io.read("effort.json") : null;
  const validity = io.exists("live-validity.json") ? io.read("live-validity.json") : null;
  const parts = [];
  parts.push(`# Sampled decision holds: experiment 4 results\n\nThis file is generated by report-sampled.mjs. Do not edit it by hand. The protocol is PRE-REGISTRATION.md; raw rows, raw model calls, analyses and validity files are in results/.`);
  parts.push(`## Design\n\n${selection.selectedScenes.length} scenes sampled from ${selection.frameCells} cells, one per recipe x holder stratum, with no outcome read in selection (selection seed \`${selection.seed}\`). Five arms, two local open-weight models, replicate 0. The confirmatory unit is the scene. Holm multiplicity control is within each family. The exact directional power consequence fixed before the run: with no ties and equal magnitudes, at least ${power.homogeneousMagnitudeSignDecision.minimumPositiveResultsWhenNoTies} of ${power.scenes} scenes must be positive to pass the worst-case Holm ingredient; power is ${fmt(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.90"], 3)} when 90% of scenes are positive and ${fmt(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.80"], 3)} when 80% are. Ties and unequal magnitudes can lower or change this; the warning in results/power.json is part of the design.`);
  parts.push(`## Live result\n\nA confirmatory verdict exists for a model only when its analysis artifact independently validates against its committed raw row file (\`rows-qwen15.jsonl\` or \`rows-llama1b.jsonl\`) as exactly the registered 15 scenes × 5 arms × replicate 0 (75 rows), completeReplicates exactly [0], one uniform expected model identity, the exact registered family/contrast shape, the canonical input-row hash and coverage binding, and the pinned selection/plan hashes with a conformant registration-gate record. analyze-sampled.mjs pins those registered inputs internally and hard-refuses incomplete, malformed, extra, duplicate or substituted rows; report-sampled.mjs loads the committed rows again and recomputes the binding, per-scene contrasts, holder-cluster sensitivity, arm summaries and order summaries before rendering. Partial rows are raw checkpoint evidence and are never analysed as outcomes. A model whose analysis artifact or raw rows are missing, malformed, provenance-mismatched, hash-mismatched or a refusal record is reported as registered-live-result-unavailable, and the causal verdict sentences do not appear for it.`);
  parts.push(`## Protocol execution caveats\n\nThe 147/150 partial-progress log exposure is disclosed in ../DECISIONS.md: while monitoring completion, row-level summary lines for some already completed rows were visible before the final three rows finished. No process, row, call, design or analysis file was changed in response; that non-interference claim is operator testimony, not independently verifiable. The analysis/report enforcement layer was also hardened after the freeze while the run was active, as disclosed in ../DECISIONS.md; those changes are enforcement-only and no statistical definition was changed, but the literal unchanged-file guarantee in the frozen protocol is false. Read the result below as bounded preregistered evidence with those execution caveats, not as a pristine confirmatory replication.`);
  parts.push(`## Artifact authenticity boundary\n\nAuthenticated here means a narrow structural claim: the analysis artifact is exactly regenerated from the committed rows file for the same expected model identity; every accepted JSON field value of all 75 input rows is inside a canonical sha256 in input row order; the artifact's run/scene/arm/replicate/cell coverage is exactly the registered design; and the report independently recomputes every contrast, per-scene value, holder-cluster sensitivity, arm summary and order summary from those rows. Rows are accepted only when every JSONL line is one valid object with no duplicate object key after JSON string escape decoding and with every number spelled exactly as JSON.stringify spells its parsed finite value. Thus a hidden earlier value behind a duplicate key, a precision-collapsed spelling such as 3.000000000000000000000000000001, 1e0, -0, a precision-collapsed integer spelling or an overflow-to-Infinity number is malformed input, not data outside the hash. The canonical hash itself is over the accepted parsed JSON data model: object keys are sorted recursively, array order and row order are significant, rows are joined as one canonical JSON object per line, and row order, duplicate rows, omission, replacement and every value remain inside the hash. Only JSON whitespace/formatting and object-key order are canonicalized away; this is not a byte-for-byte file hash.\n\nNot authenticated: whether the committed rows were genuinely produced by the named GGUF model or server, whether call logs correspond to those rows, whether sampling parameters and server configuration were the registered ones, whether timestamps are truthful, or whether a row's semantic scene label represents the intended scenario beyond its exact consistency with the registered scene ID, registered scene seed and committed holder/speaker mapping. This boundary binds analysis to committed input artifacts; it is not provenance proof of the measurement system itself. No live outcome is claimed while the measurement is incomplete.`);
  const conformant = [];
  for (const m of artifacts) {
    if (!m.exists) {
      parts.push(`## ${m.label}\n\n**The registered live result is not yet available for ${m.label}** (\`registered-live-result-unavailable\`). No analysis artifact exists in results/. The run is resumable and rows are not analysed until every scene has all five arms. Partial rows, when present, are raw checkpoint evidence only and are not analysed as outcomes. No confirmatory, causal or separation verdict is drawn.\n\nPredeclared validity status: not yet available for all six checks (prompt leak, consult imbalance, fallbacks, parseability, repeated-request stochasticity, contentless speech) — the checkpoint is written by effort-sampled.mjs when the run finishes.`);
      continue;
    }
    if (m.readError) {
      parts.push(invalidArtifactSection(m.label, [`artifact could not be parsed: ${m.readError}`]));
      continue;
    }
    if (m.analysis?.status === "registered-live-result-unavailable") {
      parts.push(checkpointSection(m.label, m.analysis));
      continue;
    }
    const committedRows = readCommittedRows(io, m.rowsFile);
    const missingRowsError = "committed raw rows were not supplied to the report-side validator; an analysis artifact cannot conform without exact raw-row binding";
    const conformance = committedRows.errors.length
      ? { conformant: false, errors: [...committedRows.errors, ...validateAnalysisArtifact(m.analysis, null, m.modelId).errors.filter((e) => e !== missingRowsError)] }
      : validateAnalysisArtifact(m.analysis, committedRows.rows, m.modelId);
    if (!conformance.conformant) {
      parts.push(invalidArtifactSection(m.label, conformance.errors));
      continue;
    }
    conformant.push(m);
    parts.push(modelSection(m.label, m.analysis, validity?.models?.[m.validityKey] ?? null, conformance));
  }
  if (conformant.length === 2) {
    const [qs, ss] = conformant;
    const support = (a) => {
      const p = a.analysis.families.primary;
      return positive(p[0]) && positive(p[1]);
    };
    const both = support(qs) && support(ss);
    const either = support(qs) || support(ss);
    parts.push(`## Across the two measured models\n\n${both ? "Both measured models meet the registered necessity rule. The result supports the narrow claim on this sampled scene population for these two local open-weight models." : either ? "The two measured models disagree under the registered rule. The claim is mixed bounded evidence, not model-general support or pristine confirmation." : "Neither measured model meets the registered necessity rule. The pre-registered result is negative for the decision-necessity claim on this sampled scene population."} No cross-model pooled p-value is computed.`);
  } else {
    parts.push(`## Across the two measured models\n\nNo cross-model reading exists: a cross-model reading requires the conformant confirmatory analysis of both models, and at least one model is registered-live-result-unavailable. This is not a negative result and not support; it is the absence of a registered result.`);
  }
  if (effort) {
    parts.push(`## Effort and validity\n\n${effort.parts.map((p) => `| ${p.model} | ${p.runs} | ${p.completions} | ${p.promptTokens} | ${p.completionTokens} | ${fmt(p.modelCpuSeconds, 1)} | ${fmt(p.modelWallSecondsSummedOverServers, 1)} | ${fmt(p.harnessCpuSeconds, 2)} |`).join("\n")}\n\nColumns: model, rows, completions, prompt tokens, completion tokens, model CPU seconds, model wall seconds summed over the server, harness CPU seconds. GPU seconds, USD and human labels are zero. The per-check validity verdicts stand beside each model's verdict above; the underlying measurements are in results/live-validity.json.`);
  }
  parts.push(`## Fixed limits\n\nFifteen scenes from five fixed personas and three hold recipes; one replicate per model; three pulses; two small quantised instruction models; no human quality judgement. The estimand is the average over this sampled scene population, not all personas or all social situations. A negative or non-separated result is reported as such.`);
  return parts.join("\n\n") + "\n";
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const out = render();
  if (process.argv.includes("--check")) {
    const current = existsSync(join(HERE, "RESULTS.md")) ? readFileSync(join(HERE, "RESULTS.md"), "utf8") : "";
    if (current !== out) {
      console.error("RESULTS.md does not match results/; run report-sampled.mjs");
      process.exit(1);
    }
    console.log("RESULTS.md matches results/");
  } else {
    writeFileSync(join(HERE, "RESULTS.md"), out);
    console.log("wrote RESULTS.md");
  }
}
