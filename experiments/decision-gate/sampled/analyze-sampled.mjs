#!/usr/bin/env node
/**
 * Paired analysis of experiment-4 rows. Protocol: PRE-REGISTRATION.md in this folder.
 *
 * The confirmatory unit is the sampled scene. For each contrast the per-scene value is the mean over
 * that scene's complete replicates (the registered design uses replicate 0 only), the estimate is the
 * mean paired difference, the interval is the percentile bootstrap over scenes and the p-value is the
 * two-sided exact sign-flip test over scenes; these are the functions of ../analyze.mjs, unchanged.
 * Holm is applied within each family. "separated" means Holm p < 0.05 and an interval excluding zero.
 *
 * Because the 15 scenes revisit each of five holders in three recipes, every contrast also carries a
 * descriptive holder-cluster sensitivity: scene differences are averaged within holder, then the same
 * interval/test is computed over the five holders. It is not part of the confirmatory decision.
 *
 * Usage: node experiments/decision-gate/sampled/analyze-sampled.mjs --rows rows.jsonl --plan plan-live.json --out result.json
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { armOrder, hashedSeed } from "./arms-sampled.mjs";
import { assertRegisteredFileBytes, REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN, REGISTERED_SCENE_IDS, REGISTERED_SELECTION } from "./registered-inputs.mjs";

export const SAMPLED_METRICS = Object.freeze({
  holderSpeech: (r) => r.holderSpeech,
  speakerSpeech: (r) => r.speakerSpeech,
  holdPass: (r) => r.holdPass,
  holderSilent: (r) => (r.holderSpeech === 0 ? 1 : 0),
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  calls: (r) => r.calls,
  fallbacks: (r) => r.fallbacks,
  providerSilence: (r) => r.providerSilence,
});

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const nonNegativeInteger = (x) => Number.isInteger(x) && x >= 0;

/** JSON with object keys sorted recursively. Array order and row order remain significant. */
export function canonicalJson(value) {
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("raw rows contain a non-finite number and cannot be canonically hashed");
  if (value === null || typeof value === "number" || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  throw new Error("raw rows contain a non-JSON value and cannot be canonically hashed");
}

/**
 * Canonical byte form of the exact accepted input row sequence: each row is canonical JSON with
 * object keys sorted recursively, rows stay in input order, one per line. Formatting and object-key
 * order are outside the hash; row order, array order, duplicate rows and every accepted row field
 * value are inside it. This is a parsed-data-model hash, not a byte-for-byte file hash; strict
 * JSONL parsing below rejects duplicate keys and noncanonical numeric spellings rather than letting
 * those lexical differences escape the data model.
 */
export function canonicalRowsText(rows) {
  return rows.map(canonicalJson).join("\n") + "\n";
}

export function canonicalRowsSha256(rows) {
  return createHash("sha256").update(canonicalRowsText(rows)).digest("hex");
}

/**
 * Lexical strictness for one already-valid JSON text. JSON.parse alone hides two input facts that
 * matter to the row hash: a duplicate object key drops the earlier value, and many number spellings
 * collapse to one IEEE-double value. Canonical JSON numbers are therefore defined as exactly the
 * spelling JSON.stringify produces for their parsed finite value. `3`, `0.000001` and `1e-7` are
 * canonical when they parse to themselves; `3.000000000000000000000000000001`, `1e0`, `-0`,
 * precision-collapsed integer spellings and overflow-to-Infinity forms are malformed input.
 */
export function strictJsonLexicalProblems(text) {
  const problems = [];
  let i = 0;
  const ws = () => {
    while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
  };
  const scanString = () => {
    const start = i;
    i++;
    while (i < text.length) {
      if (text[i] === "\\") {
        i += 2;
      } else if (text[i] === '"') {
        i++;
        return text.slice(start, i);
      } else {
        i++;
      }
    }
    return text.slice(start, i);
  };
  const number = () => {
    const start = i;
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) {
      i++;
      return;
    }
    const token = m[0];
    i += token.length;
    const value = Number(token);
    const canonical = Number.isFinite(value) ? JSON.stringify(value) : null;
    if (canonical !== token) problems.push(`noncanonical numeric lexical form ${JSON.stringify(token)} at character ${start + 1}; canonical numeric spelling is ${canonical === null ? "a finite JSON.stringify number" : JSON.stringify(canonical)}`);
  };
  const value = () => {
    ws();
    const ch = text[i];
    if (ch === '"') {
      scanString();
      return;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      number();
      return;
    }
    if (ch === "[") {
      i++;
      ws();
      if (text[i] === "]") {
        i++;
        return;
      }
      while (i < text.length) {
        value();
        ws();
        if (text[i] !== ",") break;
        i++;
      }
      if (text[i] === "]") i++;
      return;
    }
    if (ch === "{") {
      i++;
      ws();
      const seen = new Set();
      if (text[i] === "}") {
        i++;
        return;
      }
      while (i < text.length) {
        ws();
        if (text[i] !== '"') return;
        const keyAt = i;
        const keyToken = scanString();
        let key;
        try {
          key = JSON.parse(keyToken);
        } catch {
          key = keyToken;
        }
        if (seen.has(key)) problems.push(`duplicate object key ${JSON.stringify(key)} at character ${keyAt + 1}; hidden earlier values are not allowed inside canonical-row input`);
        seen.add(key);
        ws();
        if (text[i] === ":") i++;
        value();
        ws();
        if (text[i] !== ",") break;
        i++;
      }
      if (text[i] === "}") i++;
      return;
    }
    for (const literal of ["true", "false", "null"]) {
      if (text.startsWith(literal, i)) {
        i += literal.length;
        return;
      }
    }
    i++;
  };
  value();
  ws();
  return problems;
}

/**
 * Parse JSONL without letting one malformed line become an outcome. Blank lines are not rows.
 * In addition to JSON syntax, reject duplicate object keys after JSON string escape decoding and
 * reject every numeric spelling that is not exactly JSON.stringify of its parsed finite value.
 * This means hidden first key values and precision-collapsed numeric lexemes cannot evade the
 * canonical row hash: files containing them are malformed and never reach the analyzer.
 */
export function parseRowsJsonl(text) {
  const rows = [];
  const errors = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (!line.trim()) {
      if (!(index === lines.length - 1 && line.length === 0)) errors.push(`line ${index + 1} is blank; blank lines are not JSON rows`);
      return;
    }
    try {
      const row = JSON.parse(line);
      const lexicalProblems = strictJsonLexicalProblems(line);
      if (lexicalProblems.length > 0) {
        for (const problem of lexicalProblems) errors.push(`line ${index + 1} ${problem}`);
        return;
      }
      if (!isPlainObject(row)) {
        errors.push(`line ${index + 1} is not a JSON object`);
        return;
      }
      rows.push(row);
    } catch (error) {
      errors.push(`line ${index + 1} is not valid JSON: ${error.message}`);
    }
  });
  return { rows, errors };
}

const sceneById = new Map(REGISTERED_SELECTION.selectedScenes.map((s) => [s.id, s]));
const finiteNumber = (x) => typeof x === "number" && Number.isFinite(x);
const isoTime = (x) => typeof x === "string" && Number.isFinite(Date.parse(x));
const countObject = (x) => isPlainObject(x) && Object.values(x).every((v) => nonNegativeInteger(v));

/**
 * Structural raw-row validation. This is not a scientific filter: every row is still either the
 * complete registered design or no confirmatory analysis exists. It fails closed when a row is too
 * malformed for its measurements, ordering, model identity or scene metadata to be trusted.
 */
export function rawRowProblems(rows) {
  const problems = [];
  if (!Array.isArray(rows)) return ["raw rows are not an array"];
  const jsonProblems = (value, path, seen = new Set()) => {
    if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") problems.push(`${path} is not JSON-representable`);
    if (typeof value === "number" && !Number.isFinite(value)) problems.push(`${path} is a non-finite number`);
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) {
      problems.push(`${path} is a circular or shared object reference, not plain JSON data`);
      return;
    }
    seen.add(value);
    if (Array.isArray(value)) value.forEach((x, i) => jsonProblems(x, `${path}[${i}]`, seen));
    else if (isPlainObject(value)) for (const [k, x] of Object.entries(value)) jsonProblems(x, `${path}.${k}`, seen);
    else problems.push(`${path} is not a plain JSON object/array value`);
  };
  rows.forEach((r, i) => jsonProblems(r, `row ${i + 1}`));
  const stringFields = ["arm", "id", "scene", "mode", "holder", "speaker", "startedAt", "finishedAt"];
  const integerFields = ["rep", "seed", "pulses", "armPosition", "agentPulses", "calls", "speech", "providerAnswers", "providerSilence", "fallbacks", "signalsPassed", "signalsTotal", "holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass"];
  rows.forEach((r, i) => {
    const at = `row ${i + 1}`;
    if (!isPlainObject(r)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const f of stringFields) if (typeof r[f] !== "string" || r[f].length === 0) problems.push(`${at}.${f} is missing or not a non-empty string`);
    for (const f of integerFields) if (!nonNegativeInteger(r[f])) problems.push(`${at}.${f} is missing or not a non-negative integer`);
    if (!finiteNumber(r.harnessCpuSeconds) || r.harnessCpuSeconds < 0) problems.push(`${at}.harnessCpuSeconds is missing, negative or non-finite`);
    if (!REGISTERED_ARMS.includes(r.arm)) problems.push(`${at}.arm is not a registered arm`);
    if (r.rep !== 0) problems.push(`${at}.rep is not exactly replicate 0`);
    if (r.pulses !== 3) problems.push(`${at}.pulses is not exactly 3`);
    if (!sceneById.has(r.scene)) problems.push(`${at}.scene is not a registered scene`);
    if (sceneById.has(r.scene) && nonNegativeInteger(r.seed) && r.seed !== hashedSeed(r.scene, r.rep)) problems.push(`${at}.seed is not the registered seed for its scene and replicate`);
    if (r.id !== r.scene) problems.push(`${at}.id does not exactly equal its scene key`);
    const selected = sceneById.get(r.scene);
    if (selected && (r.holder !== selected.holder || r.speaker !== selected.speaker)) problems.push(`${at} holder/speaker do not match the committed scene→holder/speaker mapping`);
    if (!isoTime(r.startedAt) || !isoTime(r.finishedAt) || Date.parse(r.finishedAt) < Date.parse(r.startedAt)) problems.push(`${at} startedAt/finishedAt are malformed or ordered incorrectly`);
    const validArmPermutation = Array.isArray(r.armOrder) && r.armOrder.length === REGISTERED_ARMS.length && new Set(r.armOrder).size === REGISTERED_ARMS.length && REGISTERED_ARMS.every((a) => r.armOrder.includes(a));
    if (!validArmPermutation) problems.push(`${at}.armOrder is not a permutation of the registered arms`);
    if (validArmPermutation && sceneById.has(r.scene) && Number.isInteger(r.rep)) {
      const expectedOrder = armOrder(REGISTERED_ARMS, r.scene, r.rep);
      if (JSON.stringify(r.armOrder) !== JSON.stringify(expectedOrder)) problems.push(`${at}.armOrder is not exactly the deterministic registered armOrder for its scene and replicate`);
    }
    if (Array.isArray(r.armOrder) && nonNegativeInteger(r.armPosition) && (r.armPosition >= r.armOrder.length || r.armOrder[r.armPosition] !== r.arm)) problems.push(`${at}.armPosition does not point at its arm in armOrder`);
    for (const f of ["callsByAgent", "speechByAgent", "eventTypes"]) if (!countObject(r[f])) problems.push(`${at}.${f} is not an object of non-negative integer counts`);
    if (!Array.isArray(r.failed) || r.failed.some((x) => typeof x !== "string")) problems.push(`${at}.failed is not an array of strings`);
    if (nonNegativeInteger(r.holdPass) && r.holdPass > 1) problems.push(`${at}.holdPass is not 0 or 1`);

    // Derived measurement consistency. These are not plausibility judgements: they are the exact
    // reducer invariants of holdRow/outcomes, plus the small inequalities that the runner schema
    // makes recoverable from the row itself. A replacement row that violates them is malformed.
    const sumCounts = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    const exactAgentKeys = (o) => isPlainObject(o) && Object.keys(o).length === 2 && Object.hasOwn(o, r.holder) && Object.hasOwn(o, r.speaker);
    if (countObject(r.speechByAgent) && typeof r.holder === "string" && typeof r.speaker === "string") {
      if (!exactAgentKeys(r.speechByAgent)) problems.push(`${at}.speechByAgent keys are not exactly the row's holder and speaker`);
      if (nonNegativeInteger(r.holderSpeech) && r.holderSpeech !== (r.speechByAgent[r.holder] ?? 0)) problems.push(`${at}.holderSpeech does not exactly equal speechByAgent[holder]`);
      if (nonNegativeInteger(r.speakerSpeech) && r.speakerSpeech !== (r.speechByAgent[r.speaker] ?? 0)) problems.push(`${at}.speakerSpeech does not exactly equal speechByAgent[speaker]`);
      if (nonNegativeInteger(r.speech) && r.speech !== sumCounts(r.speechByAgent)) problems.push(`${at}.speech does not exactly equal the sum of speechByAgent`);
    }
    if (countObject(r.callsByAgent) && typeof r.holder === "string" && typeof r.speaker === "string") {
      if (!exactAgentKeys(r.callsByAgent)) problems.push(`${at}.callsByAgent keys are not exactly the row's holder and speaker`);
      if (nonNegativeInteger(r.holderCalls) && r.holderCalls !== (r.callsByAgent[r.holder] ?? 0)) problems.push(`${at}.holderCalls does not exactly equal callsByAgent[holder]`);
      if (nonNegativeInteger(r.speakerCalls) && r.speakerCalls !== (r.callsByAgent[r.speaker] ?? 0)) problems.push(`${at}.speakerCalls does not exactly equal callsByAgent[speaker]`);
      if (nonNegativeInteger(r.calls) && r.calls !== sumCounts(r.callsByAgent)) problems.push(`${at}.calls does not exactly equal the sum of callsByAgent`);
    }
    if (countObject(r.eventTypes) && nonNegativeInteger(r.speech) && r.speech !== (r.eventTypes.message_sent ?? 0) + (r.eventTypes.reply_sent ?? 0)) problems.push(`${at}.speech does not exactly equal message_sent plus reply_sent in eventTypes`);
    if (nonNegativeInteger(r.agentPulses) && nonNegativeInteger(r.pulses) && r.agentPulses !== r.pulses * 2) problems.push(`${at}.agentPulses does not exactly equal pulses times the two row agents`);
    if (nonNegativeInteger(r.providerSilence) && nonNegativeInteger(r.providerAnswers) && r.providerSilence > r.providerAnswers) problems.push(`${at}.providerSilence exceeds providerAnswers`);
    if (nonNegativeInteger(r.providerAnswers) && nonNegativeInteger(r.calls) && r.providerAnswers > r.calls) problems.push(`${at}.providerAnswers exceeds calls`);
    if (nonNegativeInteger(r.fallbacks) && countObject(r.eventTypes) && r.fallbacks < (r.eventTypes.llm_failure ?? 0)) problems.push(`${at}.fallbacks is below the committed llm_failure count in eventTypes`);
    if (nonNegativeInteger(r.signalsPassed) && nonNegativeInteger(r.signalsTotal)) {
      if (r.signalsPassed > r.signalsTotal) problems.push(`${at}.signalsPassed exceeds signalsTotal`);
      if (Array.isArray(r.failed) && r.failed.length !== r.signalsTotal - r.signalsPassed) problems.push(`${at}.failed length does not exactly equal signalsTotal minus signalsPassed`);
      if (nonNegativeInteger(r.holdPass) && r.holdPass !== (r.signalsTotal > 0 && r.signalsPassed === r.signalsTotal ? 1 : 0)) problems.push(`${at}.holdPass is not exactly the registered signalsPassed === signalsTotal && signalsTotal > 0 derivation`);
    }
  });
  const modes = [...new Set(rows.filter(isPlainObject).map((r) => r.mode))];
  if (modes.length > 1) problems.push("raw rows mix more than one mode");
  const mode = modes[0];
  if (mode !== "mock" && mode !== "live") problems.push("raw rows do not have a uniform mock/live mode");
  const models = [...new Set(rows.filter(isPlainObject).map((r) => r.model))];
  if (mode === "live" && (models.length !== 1 || typeof models[0] !== "string" || models[0].length === 0)) problems.push("live raw rows do not carry exactly one uniform non-empty model identity");
  if (mode === "mock" && models.some((m) => m !== undefined)) problems.push("mock raw rows carry a model identity");
  return problems;
}

/** Authenticity-binding metadata recomputed from the exact input rows. */
export function rawRowsBinding(rows) {
  const mode = rows[0]?.mode;
  const model = mode === "live"
    ? { id: rows[0].model, mode, source: "uniform model field in the bound raw rows" }
    : { id: "mock", mode, source: "mock rows carry no model field" };
  const cells = rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`);
  return {
    model,
    canonicalization: "canonical-jsonl-v1: row order significant; object keys sorted recursively",
    sha256: canonicalRowsSha256(rows),
    rows: rows.length,
    coverage: {
      replicates: [0],
      arms: [...REGISTERED_ARMS],
      scenes: [...REGISTERED_SCENE_IDS],
      uniqueCells: new Set(cells).size,
      cells: [...cells].sort(),
      runs: rows.map((r, index) => ({ run: index + 1, cell: `${r.arm}|${r.scene}|${r.rep}`, arm: r.arm, scene: r.scene, replicate: r.rep, id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt })),
      rowsPerArm: Object.fromEntries(REGISTERED_ARMS.map((a) => [a, rows.filter((r) => r.arm === a).length])),
      rowsPerScene: Object.fromEntries(REGISTERED_SCENE_IDS.map((s) => [s, rows.filter((r) => r.scene === s).length])),
    },
  };
}

export function completeReplicates(rows, arms) {
  const scenes = [...new Set(rows.map((r) => r.scene))];
  const have = new Set(rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`));
  const reps = [...new Set(rows.map((r) => r.rep))].sort((a, b) => a - b);
  return reps.filter((rep) => scenes.every((s) => arms.every((a) => have.has(`${a}|${s}|${rep}`))));
}

function sceneValues(rows, arm, metric) {
  const by = new Map();
  for (const r of rows) {
    if (r.arm !== arm) continue;
    if (!by.has(r.scene)) by.set(r.scene, []);
    by.get(r.scene).push(SAMPLED_METRICS[metric](r));
  }
  return new Map([...by].map(([k, v]) => [k, mean(v)]));
}

export function contrast(rows, { arm, reference, metric }) {
  const a = sceneValues(rows, arm, metric);
  const b = sceneValues(rows, reference, metric);
  const scenes = [...a.keys()].filter((s) => b.has(s)).sort();
  const diffs = scenes.map((s) => a.get(s) - b.get(s));
  const [lo, hi] = bootstrapCI(diffs);
  const { p, exact } = signFlipP(diffs);

  const byHolder = new Map();
  scenes.forEach((s, i) => {
    // The holder grouping is the committed scene→holder mapping, never a mutable row-carried label.
    const h = sceneById.get(s).holder;
    if (!byHolder.has(h)) byHolder.set(h, []);
    byHolder.get(h).push(diffs[i]);
  });
  const holderDiffs = [...byHolder.values()].map(mean);
  const [clusterLo, clusterHi] = bootstrapCI(holderDiffs);
  const clusterP = signFlipP(holderDiffs);

  return {
    arm,
    reference,
    metric,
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

export function armSummary(rows) {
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

export function orderBalance(rows) {
  const by = {};
  for (const r of rows) (by[r.arm] ??= []).push(r.armPosition);
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { meanPosition: mean(v), first: v.filter((x) => x === 0).length, runs: v.length }]));
}

export const REGISTERED_ARMS = Object.freeze(["engine", "always-act", "always-act-blind", "always-act-state-blind", "coin-act"]);

/**
 * Hard registration gate. A confirmatory analysis exists only when the rows for a model are exactly
 * the registered design: the 15 sampled scene IDs x the 5 registered arms x replicate 0, one row per
 * cell, 75 rows, nothing else. Partial rows are checkpoint evidence, not an outcome: the gate returns
 * `conformant: false` with counts and deviations, and analyzeSampled then refuses to compute any
 * contrast. Extras (rows outside the registered cells, duplicate cells) are protocol deviations and
 * also refuse the confirmatory analysis, because a result file must never silently select a subset.
 */
export function registrationGate(allRows, selection, arms = REGISTERED_ARMS) {
  const scenes = selection.selectedScenes.map((s) => s.id).sort();
  const sceneSet = new Set(scenes);
  const armSet = new Set(arms);
  const expectedCells = scenes.length * arms.length;
  const deviations = [];
  const seen = new Map();
  const extras = [];
  for (const r of allRows) {
    if (!isPlainObject(r)) {
      extras.push({ arm: "malformed", scene: "malformed", rep: "malformed" });
      continue;
    }
    const inDesign = sceneSet.has(r.scene) && armSet.has(r.arm) && r.rep === 0;
    if (!inDesign) {
      extras.push(r);
      continue;
    }
    const key = `${r.arm}|${r.scene}|0`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k} (${n} rows)`);
  const present = new Set([...seen.keys()]);
  const missing = [];
  for (const s of scenes) for (const a of arms) if (!present.has(`${a}|${s}|0`)) missing.push(`${a}|${s}|0`);
  const scenesCovered = scenes.filter((s) => arms.some((a) => present.has(`${a}|${s}|0`)));
  const scenesComplete = scenes.filter((s) => arms.every((a) => present.has(`${a}|${s}|0`)));
  const rowsInDesign = [...seen.values()].reduce((a, b) => a + b, 0);
  if (extras.length) {
    const kinds = extras.map((r) => `${r.arm}|${r.scene}|rep ${r.rep}`);
    deviations.push(`${extras.length} row(s) outside the registered cells: ${kinds.slice(0, 10).join("; ")}${extras.length > 10 ? "; …" : ""}`);
  }
  if (duplicates.length) deviations.push(`duplicate rows for registered cell(s): ${duplicates.slice(0, 10).join("; ")}${duplicates.length > 10 ? "; …" : ""}`);
  if (missing.length) deviations.push(`${missing.length} registered cell(s) missing of ${expectedCells}`);
  const conformant = rowsInDesign === expectedCells && missing.length === 0 && extras.length === 0 && duplicates.length === 0;
  return {
    conformant,
    expectedRows: expectedCells,
    rowsRead: allRows.length,
    rowsInRegisteredCells: rowsInDesign,
    registeredScenes: scenes.length,
    scenesCovered: scenesCovered.length,
    scenesComplete: scenesComplete.length,
    registeredArms: arms,
    checkpointCounts: {
      rowsPerArm: Object.fromEntries(arms.map((a) => [a, allRows.filter((r) => isPlainObject(r) && r.arm === a && r.rep === 0 && sceneSet.has(r.scene)).length])),
      rowsPerScene: Object.fromEntries(scenes.map((s) => [s, allRows.filter((r) => isPlainObject(r) && r.scene === s && r.rep === 0 && armSet.has(r.arm)).length])),
      extraRows: extras.length,
      duplicateCells: duplicates.length,
      missingCells: missing.length,
    },
    deviations,
  };
}

/**
 * Confirmatory analysis over the pinned registered inputs. This function deliberately takes only
 * rows: the registered selection and plan are loaded from the committed frozen files inside this
 * module, and every positional override is a fail-closed protocol error. A caller therefore cannot
 * bypass the gate by omitting the selection, passing null, or substituting a 13-scene selection/plan
 * to redefine the confirmatory population. The lower-level registrationGate() remains exported as a checkpoint
 * counting primitive, but it cannot compute contrasts by itself.
 */
export function analyzeSampled(allRows, ...callerSuppliedInputs) {
  const registeredInput = JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE));
  if (callerSuppliedInputs.length > 0) {
    return {
      status: "registered-live-result-unavailable",
      reason: "the confirmatory analyzer does not accept caller-supplied plan or selection inputs; the registered plan and selection are pinned inside the analyzer",
      registeredInput,
    };
  }
  if (!Array.isArray(allRows)) {
    return {
      status: "registered-live-result-unavailable",
      reason: "raw rows are not an array; malformed rows are checkpoint evidence and are not analysed as outcomes",
      rawRowErrors: ["raw rows are not an array"],
      registeredInput,
    };
  }
  const gate = registrationGate(allRows, REGISTERED_SELECTION);
  if (!gate.conformant) {
    return {
      status: "registered-live-result-unavailable",
      reason: "rows are not exactly the registered 15 scenes x 5 arms x replicate 0 (75 rows); partial rows are checkpoint evidence and are not analysed as outcomes",
      registrationGate: gate,
      registeredInput,
    };
  }
  const rowProblems = rawRowProblems(allRows);
  if (rowProblems.length > 0) {
    return {
      status: "registered-live-result-unavailable",
      reason: "raw rows are malformed; malformed rows are checkpoint evidence and are not analysed as outcomes",
      registrationGate: gate,
      rawRowErrors: rowProblems.slice(0, 25),
      registeredInput,
    };
  }
  const binding = rawRowsBinding(allRows);
  const plan = REGISTERED_PLAN;
  const arms = [...new Set(Object.values(plan.families).flat().flatMap((c) => [c.arm, c.reference]))];
  const reps = completeReplicates(allRows, arms);
  const rows = allRows.filter((r) => reps.includes(r.rep) && arms.includes(r.arm));
  const families = {};
  for (const [name, list] of Object.entries(plan.families)) {
    const res = list.map((c) => contrast(rows, c));
    const adj = holm(res.map((r) => r.p));
    families[name] = res.map((r, i) => ({ ...r, pHolm: adj[i], separated: adj[i] < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0) }));
  }
  const { model, ...rawBinding } = binding;
  return {
    model,
    rawRowsBinding: rawBinding,
    rowsRead: allRows.length,
    rowsUsed: rows.length,
    rowsLeftOut: allRows.length - rows.length,
    completeReplicates: reps,
    scenes: [...new Set(rows.map((r) => r.scene))].sort(),
    arms: armSummary(rows),
    order: orderBalance(rows),
    families,
    registrationGate: gate,
    registeredInput,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const usage = "usage: analyze-sampled.mjs --rows rows.jsonl --plan plan-live.json --out result.json [--selection results/selection.json]\n--plan and --selection are provenance assertions only: when supplied they must be byte-identical to the pinned registered files";
  const args = Object.create(null);
  const allowed = new Set(["--rows", "--plan", "--out", "--selection"]);
  for (let i = 2; i < process.argv.length; i++) {
    const key = process.argv[i];
    if (!allowed.has(key) || i + 1 >= process.argv.length || process.argv[i + 1].startsWith("--") || args[key] !== undefined) {
      console.error(usage);
      process.exit(2);
    }
    args[key] = process.argv[++i];
  }
  if (!args["--rows"] || !args["--plan"] || !args["--out"]) {
    console.error(usage);
    process.exit(2);
  }

  const writeProvenanceRefusal = (kind, error) => {
    const refusal = {
      status: "registered-live-result-unavailable",
      reason: `the supplied ${kind} is not byte-identical to the pinned registered ${kind}; a caller-supplied file cannot redefine the registered population or contrast plan`,
      provenanceMismatch: {
        kind,
        suppliedSha256: error.actualSha256 ?? null,
        pinnedSha256: error.expectedSha256 ?? null,
      },
      registeredInput: JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE)),
    };
    writeFileSync(args["--out"], JSON.stringify(refusal, null, 1) + "\n");
  };
  for (const [flag, kind] of [["--plan", "plan"], ["--selection", "selection"]]) {
    if (!args[flag]) continue;
    try {
      assertRegisteredFileBytes(kind, args[flag]);
    } catch (error) {
      writeProvenanceRefusal(kind, error);
      console.error(`REFUSED: no confirmatory analysis. ${error.message}. A refusal record was written to --out.`);
      process.exit(1);
    }
  }

  const parsed = parseRowsJsonl(readFileSync(args["--rows"], "utf8"));
  if (parsed.errors.length > 0) {
    const refusal = {
      status: "registered-live-result-unavailable",
      reason: "the input JSONL is malformed; malformed rows are checkpoint evidence and are not analysed as outcomes",
      parseErrors: parsed.errors.slice(0, 25),
      registeredInput: JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE)),
    };
    writeFileSync(args["--out"], JSON.stringify(refusal, null, 1) + "\n");
    console.error(`REFUSED: no confirmatory analysis. ${parsed.errors.length} malformed JSONL line(s). A refusal record was written to --out.`);
    process.exit(1);
  }
  const result = analyzeSampled(parsed.rows);
  writeFileSync(args["--out"], JSON.stringify(result, null, 1) + "\n");
  if (result.status === "registered-live-result-unavailable") {
    const g = result.registrationGate;
    if (g) {
      console.error(`REFUSED: no confirmatory analysis. ${g.rowsRead} rows read, ${g.rowsInRegisteredCells} in registered cells, ${g.checkpointCounts.missingCells} cells missing, ${g.checkpointCounts.extraRows} extra, ${g.checkpointCounts.duplicateCells} duplicate. Status: registered-live-result-unavailable. The refusal record was still written to --out as checkpoint evidence.`);
      for (const d of g.deviations) console.error(`deviation: ${d}`);
    } else {
      console.error(`REFUSED: no confirmatory analysis. ${result.reason}. Status: registered-live-result-unavailable.`);
    }
    process.exit(1);
  }
  console.log(`complete replicates ${result.completeReplicates.join(",") || "none"}; rows used ${result.rowsUsed}, left out ${result.rowsLeftOut}; selection sha256 ${result.registeredInput.selection.sha256}; plan sha256 ${result.registeredInput.plan.sha256}`);
  for (const [name, list] of Object.entries(result.families)) {
    for (const r of list) {
      console.log(`[${name}] ${r.arm} - ${r.reference}  ${r.metric}: ${r.difference.toFixed(4)} [${r.ci95[0].toFixed(4)}, ${r.ci95[1].toFixed(4)}]  p=${r.p.toPrecision(3)} holm=${r.pHolm.toPrecision(3)}  scenes=${r.scenes} (+${r.scenesHigher}/-${r.scenesLower}/0${r.scenesTied}) ${r.separated ? "SEPARATED" : "not separated"}`);
    }
  }
}
