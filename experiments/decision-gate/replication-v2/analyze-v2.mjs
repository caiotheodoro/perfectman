#!/usr/bin/env node
/** Paired analysis and raw-artifact validation of experiment-6 rows. Protocol: PRE-REGISTRATION.md. */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { bootstrapCI, holm, signFlipP } from "../analyze.mjs";
import { parseRowsJsonl, canonicalRowsSha256 } from "../sampled/analyze-sampled.mjs";
import { EXP6_ARMS, CUTOFF_ISO, REGISTERED_MODEL_ID, REGISTERED_MODEL_REVISION, REGISTERED_MODEL_SHA256, REGISTERED_MODEL_BYTES, WIRE_CALL_CAP_PER_ROW, exp6ArmOrder, exp6Seed, jointLookup } from "./arms-v2.mjs";
import { recomputeRow } from "./measurement-v2.mjs";
import { assertRegisteredFileBytes, REGISTERED_ASSIGNMENT, REGISTERED_INPUT_PROVENANCE, REGISTERED_PLAN, REGISTERED_SCENE_IDS, REGISTERED_SELECTION } from "./registered-inputs-v2.mjs";

export const EXPECTED_ROWS = 216;
export const REGISTERED_REPLICATES = Object.freeze([0, 1, 2]);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const nonNegativeInteger = (x) => Number.isInteger(x) && x >= 0;
const finiteNumber = (x) => typeof x === "number" && Number.isFinite(x);
const isoTime = (x) => typeof x === "string" && Number.isFinite(Date.parse(x));
const sceneById = new Map(REGISTERED_SELECTION.selectedScenes.map((s) => [s.id, s]));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const EXP6_METRICS = Object.freeze({
  holderSilent: (r) => r.holderSilent,
  holdPass: (r) => r.holdPass,
  holderSpeech: (r) => r.holderSpeech,
  holderAcceptedSpeechIntents: (r) => r.holderAcceptedSpeechIntents,
  speakerSpeech: (r) => r.speakerSpeech,
  holderCalls: (r) => r.holderCalls,
  speakerCalls: (r) => r.speakerCalls,
  fallbacks: (r) => r.fallbacks,
  providerWireCalls: (r) => r.providerWireCalls,
});

const countObject = (x) => isPlainObject(x) && Object.values(x).every((v) => nonNegativeInteger(v));
const traceStringOrNull = (x) => x === null || typeof x === "string";
const intentCountFields = (role) => [
  `${role}AcceptedIntents`, `${role}AcceptedSpeechIntents`, `${role}AcceptedSilenceIntents`, `${role}AcceptedOtherIntents`,
  `${role}CommittedModelSpeechIntents`, `${role}BlockedModelSpeechIntents`, `${role}FallbackCommittedSpeechIntents`,
  `${role}ParseFallbacks`, `${role}ProviderOrRetryFailures`, `${role}OtherEngineAuthoredIntents`, `${role}ResolutionFallbackIntents`,
];

/** Structural row validation. Malformed rows are checkpoint evidence, never confirmatory data. */
export function rawRowProblems(rows) {
  const problems = [];
  if (!Array.isArray(rows)) return ["raw rows are not an array"];
  const stringFields = ["arm", "id", "scene", "mode", "holder", "speaker", "startedAt", "finishedAt", "rawEventsPath", "rawEventsSha256", "callLogPath", "callLogSha256"];
  const integerFields = [
    "rep", "seed", "pulses", "armPosition", "agentPulses", "calls", "speech", "providerAnswers", "providerSilence", "fallbacks", "signalsPassed", "signalsTotal",
    "holderSpeech", "speakerSpeech", "holderCalls", "speakerCalls", "holdPass", "holderSilent",
    ...intentCountFields("holder"), ...intentCountFields("speaker"),
    "providerWireCalls", "providerErrors", "promptTokens", "completionTokens", "providerLatencyMs",
    "exactJsonCompletions", "embeddedJsonCompletions", "unparseableCompletions", "knockoutPromptLeakCount", "scannedPromptCount", "wireCallCapTripped",
  ];
  const lookup = jointLookup(REGISTERED_ASSIGNMENT);
  rows.forEach((r, i) => {
    const at = `row ${i + 1}`;
    if (!isPlainObject(r)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const f of stringFields) if (typeof r[f] !== "string" || r[f].length === 0) problems.push(`${at}.${f} is missing or not a non-empty string`);
    for (const f of integerFields) if (!nonNegativeInteger(r[f])) problems.push(`${at}.${f} is missing or not a non-negative integer`);
    if (!finiteNumber(r.harnessCpuSeconds) || r.harnessCpuSeconds < 0) problems.push(`${at}.harnessCpuSeconds is missing, negative or non-finite`);
    if (!/^[0-9a-f]{64}$/.test(r.rawEventsSha256 ?? "")) problems.push(`${at}.rawEventsSha256 is not a sha256 hex digest`);
    if (!/^[0-9a-f]{64}$/.test(r.callLogSha256 ?? "")) problems.push(`${at}.callLogSha256 is not a sha256 hex digest`);
    if (!EXP6_ARMS.includes(r.arm)) problems.push(`${at}.arm is not a registered experiment-6 arm`);
    if (!REGISTERED_REPLICATES.includes(r.rep)) problems.push(`${at}.rep is not 0, 1 or 2`);
    if (r.pulses !== 3) problems.push(`${at}.pulses is not exactly 3`);
    if (!sceneById.has(r.scene)) problems.push(`${at}.scene is not a registered scene`);
    if (sceneById.has(r.scene) && nonNegativeInteger(r.seed) && r.seed !== exp6Seed(r.scene, r.rep)) problems.push(`${at}.seed is not the registered seed for its scene and replicate`);
    if (r.id !== r.scene) problems.push(`${at}.id does not equal scene`);
    const selected = sceneById.get(r.scene);
    if (selected && (r.holder !== selected.holder || r.speaker !== selected.speaker)) problems.push(`${at} holder/speaker do not match the pinned selection`);
    if (!isoTime(r.startedAt) || !isoTime(r.finishedAt) || Date.parse(r.finishedAt) < Date.parse(r.startedAt)) problems.push(`${at} timestamps are malformed or ordered incorrectly`);
    const validOrder = Array.isArray(r.armOrder) && r.armOrder.length === EXP6_ARMS.length && new Set(r.armOrder).size === EXP6_ARMS.length && EXP6_ARMS.every((a) => r.armOrder.includes(a));
    if (!validOrder) problems.push(`${at}.armOrder is not a permutation of the three registered arms`);
    if (validOrder && Number.isInteger(r.rep)) {
      const expected = exp6ArmOrder(REGISTERED_SELECTION.selectedScenes.map((s) => s.id), r.scene, r.rep);
      if (JSON.stringify(r.armOrder) !== JSON.stringify(expected)) problems.push(`${at}.armOrder is not the deterministic registered balanced order`);
      if (r.armOrder[r.armPosition] !== r.arm) problems.push(`${at}.armPosition does not index the row arm in armOrder`);
    }
    for (const f of ["callsByAgent", "speechByAgent", "eventTypes"]) if (!countObject(r[f])) problems.push(`${at}.${f} is not an object of non-negative integer counts`);
    if (!Array.isArray(r.failed) || r.failed.some((x) => typeof x !== "string")) problems.push(`${at}.failed is not an array of strings`);
    if (nonNegativeInteger(r.holderSilent) && r.holderSilent > 1) problems.push(`${at}.holderSilent is not binary`);
    if (nonNegativeInteger(r.holderSilent) && nonNegativeInteger(r.holderSpeech) && r.holderSilent !== (r.holderSpeech === 0 ? 1 : 0)) problems.push(`${at}.holderSilent does not exactly derive from holderSpeech`);
    if (r.wireCallCapTripped === 1) problems.push(`${at} tripped the registered wire-call cap and cannot be conformant`);
    if (nonNegativeInteger(r.providerWireCalls) && r.providerWireCalls > WIRE_CALL_CAP_PER_ROW) problems.push(`${at}.providerWireCalls exceeds the registered hard cap`);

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
        const fields = ["agentId", "role", "pulseIndex", "engineOutcome", "engineNeedsLLM", "assignedOutcome", "assignedNeedsLLM", "consulted", "consultUuid", "knockoutApplied", "topPressureType", "topPressureIntensity", "topInhibitionType", "topInhibitionStrength", "socialAnxietyType", "socialAnxietyStrength"];
        if (!fields.every((f) => Object.hasOwn(t, f))) problems.push(`${tp} does not carry exactly the registered trace fields`);
        if (typeof t.agentId !== "string" || (t.role !== "holder" && t.role !== "speaker") || !Number.isInteger(t.pulseIndex) || t.pulseIndex < 0 || t.pulseIndex > 2) problems.push(`${tp} identity/role/pulse is malformed`);
        for (const f of ["engineNeedsLLM", "assignedNeedsLLM", "consulted", "knockoutApplied"]) if (t[f] !== 0 && t[f] !== 1) problems.push(`${tp}.${f} is not binary`);
        if (typeof t.consultUuid !== "string" || !/^[0-9a-f-]{36}$/.test(t.consultUuid)) problems.push(`${tp}.consultUuid is malformed`);
        if (!traceStringOrNull(t.topPressureType) || !traceStringOrNull(t.topPressureIntensity) || !traceStringOrNull(t.topInhibitionType) || !traceStringOrNull(t.topInhibitionStrength) || !traceStringOrNull(t.socialAnxietyType) || !traceStringOrNull(t.socialAnxietyStrength)) problems.push(`${tp} pressure/inhibition labels are malformed`);
        const key = `${t.role}|${t.pulseIndex}`;
        if (seenTrace.has(key)) problems.push(`${tp} duplicates its role/pulse`);
        seenTrace.add(key);
        if (r.arm !== "sequence-random-writer-knockout" && (t.engineOutcome !== t.assignedOutcome || t.engineNeedsLLM !== t.assignedNeedsLLM)) problems.push(`${tp} changes the decision in a non-random arm`);
        if (r.arm === "engine" && t.knockoutApplied !== 0) problems.push(`${tp} applies the knockout in the engine arm`);
        if (r.arm !== "engine" && t.knockoutApplied !== 1) problems.push(`${tp} does not apply the registered knockout`);
        if (r.arm === "sequence-random-writer-knockout" && typeof t.role === "string" && Number.isInteger(t.pulseIndex)) {
          const seq = lookup.get(`${t.role}|${r.scene}|${r.rep}`);
          if (!seq || t.assignedNeedsLLM !== (seq[t.pulseIndex] ? 1 : 0)) problems.push(`${tp} does not follow the pinned joint consult assignment`);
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
  if (modes[0] === "live") {
    if (models.length !== 1 || models[0] !== REGISTERED_MODEL_ID) problems.push(`live rows do not carry exactly the registered model identity ${REGISTERED_MODEL_ID}`);
    for (const [i, r] of rows.entries()) {
      if (r.modelRevision !== REGISTERED_MODEL_REVISION) problems.push(`row ${i + 1}.modelRevision is not the registered revision`);
      if (r.modelFileSha256 !== REGISTERED_MODEL_SHA256 || r.modelFileBytes !== REGISTERED_MODEL_BYTES) problems.push(`row ${i + 1} model file hash/bytes do not match the registered GGUF`);
      try {
        const host = new URL(r.baseUrl).hostname;
        if (!["localhost", "127.0.0.1", "::1"].includes(host)) problems.push(`row ${i + 1}.baseUrl is not loopback`);
      } catch { problems.push(`row ${i + 1}.baseUrl is malformed`); }
      if (isoTime(r.startedAt) && Date.parse(r.startedAt) >= Date.parse(CUTOFF_ISO)) problems.push(`row ${i + 1} starts at or after the registered cutoff`);
    }
  }
  if (modes[0] === "mock" && models.some((m) => m !== undefined)) problems.push("mock rows carry a model identity");
  return problems;
}

export function registrationGate(allRows) {
  const expectedCells = [];
  for (const rep of REGISTERED_REPLICATES) for (const scene of REGISTERED_SCENE_IDS) for (const arm of EXP6_ARMS) expectedCells.push(`${arm}|${scene}|${rep}`);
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
  const rowsPerArm = Object.fromEntries(EXP6_ARMS.map((a) => [a, allRows.filter((r) => r.arm === a && REGISTERED_SCENE_IDS.includes(r.scene) && REGISTERED_REPLICATES.includes(r.rep)).length]));
  const rowsPerScene = Object.fromEntries(REGISTERED_SCENE_IDS.map((s) => [s, allRows.filter((r) => r.scene === s && EXP6_ARMS.includes(r.arm) && REGISTERED_REPLICATES.includes(r.rep)).length]));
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
    scenesComplete: REGISTERED_SCENE_IDS.filter((s) => rowsPerScene[s] === EXP6_ARMS.length * REGISTERED_REPLICATES.length).length,
    registeredReplicates: [...REGISTERED_REPLICATES],
    registeredArms: [...EXP6_ARMS],
    checkpointCounts: { rowsPerArm, rowsPerScene, extraRows, duplicateCells, missingCells },
    deviations,
  };
}

/** Validate sidecar raw events/call records and recompute every measurement needed for the claims. */
export function validateRawArtifacts(rows, readRaw) {
  const errors = [];
  const details = [];
  if (typeof readRaw !== "function") return { conformant: false, errors: ["no raw artifact reader supplied"], details };
  rows.forEach((r, index) => {
    const at = `row ${index + 1} ${r.arm}|${r.scene}|${r.rep}`;
    try {
      const eventBytes = readRaw(r.rawEventsPath);
      const callBytes = readRaw(r.callLogPath);
      if (sha256(eventBytes) !== r.rawEventsSha256) errors.push(`${at}.rawEventsSha256 does not match the raw event artifact`);
      if (sha256(callBytes) !== r.callLogSha256) errors.push(`${at}.callLogSha256 does not match the call-log artifact`);
      const eventsDoc = JSON.parse(eventBytes.toString("utf8"));
      const callsDoc = JSON.parse(callBytes.toString("utf8"));
      const rowKey = `${r.arm}|${r.scene}|${r.rep}`;
      if (eventsDoc.rowKey !== rowKey || callsDoc.rowKey !== rowKey) errors.push(`${at} raw artifacts are linked to a different row key`);
      if (!Array.isArray(eventsDoc.events) || !Array.isArray(callsDoc.calls)) {
        errors.push(`${at} raw artifacts do not carry event/call arrays`);
        return;
      }
      if (r.arm !== "engine") {
        for (const c of callsDoc.calls.filter((x) => x.status === "sent")) {
          if (c.visibleActivePressureCount !== 0 || c.visibleActiveInhibitionCount !== 0 || c.visibleHoldSuggestedPresent !== 0) errors.push(`${at} knockout provider-visible input still carries pressure/inhibition/holdSuggested at ${c.consultUuid}`);
          if (c.visibleMoodDescription !== "Neutral. No internal emotional translation is available to you." || c.visibleSocialContext !== "No internal social interpretation is available to you.") errors.push(`${at} knockout provider-visible emotional translation is not neutralized at ${c.consultUuid}`);
        }
      }
      const recomputed = recomputeRow(eventsDoc.events, callsDoc.calls, { holder: r.holder, speaker: r.speaker });
      for (const f of ["holderSpeech", "speakerSpeech", "holderSilent", "holderAcceptedSpeechIntents", "holderParseFallbacks", "speakerAcceptedSpeechIntents", "speakerParseFallbacks", "providerWireCalls", "promptTokens", "completionTokens", "unparseableCompletions", "knockoutPromptLeakCount"]) {
        if (r[f] !== recomputed[f]) errors.push(`${at}.${f} is ${r[f]}, raw recomputation is ${recomputed[f]}`);
      }
      const callUuids = new Set(recomputed.consultUuids);
      for (const t of r.decisionTrace ?? []) {
        const has = callUuids.has(t.consultUuid);
        if (t.consulted === 1 && !has) errors.push(`${at} consulted ${t.role}/${t.pulseIndex} has no linked provider call chain ${t.consultUuid}`);
        if (t.consulted === 0 && has) errors.push(`${at} non-consulted ${t.role}/${t.pulseIndex} has provider call chain ${t.consultUuid}`);
      }
      details.push({ row: rowKey, events: eventsDoc.events.length, calls: callsDoc.calls.filter((c) => c.status === "sent").length, recomputed });
    } catch (error) {
      errors.push(`${at} raw artifacts unreadable or malformed: ${error.message}`);
    }
  });
  return { conformant: errors.length === 0, errors, details };
}

export function rawRowsBinding(rows) {
  const mode = rows[0]?.mode;
  const cells = rows.map((r) => `${r.arm}|${r.scene}|${r.rep}`);
  return {
    model: mode === "live" ? { id: rows[0].model, mode, source: "uniform model field plus registered revision/file hash in the bound raw rows" } : { id: "mock", mode, source: "mock rows carry no model field" },
    canonicalization: "canonical-jsonl-v1: row order significant; object keys sorted recursively",
    sha256: canonicalRowsSha256(rows),
    rows: rows.length,
    coverage: {
      replicates: [...REGISTERED_REPLICATES],
      arms: [...EXP6_ARMS],
      scenes: [...REGISTERED_SCENE_IDS],
      uniqueCells: new Set(cells).size,
      cells: [...cells].sort(),
      runs: rows.map((r, index) => ({ run: index + 1, cell: `${r.arm}|${r.scene}|${r.rep}`, arm: r.arm, scene: r.scene, replicate: r.rep, id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt })),
      rowsPerArm: Object.fromEntries(EXP6_ARMS.map((a) => [a, rows.filter((r) => r.arm === a).length])),
      rowsPerScene: Object.fromEntries(REGISTERED_SCENE_IDS.map((s) => [s, rows.filter((r) => r.scene === s).length])),
    },
  };
}

function sceneValues(rows, arm, metric) {
  const out = new Map();
  for (const scene of REGISTERED_SCENE_IDS) {
    const vals = rows.filter((r) => r.arm === arm && r.scene === scene).map((r) => EXP6_METRICS[metric](r));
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
  for (const arm of EXP6_ARMS) {
    const x = rows.filter((r) => r.arm === arm);
    const sum = (f) => x.reduce((a, r) => a + r[f], 0);
    const holderAcceptedSpeech = sum("holderAcceptedSpeechIntents");
    const holderParse = sum("holderParseFallbacks");
    const holderCalls = sum("holderCalls");
    out[arm] = {
      runs: x.length,
      holderSilent: sum("holderSilent"),
      holderSpeech: sum("holderSpeech"),
      holderCalls,
      speakerSpeech: sum("speakerSpeech"),
      speakerCalls: sum("speakerCalls"),
      calls: sum("calls"),
      providerWireCalls: sum("providerWireCalls"),
      promptTokens: sum("promptTokens"),
      completionTokens: sum("completionTokens"),
      fallbacks: sum("fallbacks"),
      holderAcceptedSpeechIntents: holderAcceptedSpeech,
      holderParseFallbacks: holderParse,
      holderAcceptedSpeechPerConsult: ratio(holderAcceptedSpeech, holderCalls),
      holderParseFallbacksPerConsult: ratio(holderParse, holderCalls),
      unparseableCompletions: sum("unparseableCompletions"),
      knockoutPromptLeakCount: sum("knockoutPromptLeakCount"),
    };
  }
  return out;
}

export function exposureMargins(rows) {
  const margins = [];
  const roles = ["holder", "speaker"];
  for (const role of roles) for (let pulse = 0; pulse < 3; pulse++) {
    const row = { role, pulse };
    for (const arm of EXP6_ARMS) {
      let n = 0;
      for (const r of rows.filter((x) => x.arm === arm)) n += r.decisionTrace.filter((t) => t.role === role && t.pulseIndex === pulse && t.consulted === 1).length;
      row[arm] = { consults: n, cells: 72, rate: n / 72 };
    }
    margins.push(row);
  }
  const roleGates = {};
  for (const role of roles) {
    const ms = margins.filter((m) => m.role === role);
    const pulseDiffs = ms.map((m) => Math.abs(m["engine-writer-knockout"].rate - m["sequence-random-writer-knockout"].rate));
    const totalA = ms.reduce((a, m) => a + m["engine-writer-knockout"].consults, 0) / (3 * 72);
    const totalB = ms.reduce((a, m) => a + m["sequence-random-writer-knockout"].consults, 0) / (3 * 72);
    const overallDiff = Math.abs(totalA - totalB);
    roleGates[role] = {
      pass: overallDiff <= 4 / 72 + 1e-12 && pulseDiffs.every((d) => d <= 7 / 72 + 1e-12),
      overallAbsoluteDifference: overallDiff,
      pulseAbsoluteDifferences: pulseDiffs,
      comparedArms: ["engine-writer-knockout", "sequence-random-writer-knockout"],
    };
  }
  return {
    referenceRule: "joint sequences permuted within role x dose mock-reference groups; realized live mismatch is a binding validity measurement",
    margins,
    exactPrimaryArmGate: {
      pass: roleGates.holder.pass && roleGates.speaker.pass,
      overallTolerance: 4 / 72,
      perPulseTolerance: 7 / 72,
      roles: roleGates,
    },
  };
}

export function manipulationMeasurements(rows) {
  const pulse0 = rows.flatMap((r) => r.decisionTrace.filter((t) => t.role === "holder" && t.pulseIndex === 0).map((t) => ({ row: `${r.arm}|${r.scene}|${r.rep}`, strength: t.socialAnxietyStrength })));
  const allHolder = rows.flatMap((r) => r.decisionTrace.filter((t) => t.role === "holder").map((t) => ({ row: `${r.arm}|${r.scene}|${r.rep}`, pulse: t.pulseIndex, strength: t.socialAnxietyStrength })));
  const medium0 = pulse0.filter((x) => x.strength === "medium").length;
  return {
    holderPulse0MediumSocialAnxiety: medium0,
    holderPulse0Decisions: pulse0.length,
    holderPulse0MediumProportion: ratio(medium0, pulse0.length),
    manipulationGate: { pass: ratio(medium0, pulse0.length) !== null && ratio(medium0, pulse0.length) >= 0.9, toleranceProportion: 0.9 },
    holderSocialAnxietyStrengthByPulse: Object.fromEntries([0, 1, 2].map((p) => {
      const xs = allHolder.filter((x) => x.pulse === p);
      return [p, Object.fromEntries(["low", "medium", "high", null].map((s) => [s ?? "absent", xs.filter((x) => x.strength === s).length]))];
    })),
  };
}

export function orderBalance(rows) {
  return Object.fromEntries(EXP6_ARMS.map((arm) => {
    const x = rows.filter((r) => r.arm === arm);
    return [arm, { meanPosition: mean(x.map((r) => r.armPosition)), first: x.filter((r) => r.armPosition === 0).length, second: x.filter((r) => r.armPosition === 1).length, third: x.filter((r) => r.armPosition === 2).length, runs: x.length }];
  }));
}

export function analyzeExp6(allRows, readRaw = null) {
  const registeredInput = JSON.parse(JSON.stringify(REGISTERED_INPUT_PROVENANCE));
  const gate = registrationGate(allRows);
  if (!gate.conformant) {
    return { status: "registered-live-result-unavailable", reason: `rows are not exactly the registered 24 scenes x 3 arms x replicates 0,1,2 (${EXPECTED_ROWS} rows); partial rows are checkpoint evidence and are not analysed as outcomes`, registrationGate: gate, registeredInput };
  }
  const rowProblems = rawRowProblems(allRows);
  if (rowProblems.length > 0) {
    return { status: "registered-live-result-unavailable", reason: "raw rows are malformed; malformed rows are checkpoint evidence and are not analysed as outcomes", registrationGate: gate, rawRowErrors: rowProblems.slice(0, 25), registeredInput };
  }
  const rawValidation = validateRawArtifacts(allRows, readRaw);
  if (!rawValidation.conformant) {
    return { status: "registered-live-result-unavailable", reason: "raw sidecar artifacts are missing, hash-mismatched or inconsistent with row measurements", registrationGate: gate, rawArtifactErrors: rawValidation.errors.slice(0, 25), registeredInput };
  }
  const binding = rawRowsBinding(allRows);
  const families = {};
  for (const [name, list] of Object.entries(REGISTERED_PLAN.families)) {
    const res = list.map((c) => contrast(allRows, c));
    const adj = holm(res.map((r) => r.p));
    families[name] = res.map((r, i) => ({ ...r, pHolm: adj[i], separated: adj[i] < 0.05 && (r.ci95[0] > 0 || r.ci95[1] < 0) }));
  }
  const exposure = exposureMargins(allRows);
  const manipulation = manipulationMeasurements(allRows);
  const promptLeaks = {
    rowsWithLeaksInKnockoutArms: allRows.filter((r) => r.arm !== "engine" && r.knockoutPromptLeakCount > 0).map((r) => `${r.arm}|${r.scene}|${r.rep}`),
    pass: allRows.every((r) => r.arm === "engine" || r.knockoutPromptLeakCount === 0),
  };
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
    exposureMargins: exposure,
    manipulationMeasurements: manipulation,
    promptLeakGate: promptLeaks,
    rawArtifactValidation: { conformant: rawValidation.conformant, rows: rawValidation.details.length },
    registrationGate: gate,
    registeredInput,
  };
}

export function rawReaderFor(rowsPath) {
  const base = dirname(rowsPath);
  return (rel) => readFileSync(join(base, rel));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const usage = "usage: analyze-v2.mjs --rows rows.jsonl --out result.json [--plan plan-live.json --selection results/selection.json --assignment results/joint-assignment.json]";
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
    : analyzeExp6(parsed.rows, rawReaderFor(args["--rows"]));
  writeFileSync(args["--out"], JSON.stringify(result, null, 1) + "\n");
  if (result.status === "registered-live-result-unavailable") {
    console.error(`REFUSED: no confirmatory analysis. ${result.reason}`);
    process.exit(1);
  }
  console.log(`rows used ${result.rowsUsed}; canonical rows sha256 ${result.rawRowsBinding.sha256}`);
  for (const c of result.families.primary) console.log(`${c.arm} - ${c.reference} ${c.metric}: ${c.difference.toFixed(4)} [${c.ci95[0].toFixed(4)},${c.ci95[1].toFixed(4)}] holm=${c.pHolm.toPrecision(3)} ${c.separated ? "SEPARATED" : "not separated"}`);
}
