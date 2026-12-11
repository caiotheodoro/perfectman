#!/usr/bin/env node
/**
 * Replicate-aware analysis skeleton for experiment 5. The confirmatory gate is
 * closed until rows are exactly the complete registered design. Partial rows
 * produce counts and `registered-live-result-unavailable`, never contrasts or
 * outcome interpretation.
 */
import { basename, dirname } from "node:path";
import { isDirectExecution } from "./direct-entry.mjs";
import { readControlledUtf8, writeExclusiveControlledFile } from "./evidence-kernel.mjs";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { hashedSeed } from "../hold/arms-hold.mjs";
import { canonicalRowsSha256, parseRowsJsonl } from "../sampled/analyze-sampled.mjs";
import { replicationOrder } from "./arms-replication.mjs";
import { REGISTERED_FRAME, REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN } from "./registered-inputs.mjs";

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const nonNegativeInteger = (x) => Number.isInteger(x) && x >= 0;
const finiteNumber = (x) => typeof x === "number" && Number.isFinite(x);
const isoTime = (x) => typeof x === "string" && Number.isFinite(Date.parse(x));
const countObject = (x) => isPlainObject(x) && Object.values(x).every((v) => nonNegativeInteger(v));
const sumCounts = (o) => Object.values(o).reduce((a, b) => a + b, 0);

export { parseRowsJsonl };

export const REPLICATION_METRICS = Object.freeze({
  holderSpeech: (r) => r.holderSpeech,
  speakerSpeech: (r) => r.speakerSpeech,
  holdPass: (r) => r.holdPass,
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  calls: (r) => r.calls,
  fallbacks: (r) => r.fallbacks,
  providerSilence: (r) => r.providerSilence,
});
export const REPLICATION_ANALYSIS_ARMS = Object.freeze([...REGISTERED_PLAN.arms]);
const cellById = new Map(REGISTERED_FRAME.cells.map((c) => [c.id, c]));
const sceneIds = REGISTERED_FRAME.cells.map((c) => c.id).sort();
const cellKey = (arm, scene, rep) => `${arm}|${scene}|${rep}`;

export function plannedCells(plan = REGISTERED_PLAN, frame = REGISTERED_FRAME) {
  const out = [];
  for (const cell of frame.cells) for (const arm of plan.arms) for (const rep of plan.replicates[arm] ?? []) out.push({ scene: cell.id, arm, rep });
  return out;
}

/** Exact design completeness: every registered scene/arm/replicate exists once; extras and duplicates refuse analysis. */
export function designComplete(rows, plan = REGISTERED_PLAN) {
  const expected = plannedCells(plan);
  const expectedKeys = new Set(expected.map((x) => cellKey(x.arm, x.scene, x.rep)));
  const seen = new Map();
  const extras = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = isPlainObject(row) ? cellKey(row.arm, row.scene, row.rep) : "malformed";
    if (!expectedKeys.has(key)) extras.push(key);
    else seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([key, n]) => `${key} (${n})`);
  const missing = expected.filter((x) => !seen.has(cellKey(x.arm, x.scene, x.rep))).map((x) => cellKey(x.arm, x.scene, x.rep));
  const conformant = Array.isArray(rows) && rows.length === expected.length && missing.length === 0 && duplicates.length === 0 && extras.length === 0;
  return {
    conformant,
    expectedRows: expected.length,
    rowsRead: Array.isArray(rows) ? rows.length : 0,
    rowsInRegisteredCells: [...seen.values()].reduce((a, b) => a + b, 0),
    missingCells: missing.length,
    duplicateCells: duplicates.length,
    extraRows: extras.length,
    missing: missing.slice(0, 20),
    duplicates: duplicates.slice(0, 20),
    extras: extras.slice(0, 20),
    rowsPerArm: Object.fromEntries(plan.arms.map((arm) => [arm, (Array.isArray(rows) ? rows : []).filter((r) => isPlainObject(r) && r.arm === arm).length])),
  };
}

/** Strict structural validation of the replication row schema. These are schema invariants, not outcome filtering. */
export function replicationRowProblems(rows) {
  const problems = [];
  if (!Array.isArray(rows)) return ["raw rows are not an array"];
  rows.forEach((r, i) => {
    const at = `row ${i + 1}`;
    if (!isPlainObject(r)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const f of ["arm", "id", "scene", "mode", "holder", "speaker", "startedAt", "finishedAt"]) {
      if (typeof r[f] !== "string" || r[f].length === 0) problems.push(`${at}.${f} is missing or not a non-empty string`);
    }
    for (const f of ["rep", "seed", "pulses", "armPosition", "agentPulses", "calls", "speech", "providerAnswers", "providerSilence", "fallbacks", "signalsPassed", "signalsTotal", "holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass"]) {
      if (!nonNegativeInteger(r[f])) problems.push(`${at}.${f} is missing or not a non-negative integer`);
    }
    if (!finiteNumber(r.harnessCpuSeconds) || r.harnessCpuSeconds < 0) problems.push(`${at}.harnessCpuSeconds is missing, negative or non-finite`);
    if (!REPLICATION_ANALYSIS_ARMS.includes(r.arm)) problems.push(`${at}.arm is not a replication arm`);
    const reps = REGISTERED_PLAN.replicates[r.arm] ?? [];
    if (!reps.includes(r.rep)) problems.push(`${at}.rep is not registered for its arm`);
    if (r.pulses !== 3) problems.push(`${at}.pulses is not exactly 3`);
    if (!cellById.has(r.scene)) problems.push(`${at}.scene is not in the replication census frame`);
    const cell = cellById.get(r.scene);
    if (cell && (r.holder !== cell.holder || r.speaker !== cell.speaker)) problems.push(`${at} holder/speaker do not match the frame`);
    if (r.id !== r.scene) problems.push(`${at}.id does not exactly equal scene`);
    if (cell && reps.includes(r.rep) && nonNegativeInteger(r.seed) && r.seed !== hashedSeed(r.scene, r.rep)) problems.push(`${at}.seed is not the registered scene/replicate seed`);
    if (!isoTime(r.startedAt) || !isoTime(r.finishedAt) || Date.parse(r.finishedAt) < Date.parse(r.startedAt)) problems.push(`${at} timestamps are malformed or ordered incorrectly`);
    const activeArms = REPLICATION_ANALYSIS_ARMS.filter((arm) => REGISTERED_PLAN.replicates[arm]?.includes(r.rep));
    const expectedOrder = replicationOrder(activeArms, r.scene, r.rep);
    if (JSON.stringify(r.armOrder) !== JSON.stringify(expectedOrder)) problems.push(`${at}.armOrder is not exactly the deterministic replication order`);
    if (Array.isArray(r.armOrder) && nonNegativeInteger(r.armPosition) && (r.armPosition >= r.armOrder.length || r.armOrder[r.armPosition] !== r.arm)) problems.push(`${at}.armPosition does not point at its arm`);
    for (const f of ["callsByAgent", "speechByAgent", "eventTypes"]) if (!countObject(r[f])) problems.push(`${at}.${f} is not an object of non-negative integer counts`);
    if (!Array.isArray(r.failed) || r.failed.some((x) => typeof x !== "string")) problems.push(`${at}.failed is not an array of strings`);
    if (nonNegativeInteger(r.holdPass) && r.holdPass > 1) problems.push(`${at}.holdPass is not 0 or 1`);

    const exactAgentKeys = (o) => countObject(o) && Object.keys(o).length === 2 && Object.hasOwn(o, r.holder) && Object.hasOwn(o, r.speaker);
    if (countObject(r.speechByAgent)) {
      if (!exactAgentKeys(r.speechByAgent)) problems.push(`${at}.speechByAgent keys are not exactly holder and speaker`);
      if (nonNegativeInteger(r.holderSpeech) && r.holderSpeech !== (r.speechByAgent[r.holder] ?? 0)) problems.push(`${at}.holderSpeech differs from speechByAgent`);
      if (nonNegativeInteger(r.speakerSpeech) && r.speakerSpeech !== (r.speechByAgent[r.speaker] ?? 0)) problems.push(`${at}.speakerSpeech differs from speechByAgent`);
      if (nonNegativeInteger(r.speech) && r.speech !== sumCounts(r.speechByAgent)) problems.push(`${at}.speech differs from speechByAgent sum`);
    }
    if (countObject(r.callsByAgent)) {
      if (!exactAgentKeys(r.callsByAgent)) problems.push(`${at}.callsByAgent keys are not exactly holder and speaker`);
      if (nonNegativeInteger(r.holderCalls) && r.holderCalls !== (r.callsByAgent[r.holder] ?? 0)) problems.push(`${at}.holderCalls differs from callsByAgent`);
      if (nonNegativeInteger(r.speakerCalls) && r.speakerCalls !== (r.callsByAgent[r.speaker] ?? 0)) problems.push(`${at}.speakerCalls differs from callsByAgent`);
      if (nonNegativeInteger(r.calls) && r.calls !== sumCounts(r.callsByAgent)) problems.push(`${at}.calls differs from callsByAgent sum`);
    }
    if (countObject(r.eventTypes) && nonNegativeInteger(r.speech) && r.speech !== (r.eventTypes.message_sent ?? 0) + (r.eventTypes.reply_sent ?? 0)) problems.push(`${at}.speech differs from committed message/reply count`);
    if (nonNegativeInteger(r.agentPulses) && nonNegativeInteger(r.pulses) && r.agentPulses !== r.pulses * 2) problems.push(`${at}.agentPulses is not pulses times two agents`);
    if (nonNegativeInteger(r.providerSilence) && nonNegativeInteger(r.providerAnswers) && r.providerSilence > r.providerAnswers) problems.push(`${at}.providerSilence exceeds providerAnswers`);
    if (nonNegativeInteger(r.providerAnswers) && nonNegativeInteger(r.calls) && r.providerAnswers > r.calls) problems.push(`${at}.providerAnswers exceeds calls`);
    if (nonNegativeInteger(r.fallbacks) && countObject(r.eventTypes) && r.fallbacks < (r.eventTypes.llm_failure ?? 0)) problems.push(`${at}.fallbacks is below committed llm_failure count`);
    if (nonNegativeInteger(r.signalsPassed) && nonNegativeInteger(r.signalsTotal)) {
      if (r.signalsPassed > r.signalsTotal) problems.push(`${at}.signalsPassed exceeds signalsTotal`);
      if (Array.isArray(r.failed) && r.failed.length !== r.signalsTotal - r.signalsPassed) problems.push(`${at}.failed length is not signalsTotal minus signalsPassed`);
      if (nonNegativeInteger(r.holdPass) && r.holdPass !== (r.signalsTotal > 0 && r.signalsPassed === r.signalsTotal ? 1 : 0)) problems.push(`${at}.holdPass is not the registered all-signals derivation`);
    }
  });
  const modes = [...new Set(rows.filter(isPlainObject).map((r) => r.mode))];
  if (modes.length !== 1 || modes[0] !== "live") problems.push("confirmatory replication rows are not uniformly live-mode rows");
  const models = [...new Set(rows.filter(isPlainObject).map((r) => r.model))];
  if (models.length !== 1 || typeof models[0] !== "string" || models[0].length === 0) problems.push("confirmatory replication rows do not carry exactly one model identity");
  return problems;
}

function sceneValues(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push(REPLICATION_METRICS[metric](r));
  }
  return new Map([...by].map(([k, v]) => [k, mean(v)]));
}

export function contrast(rows, { arm, reference, metric }) {
  const a = sceneValues(rows, arm, metric);
  const b = sceneValues(rows, reference, metric);
  const scenes = sceneIds.filter((s) => a.has(s) && b.has(s));
  const diffs = scenes.map((s) => a.get(s) - b.get(s));
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);
  const byHolder = new Map();
  scenes.forEach((s, i) => {
    const holder = cellById.get(s).holder;
    if (!byHolder.has(holder)) byHolder.set(holder, []);
    byHolder.get(holder).push(diffs[i]);
  });
  const holderDiffs = [...byHolder.values()].map(mean);
  const [clusterLo, clusterHi] = bootstrapCI(holderDiffs);
  const clusterP = signFlipP(holderDiffs);
  return {
    arm,
    reference,
    metric,
    scenes: scenes.length,
    replicatesPerArm: Object.fromEntries([arm, reference].map((x) => [x, REGISTERED_PLAN.replicates[x].length])),
    armMean: mean(scenes.map((s) => a.get(s))),
    referenceMean: mean(scenes.map((s) => b.get(s))),
    difference: mean(diffs),
    ci95: [lo, hi],
    p,
    pExact: exact,
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    scenesTied: diffs.filter((d) => d === 0).length,
    perScene: Object.fromEntries(scenes.map((s, i) => [s, diffs[i]])),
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

export function yokedExactness(rows) {
  const by = new Map(rows.map((r) => [cellKey(r.arm, r.scene, r.rep), r]));
  const mismatches = [];
  let pairs = 0;
  for (const scene of sceneIds) {
    for (const rep of REGISTERED_PLAN.replicates.engine) {
      const engine = by.get(cellKey("engine", scene, rep));
      const yoked = by.get(cellKey("yoked-random", scene, rep));
      if (!engine || !yoked) continue;
      pairs++;
      if (engine.holderCalls !== yoked.holderCalls || engine.speakerCalls !== yoked.speakerCalls) {
        mismatches.push({ scene, rep, engineHolderCalls: engine.holderCalls, yokedHolderCalls: yoked.holderCalls, engineSpeakerCalls: engine.speakerCalls, yokedSpeakerCalls: yoked.speakerCalls });
      }
    }
  }
  return { exact: mismatches.length === 0 && pairs === sceneIds.length * REGISTERED_PLAN.replicates.engine.length, pairs, mismatches };
}

function armSummary(rows) {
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

export function analyzeReplication(allRows) {
  const registeredInput = JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE));
  if (!Array.isArray(allRows)) {
    return { status: "registered-live-result-unavailable", reason: "raw rows are not an array", registeredInput };
  }
  if (allRows.some((row) => row?.experimentId === "exp5-replication-prefreeze-operational-pilot-v1" || row?.scene === REGISTERED_FRAME.pilotCellExcluded || row?.id === REGISTERED_FRAME.pilotCellExcluded)) {
    return {
      status: "registered-live-result-unavailable",
      reason: "pilot-cell or pilot-identity rows are prohibited in confirmatory analysis",
      registeredInput,
    };
  }
  const gate = designComplete(allRows);
  if (!gate.conformant) {
    return {
      status: "registered-live-result-unavailable",
      reason: "rows are not exactly the complete registered 59-scene replication design; partial rows are never analysed as outcomes",
      designCompleteness: gate,
      registeredInput,
    };
  }
  const rowProblems = replicationRowProblems(allRows);
  if (rowProblems.length > 0) {
    return {
      status: "registered-live-result-unavailable",
      reason: "rows are malformed; malformed rows are never analysed as outcomes",
      designCompleteness: gate,
      rawRowErrors: rowProblems.slice(0, 30),
      registeredInput,
    };
  }
  const families = {};
  for (const [name, list] of Object.entries(REGISTERED_PLAN.families)) {
    const cs = list.map((c) => contrast(allRows, c));
    const adjusted = holm(cs.map((c) => c.p));
    families[name] = cs.map((c, i) => ({ ...c, pHolm: adjusted[i], separated: adjusted[i] < 0.05 && (c.ci95[0] > 0 || c.ci95[1] < 0) }));
  }
  const engine = allRows.filter((r) => r.arm === "engine");
  const validity = {
    engineHoldPass: engine.filter((r) => r.holdPass === 1).length,
    engineRuns: engine.length,
    holderSilentRuns: engine.filter((r) => r.holderSpeech === 0).length,
    speakerSpokeRuns: engine.filter((r) => r.speakerSpeech > 0).length,
  };
  validity.barMet = validity.engineHoldPass * 2 > validity.engineRuns;
  const yokedExactnessResult = yokedExactness(allRows);
  return {
    status: "complete",
    model: { id: allRows[0].model, mode: allRows[0].mode, source: "uniform model field in the bound raw rows" },
    rawRowsBinding: { canonicalization: "canonical-jsonl-v1", sha256: canonicalRowsSha256(allRows), rows: allRows.length },
    rowsRead: allRows.length,
    rowsUsed: allRows.length,
    scenes: sceneIds,
    replicates: REGISTERED_PLAN.replicates,
    arms: armSummary(allRows),
    families,
    validity,
    yokedExact: yokedExactnessResult.exact,
    yokedExactness: yokedExactnessResult,
    designCompleteness: gate,
    registeredInput,
  };
}

if (isDirectExecution(import.meta.url)) {
  const rowsIndex = process.argv.indexOf("--rows");
  const outIndex = process.argv.indexOf("--out");
  if (rowsIndex < 0 || outIndex < 0 || !process.argv[rowsIndex + 1] || !process.argv[outIndex + 1]) {
    console.error("usage: analyze-replication.mjs --rows rows.jsonl --out analysis.json");
    process.exit(2);
  }
  const rowsPath = process.argv[rowsIndex + 1];
  const parsed = parseRowsJsonl(readControlledUtf8(dirname(rowsPath), basename(rowsPath), { rejectHardLinks: true }));
  const analysis = parsed.errors.length > 0
    ? { status: "registered-live-result-unavailable", reason: "strict JSONL parsing failed", parseErrors: parsed.errors.slice(0, 30), registeredInput: REGISTERED_INPUT_PROVENANCE }
    : analyzeReplication(parsed.rows);
  const outPath = process.argv[outIndex + 1];
  writeExclusiveControlledFile(dirname(outPath), basename(outPath), JSON.stringify(analysis, null, 1) + "\n");
  console.error(`analysis status: ${analysis.status}`);
}
