#!/usr/bin/env node
/** Paired analysis of experiment-5 rows. Protocol: PRE-REGISTRATION.md. */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { parseRowsJsonl, canonicalRowsSha256 } from "../sampled/analyze-sampled.mjs";
import { REPLICATION_ARMS, armOrder, replicationSeed, assignmentLookup } from "./arms-replication.mjs";
import { assertRegisteredFileBytes, REGISTERED_ASSIGNMENT, REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN, REGISTERED_SCENE_IDS, REGISTERED_SELECTION } from "./registered-inputs.mjs";

export const EXPECTED_ROWS = 216;
export const REGISTERED_REPLICATES = Object.freeze([0, 1, 2]);
export const REGISTERED_MODEL_ID = "qwen2.5-1.5b-instruct-q4_k_m";
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const nonNegativeInteger = (x) => Number.isInteger(x) && x >= 0;
const finiteNumber = (x) => typeof x === "number" && Number.isFinite(x);
const isoTime = (x) => typeof x === "string" && Number.isFinite(Date.parse(x));
const sceneById = new Map(REGISTERED_SELECTION.selectedScenes.map((s) => [s.id, s]));

export const REPLICATION_METRICS = Object.freeze({
  holdPass: (r) => r.holdPass,
  holderSpeech: (r) => r.holderSpeech,
  holderAcceptedSpeechIntents: (r) => r.holderAcceptedSpeechIntents,
  speakerSpeech: (r) => r.speakerSpeech,
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  fallbacks: (r) => r.fallbacks,
});

const countObject = (x) => isPlainObject(x) && Object.values(x).every((v) => nonNegativeInteger(v));
const traceStringOrNull = (x) => x === null || typeof x === "string";

/** Structural row validation. Malformed rows are checkpoint evidence, never confirmatory data. */
export function rawRowProblems(rows) {
  const problems = [];
  if (!Array.isArray(rows)) return ["raw rows are not an array"];
  const stringFields = ["arm", "id", "scene", "mode", "holder", "speaker", "startedAt", "finishedAt"];
  const integerFields = [
    "rep", "seed", "pulses", "armPosition", "agentPulses", "calls", "speech", "providerAnswers", "providerSilence", "fallbacks", "signalsPassed", "signalsTotal",
    "holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass",
    "holderAcceptedIntents", "holderAcceptedSpeechIntents", "holderAcceptedSilenceIntents", "holderAcceptedOtherIntents", "holderParseFallbacks", "holderProviderOrRetryFailures", "holderOtherEngineAuthoredIntents",
    "speakerAcceptedIntents", "speakerAcceptedSpeechIntents", "speakerAcceptedSilenceIntents", "speakerAcceptedOtherIntents", "speakerParseFallbacks", "speakerProviderOrRetryFailures", "speakerOtherEngineAuthoredIntents",
  ];
  const lookup = assignmentLookup(REGISTERED_ASSIGNMENT);
  rows.forEach((r, i) => {
    const at = `row ${i + 1}`;
    if (!isPlainObject(r)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const f of stringFields) if (typeof r[f] !== "string" || r[f].length === 0) problems.push(`${at}.${f} is missing or not a non-empty string`);
    for (const f of integerFields) if (!nonNegativeInteger(r[f])) problems.push(`${at}.${f} is missing or not a non-negative integer`);
    if (!finiteNumber(r.harnessCpuSeconds) || r.harnessCpuSeconds < 0) problems.push(`${at}.harnessCpuSeconds is missing, negative or non-finite`);
    if (!REPLICATION_ARMS.includes(r.arm)) problems.push(`${at}.arm is not a registered experiment-5 arm`);
    if (!REGISTERED_REPLICATES.includes(r.rep)) problems.push(`${at}.rep is not 0, 1 or 2`);
    if (r.pulses !== 3) problems.push(`${at}.pulses is not exactly 3`);
    if (!sceneById.has(r.scene)) problems.push(`${at}.scene is not a registered scene`);
    if (sceneById.has(r.scene) && nonNegativeInteger(r.seed) && r.seed !== replicationSeed(r.scene, r.rep)) problems.push(`${at}.seed is not the registered seed for its scene and replicate`);
    if (r.id !== r.scene) problems.push(`${at}.id does not equal scene`);
    const selected = sceneById.get(r.scene);
    if (selected && (r.holder !== selected.holder || r.speaker !== selected.speaker)) problems.push(`${at} holder/speaker do not match the pinned selection`);
    if (!isoTime(r.startedAt) || !isoTime(r.finishedAt) || Date.parse(r.finishedAt) < Date.parse(r.startedAt)) problems.push(`${at} timestamps are malformed or ordered incorrectly`);
    const validOrder = Array.isArray(r.armOrder) && r.armOrder.length === REPLICATION_ARMS.length && new Set(r.armOrder).size === REPLICATION_ARMS.length && REPLICATION_ARMS.every((a) => r.armOrder.includes(a));
    if (!validOrder) problems.push(`${at}.armOrder is not a permutation of the three registered arms`);
    if (validOrder && Number.isInteger(r.rep)) {
      const expected = armOrder(REPLICATION_ARMS, r.scene, r.rep);
      if (JSON.stringify(r.armOrder) !== JSON.stringify(expected)) problems.push(`${at}.armOrder is not the deterministic registered order`);
    }
    for (const f of ["callsByAgent", "speechByAgent", "eventTypes"]) if (!countObject(r[f])) problems.push(`${at}.${f} is not an object of non-negative integer counts`);
    if (!Array.isArray(r.failed) || r.failed.some((x) => typeof x !== "string")) problems.push(`${at}.failed is not an array of strings`);
    if (nonNegativeInteger(r.holdPass) && r.holdPass > 1) problems.push(`${at}.holdPass is not binary`);
    if (nonNegativeInteger(r.holdPass) && nonNegativeInteger(r.signalsPassed) && nonNegativeInteger(r.signalsTotal) && r.holdPass !== (r.signalsTotal > 0 && r.signalsPassed === r.signalsTotal ? 1 : 0)) problems.push(`${at}.holdPass does not exactly derive from signal counts`);

    if (!Array.isArray(r.decisionTrace) || r.decisionTrace.length !== 6) {
      problems.push(`${at}.decisionTrace does not contain exactly 6 entries (2 agents x 3 pulses)`);
    } else {
      const seenTrace = new Set();
      r.decisionTrace.forEach((t, j) => {
        const tp = `${at}.decisionTrace[${j}]`;
        if (!isPlainObject(t)) {
          problems.push(`${tp} is not an object`);
          return;
        }
        const fields = ["agentId", "role", "pulseIndex", "engineOutcome", "engineNeedsLLM", "assignedOutcome", "assignedNeedsLLM", "consulted", "knockoutApplied", "topPressureType", "topPressureIntensity", "topInhibitionType", "topInhibitionStrength"];
        if (!fields.every((f) => Object.hasOwn(t, f))) problems.push(`${tp} does not carry exactly the registered trace fields`);
        if (typeof t.agentId !== "string" || (t.role !== "holder" && t.role !== "speaker") || !Number.isInteger(t.pulseIndex) || t.pulseIndex < 0 || t.pulseIndex > 2) problems.push(`${tp} identity/role/pulse is malformed`);
        for (const f of ["engineNeedsLLM", "assignedNeedsLLM", "consulted", "knockoutApplied"]) if (t[f] !== 0 && t[f] !== 1) problems.push(`${tp}.${f} is not binary`);
        if (!traceStringOrNull(t.topPressureType) || !traceStringOrNull(t.topPressureIntensity) || !traceStringOrNull(t.topInhibitionType) || !traceStringOrNull(t.topInhibitionStrength)) problems.push(`${tp} pressure/inhibition labels are malformed`);
        const key = `${t.role}|${t.pulseIndex}`;
        if (seenTrace.has(key)) problems.push(`${tp} duplicates its role/pulse`);
        seenTrace.add(key);
        if (r.arm !== "matched-random-input-knockout" && (t.engineOutcome !== t.assignedOutcome || t.engineNeedsLLM !== t.assignedNeedsLLM)) problems.push(`${tp} changes the decision in a non-random arm`);
        if (r.arm === "engine" && t.knockoutApplied !== 0) problems.push(`${tp} applies the knockout in the engine arm`);
        if (r.arm !== "engine" && t.knockoutApplied !== 1) problems.push(`${tp} does not apply the registered knockout`);
        if (r.arm === "matched-random-input-knockout" && typeof t.role === "string" && Number.isInteger(t.pulseIndex)) {
          const expectedConsult = lookup.get(`${t.role}|${t.pulseIndex}|${r.scene}|${r.rep}`);
          if (expectedConsult === undefined || t.assignedNeedsLLM !== (expectedConsult ? 1 : 0)) problems.push(`${tp} does not follow the pinned consult assignment`);
        }
        if (t.consulted !== t.assignedNeedsLLM) problems.push(`${tp}.consulted does not equal assignedNeedsLLM`);
      });
      if (seenTrace.size !== 6) problems.push(`${at}.decisionTrace does not cover each role at each pulse exactly once`);
      const traceHolderCalls = r.decisionTrace.filter((t) => t.role === "holder" && t.consulted === 1).length;
      const traceSpeakerCalls = r.decisionTrace.filter((t) => t.role === "speaker" && t.consulted === 1).length;
      if (nonNegativeInteger(r.holderCalls) && traceHolderCalls !== r.holderCalls) problems.push(`${at}.holderCalls does not exactly equal its consulted holder trace count`);
      if (nonNegativeInteger(r.speakerCalls) && traceSpeakerCalls !== r.speakerCalls) problems.push(`${at}.speakerCalls does not exactly equal its consulted speaker trace count`);
    }
  });
  const modes = [...new Set(rows.filter(isPlainObject).map((r) => r.mode))];
  if (modes.length !== 1 || (modes[0] !== "mock" && modes[0] !== "live")) problems.push("raw rows do not have one uniform mock/live mode");
  const models = [...new Set(rows.filter(isPlainObject).map((r) => r.model))];
  if (modes[0] === "live" && (models.length !== 1 || models[0] !== REGISTERED_MODEL_ID)) problems.push(`live rows do not carry exactly the registered model identity ${REGISTERED_MODEL_ID}`);
  if (modes[0] === "mock" && models.some((m) => m !== undefined)) problems.push("mock rows carry a model identity");
  return problems;
}

export function registrationGate(allRows) {
  const expectedCells = [];
  for (const rep of REGISTERED_REPLICATES) for (const scene of REGISTERED_SCENE_IDS) for (const arm of REPLICATION_ARMS) expectedCells.push(`${arm}|${scene}|${rep}`);
  const expected = new Set(expectedCells);
  const seen = new Set();
  let extraRows = 0;
  let duplicateCells = 0;
  for (const r of allRows) {
    const cell = `${r.arm}|${r.scene}|${r.rep}`;
    if (!expected.has(cell)) extraRows++;
    else if (seen.has(cell)) duplicateCells++;
    else seen.add(cell);
  }
  const rowsPerArm = Object.fromEntries(REPLICATION_ARMS.map((a) => [a, allRows.filter((r) => r.arm === a && REGISTERED_SCENE_IDS.includes(r.scene) && REGISTERED_REPLICATES.includes(r.rep)).length]));
  const rowsPerScene = Object.fromEntries(REGISTERED_SCENE_IDS.map((s) => [s, allRows.filter((r) => r.scene === s && REPLICATION_ARMS.includes(r.arm) && REGISTERED_REPLICATES.includes(r.rep)).length]));
  const missingCells = expectedCells.length - seen.size;
  const deviations = [];
  if (extraRows) deviations.push(`${extraRows} row(s) outside the registered cells`);
  if (duplicateCells) deviations.push(`${duplicateCells} duplicate registered cell(s)`);
  if (missingCells) deviations.push(`${missingCells} registered cell(s) missing`);
  return {
    conformant: allRows.length === EXPECTED_ROWS && extraRows === 0 && duplicateCells === 0 && missingCells === 0,
    expectedRows: EXPECTED_ROWS,
    rowsRead: allRows.length,
    rowsInRegisteredCells: allRows.length - extraRows,
    registeredScenes: REGISTERED_SCENE_IDS.length,
    scenesCovered: new Set(allRows.filter((r) => REGISTERED_SCENE_IDS.includes(r.scene)).map((r) => r.scene)).size,
    scenesComplete: REGISTERED_SCENE_IDS.filter((s) => rowsPerScene[s] === REPLICATION_ARMS.length * REGISTERED_REPLICATES.length).length,
    registeredReplicates: [...REGISTERED_REPLICATES],
    registeredArms: [...REPLICATION_ARMS],
    checkpointCounts: { rowsPerArm, rowsPerScene, extraRows, duplicateCells, missingCells },
    deviations,
  };
}

export function rawRowsBinding(rows) {
  const mode = rows[0]?.mode;
  const cells = rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`);
  return {
    model: mode === "live" ? { id: rows[0].model, mode, source: "uniform model field in the bound raw rows" } : { id: "mock", mode, source: "mock rows carry no model field" },
    canonicalization: "canonical-jsonl-v1: row order significant; object keys sorted recursively",
    sha256: canonicalRowsSha256(rows),
    rows: rows.length,
    coverage: {
      replicates: [...REGISTERED_REPLICATES],
      arms: [...REPLICATION_ARMS],
      scenes: [...REGISTERED_SCENE_IDS],
      uniqueCells: new Set(cells).size,
      cells: [...cells].sort(),
      runs: rows.map((r, index) => ({ run: index + 1, cell: `${r.arm}|${r.scene}|${r.rep}`, arm: r.arm, scene: r.scene, replicate: r.rep, id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt })),
      rowsPerArm: Object.fromEntries(REPLICATION_ARMS.map((a) => [a, rows.filter((r) => r.arm === a).length])),
      rowsPerScene: Object.fromEntries(REGISTERED_SCENE_IDS.map((s) => [s, rows.filter((r) => r.scene === s).length])),
    },
  };
}

function sceneValues(rows, arm, metric) {
  const out = new Map();
  for (const scene of REGISTERED_SCENE_IDS) {
    const vals = rows.filter((r) => r.arm === arm && r.scene === scene).map((r) => REPLICATION_METRICS[metric](r));
    out.set(scene, mean(vals));
  }
  return out;
}

export function contrast(rows, spec) {
  const a = sceneValues(rows, spec.arm, spec.metric);
  const b = sceneValues(rows, spec.reference, spec.metric);
  const scenes = REGISTERED_SCENE_IDS;
  const diffs = scenes.map((s) => a.get(s) - b.get(s));
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);
  const byHolder = new Map();
  scenes.forEach((s, i) => {
    const h = sceneById.get(s).holder;
    if (!byHolder.has(h)) byHolder.set(h, []);
    byHolder.get(h).push(diffs[i]);
  });
  const holderNames = [...byHolder.keys()].sort();
  const holderDiffs = holderNames.map((h) => mean(byHolder.get(h)));
  const [hlo, hhi] = bootstrapCI(holderDiffs);
  const hs = signFlipP(holderDiffs);
  return {
    arm: spec.arm,
    reference: spec.reference,
    metric: spec.metric,
    scenes: scenes.length,
    armMean: mean(scenes.map((s) => a.get(s))),
    referenceMean: mean(scenes.map((s) => b.get(s))),
    difference: mean(diffs),
    ci95: [lo, hi],
    scenesHigher: diffs.filter((d) => d > 0).length,
    scenesLower: diffs.filter((d) => d < 0).length,
    scenesTied: diffs.filter((d) => d === 0).length,
    perScene: Object.fromEntries(scenes.map((s, i) => [s, diffs[i]])),
    p,
    pExact: exact,
    holderClusterSensitivity: { holders: holderNames.length, difference: mean(holderDiffs), ci95: [hlo, hhi], p: hs.p, exact: hs.exact },
  };
}

const ratio = (n, d) => (d === 0 ? null : n / d);
export function armSummary(rows) {
  const out = {};
  for (const arm of REPLICATION_ARMS) {
    const x = rows.filter((r) => r.arm === arm);
    const sum = (f) => x.reduce((a, r) => a + r[f], 0);
    const holderAcceptedSpeech = sum("holderAcceptedSpeechIntents");
    const holderParse = sum("holderParseFallbacks");
    const holderProvider = sum("holderProviderOrRetryFailures");
    const holderOtherEngine = sum("holderOtherEngineAuthoredIntents");
    const holderCalls = sum("holderCalls");
    out[arm] = {
      runs: x.length,
      holdPass: sum("holdPass"),
      holderSpeech: sum("holderSpeech"),
      holderCalls,
      speakerSpeech: sum("speakerSpeech"),
      speakerCalls: sum("speakerCalls"),
      calls: sum("calls"),
      fallbacks: sum("fallbacks"),
      holderAcceptedSpeechIntents: holderAcceptedSpeech,
      holderAcceptedSilenceIntents: sum("holderAcceptedSilenceIntents"),
      holderParseFallbacks: holderParse,
      holderProviderOrRetryFailures: holderProvider,
      holderOtherEngineAuthoredIntents: holderOtherEngine,
      holderAcceptedSpeechPerConsult: ratio(holderAcceptedSpeech, holderCalls),
      holderParseFallbacksPerConsult: ratio(holderParse, holderCalls),
      holderProviderOrRetryFailuresPerConsult: ratio(holderProvider, holderCalls),
      holderOtherEngineAuthoredPerConsult: ratio(holderOtherEngine, holderCalls),
    };
  }
  return out;
}

export function consultMargins(rows) {
  const margins = [];
  for (const role of ["holder", "speaker"]) for (let pulse = 0; pulse < 3; pulse++) {
    const row = { role, pulse };
    for (const arm of REPLICATION_ARMS) {
      let n = 0;
      for (const r of rows.filter((x) => x.arm === arm)) n += r.decisionTrace.filter((t) => t.role === role && t.pulseIndex === pulse && t.consulted === 1).length;
      row[arm] = { consults: n, cells: 72, rate: n / 72 };
    }
    margins.push(row);
  }
  const holderPulseDiffs = margins.filter((m) => m.role === "holder").map((m) => Math.abs(m.engine.rate - m["matched-random-input-knockout"].rate));
  const overallEngine = margins.filter((m) => m.role === "holder").reduce((a, m) => a + m.engine.rate, 0) / 3;
  const overallRandom = margins.filter((m) => m.role === "holder").reduce((a, m) => a + m["matched-random-input-knockout"].rate, 0) / 3;
  const overallDiff = Math.abs(overallEngine - overallRandom);
  const knockoutPulseDiffs = margins.filter((m) => m.role === "holder").map((m) => Math.abs(m["engine-input-knockout"].rate - m["matched-random-input-knockout"].rate));
  const overallKnockout = margins.filter((m) => m.role === "holder").reduce((a, m) => a + m["engine-input-knockout"].rate, 0) / 3;
  const knockoutOverallDiff = Math.abs(overallKnockout - overallRandom);
  return {
    referenceRule: "matched-random counts exactly equal the pinned mock-reference margins by construction; live engine mismatch is a validity measurement",
    margins,
    holderOverallAbsoluteDifference: overallDiff,
    holderPulseAbsoluteDifferences: holderPulseDiffs,
    holderConsultMatch: {
      pass: overallDiff <= 4 / 72 + 1e-12 && holderPulseDiffs.every((d) => d <= 7 / 72 + 1e-12),
      overallTolerance: 4 / 72,
      perPulseTolerance: 7 / 72,
      comparedArms: ["engine", "matched-random-input-knockout"],
    },
    primaryContrastHolderConsultDifference: {
      overallAbsoluteDifference: knockoutOverallDiff,
      pulseAbsoluteDifferences: knockoutPulseDiffs,
      comparedArms: ["engine-input-knockout", "matched-random-input-knockout"],
      note: "descriptive because live counterfactual trajectories can diverge; the registered gate compares engine with matched-random as frozen",
    },
  };
}

export function orderBalance(rows) {
  return Object.fromEntries(REPLICATION_ARMS.map((arm) => {
    const x = rows.filter((r) => r.arm === arm);
    return [arm, { meanPosition: mean(x.map((r) => r.armPosition)), first: x.filter((r) => r.armPosition === 0).length, runs: x.length }];
  }));
}

export function analyzeReplication(allRows) {
  const registeredInput = JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE));
  const gate = registrationGate(allRows);
  if (!gate.conformant) {
    return { status: "registered-live-result-unavailable", reason: `rows are not exactly the registered 24 scenes x 3 arms x replicates 0,1,2 (${EXPECTED_ROWS} rows); partial rows are checkpoint evidence and are not analysed as outcomes`, registrationGate: gate, registeredInput };
  }
  const rowProblems = rawRowProblems(allRows);
  if (rowProblems.length > 0) {
    return { status: "registered-live-result-unavailable", reason: "raw rows are malformed; malformed rows are checkpoint evidence and are not analysed as outcomes", registrationGate: gate, rawRowErrors: rowProblems.slice(0, 25), registeredInput };
  }
  const binding = rawRowsBinding(allRows);
  const families = {};
  for (const [name, list] of Object.entries(REGISTERED_PLAN.families)) {
    const res = list.map((c) => contrast(allRows, c));
    const adj = holm(res.map((r) => r.p));
    families[name] = res.map((r, i) => ({ ...r, pHolm: adj[i], separated: adj[i] < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0) }));
  }
  const { model, ...rawBinding } = binding;
  return {
    model,
    rawRowsBinding: rawBinding,
    rowsRead: allRows.length,
    rowsUsed: allRows.length,
    rowsLeftOut: 0,
    completeReplicates: [...REGISTERED_REPLICATES],
    scenes: [...REGISTERED_SCENE_IDS],
    arms: armSummary(allRows),
    order: orderBalance(allRows),
    families,
    consultMargins: consultMargins(allRows),
    registrationGate: gate,
    registeredInput,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const usage = "usage: analyze-replication.mjs --rows rows.jsonl --out result.json [--plan plan-live.json --selection results/selection.json --assignment results/consult-assignment.json]";
  const args = Object.create(null);
  const allowed = new Set(["--rows", "--out", "--plan", "--selection", "--assignment"]);
  for (let i = 2; i < process.argv.length; i++) {
    const key = process.argv[i];
    if (!allowed.has(key) || i + 1 >= process.argv.length || args[key] !== undefined) {
      console.error(usage);
      process.exit(2);
    }
    args[key] = process.argv[++i];
  }
  if (!args["--rows"] || !args["--out"]) {
    console.error(usage);
    process.exit(2);
  }
  try {
    for (const [flag, kind] of [["--plan", "plan"], ["--selection", "selection"], ["--assignment", "assignment"]]) if (args[flag]) assertRegisteredFileBytes(kind, args[flag]);
  } catch (error) {
    console.error(`REFUSED: ${error.message}`);
    process.exit(1);
  }
  const parsed = parseRowsJsonl(readFileSync(args["--rows"], "utf8"));
  const result = parsed.errors.length
    ? { status: "registered-live-result-unavailable", reason: "the input JSONL is malformed", parseErrors: parsed.errors.slice(0, 25), registeredInput: JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE)) }
    : analyzeReplication(parsed.rows);
  writeFileSync(args["--out"], JSON.stringify(result, null, 1) + "\n");
  if (result.status === "registered-live-result-unavailable") {
    console.error(`REFUSED: no confirmatory analysis. ${result.reason}`);
    process.exit(1);
  }
  console.log(`rows used ${result.rowsUsed}; canonical rows sha256 ${result.rawRowsBinding.sha256}`);
  for (const c of result.families.primary) console.log(`${c.arm} - ${c.reference} ${c.metric}: ${c.difference.toFixed(4)} [${c.ci95[0].toFixed(4)},${c.ci95[1].toFixed(4)}] holm=${c.pHolm.toPrecision(3)} ${c.separated ? "SEPARATED" : "not separated"}`);
}
