#!/usr/bin/env node
/** Focused validation of experiment 4's deterministic artifacts and state-blind wrapper. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { armOrder, stateBlindProvider } from "./arms-sampled.mjs";
import { analyzeSampled, parseRowsJsonl, rawRowProblems, registrationGate, REGISTERED_ARMS } from "./analyze-sampled.mjs";
import { render, validateAnalysisArtifact, validityStatuses } from "./report-sampled.mjs";
import { REGISTERED_INPUT_PROVENANCE, REGISTERED_SCENE_IDS } from "./registered-inputs.mjs";
import { selectionDocument } from "./sample-scenes.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");

const original = {
  motivations: [{ description: "motive" }],
  pressures: [{ description: "pressure" }],
  inhibitions: [{ description: "inhibition" }],
  perceptionPacket: {
    relevantMemories: [{ summary: "memory" }],
    visibleContextEvents: [{ id: "e1" }],
    translatedEmotionalState: {
      moodDescription: "afraid",
      socialContext: "threatened",
      relationalFlavors: [{ targetAgentId: "x", description: "resentment" }],
      pressureDescriptions: ["pressure text"],
      inhibitionDescriptions: ["inhibition text"],
    },
  },
};
const blind = stateBlindProvider(original);
assert.equal(blind.motivations.length, 0);
assert.equal(blind.pressures.length, 0);
assert.equal(blind.inhibitions.length, 0);
assert.equal(blind.perceptionPacket.relevantMemories.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.pressureDescriptions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.relationalFlavors.length, 0);
assert.equal(blind.perceptionPacket.visibleContextEvents.length, 1, "public events stay visible");
assert.equal(original.inhibitions.length, 1, "input not mutated");

const doc = selectionDocument();
const committed = JSON.parse(readFileSync(join(R, "selection.json"), "utf8"));
assert.deepEqual(committed, doc, "selection.json regenerates exactly");
assert.equal(doc.selectedScenes.length, 15);
assert.equal(new Set(doc.selectedScenes.map((s) => s.stratum)).size, 15);
assert.equal(doc.selectedScenes.some((s) => s.id === doc.pilotCellExcluded), false);
assert.equal(doc.frameCells, 59);

const power = JSON.parse(readFileSync(join(R, "power.json"), "utf8"));
assert.equal(power.homogeneousMagnitudeSignDecision.minimumPositiveResultsWhenNoTies, 13);
assert.equal(power.homogeneousMagnitudeSignDecision.maxNegativeResultsPassingWorstCaseHolm, 2);
assert(Math.abs(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.90"] - 0.8159389308936091) < 1e-12);

const mockRowsText = readFileSync(join(R, "mock-rows.jsonl"), "utf8");
const mockRows = mockRowsText.split("\n").filter(Boolean).map((l) => JSON.parse(l));
const strictMockParse = parseRowsJsonl(mockRowsText);
assert.deepEqual(strictMockParse, { rows: mockRows, errors: [] }, "strict JSONL parsing accepts the committed canonical mock rows exactly");
assert.equal(mockRows.length, 75, "15 scenes x 5 mock arms");
for (const row of mockRows.filter((r) => ["always-act", "always-act-blind", "always-act-state-blind"].includes(r.arm))) {
  assert.equal(row.holderCalls, 3, `${row.arm} holder consult count`);
  assert.equal(row.speakerCalls, 3, `${row.arm} speaker consult count`);
}

// Committed artifact checksums: every file results/SHA256SUMS pins must hash as pinned.
for (const line of readFileSync(join(R, "SHA256SUMS"), "utf8").split("\n").filter((l) => l.trim())) {
  const [hash, name] = line.trim().split(/\s+/);
  const actual = createHash("sha256").update(readFileSync(join(R, name))).digest("hex");
  assert.equal(actual, hash, `checksum mismatch on results/${name}`);
}

// Byte-reproducible mock analysis: the committed mock-analysis.json is what the gated analysis
// produces from the committed mock rows. The mock rows are exactly the registered 15 scenes x
// 5 arms x replicate 0, so the registration gate passes; the statistical payload is unchanged and
// the artifact additionally carries the required provenance.
const plan = JSON.parse(readFileSync(join(HERE, "plan-live.json"), "utf8"));
const selection = JSON.parse(readFileSync(join(R, "selection.json"), "utf8"));
const mockAnalysis = analyzeSampled(mockRows);
assert.deepEqual(mockAnalysis, JSON.parse(readFileSync(join(R, "mock-analysis.json"), "utf8")), "mock-analysis.json regenerates exactly under the registration gate");
assert.equal(JSON.stringify(mockAnalysis, null, 1) + "\n", readFileSync(join(R, "mock-analysis.json"), "utf8"), "mock-analysis.json regenerates byte-exactly under the registration gate");
assert.equal(registrationGate(mockRows, selection).conformant, true, "mock rows are the conformant registered design");
assert.equal(validateAnalysisArtifact(mockAnalysis, mockRows, "mock").conformant, true, "the committed mock analysis passes independent report-side conformance validation");
assert.equal(mockAnalysis.registeredInput.selection.sha256, REGISTERED_INPUT_PROVENANCE.selection.sha256, "mock analysis records the pinned selection hash");
assert.equal(mockAnalysis.registeredInput.plan.sha256, REGISTERED_INPUT_PROVENANCE.plan.sha256, "mock analysis records the pinned plan hash");
assert.equal(mockAnalysis.registrationGate.conformant, true, "mock analysis carries the conformant registration-gate record");

// Synthetic live-shaped rows bind the two report model identities without touching or reading the real live output.
const QWEN_MODEL = "qwen2.5-1.5b-instruct-q4_k_m";
const LLAMA_MODEL = "llama-3.2-1b-instruct-q4_k_m";
const asLiveRows = (model) => mockRows.map((r) => ({ ...r, mode: "live", model }));
const qwenRows = asLiveRows(QWEN_MODEL);
const llamaRows = asLiveRows(LLAMA_MODEL);
const qwenAnalysis = analyzeSampled(qwenRows);
const llamaAnalysis = analyzeSampled(llamaRows);
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const liveRowFiles = {
  "rows-qwen15.jsonl": jsonl(qwenRows),
  "rows-llama1b.jsonl": jsonl(llamaRows),
};
assert.equal(qwenAnalysis.status, undefined, "synthetic qwen rows produce a conformant analysis");
assert.equal(llamaAnalysis.status, undefined, "synthetic llama rows produce a conformant analysis");
assert.equal(qwenAnalysis.model.id, QWEN_MODEL, "qwen analysis carries its exact row-bound model identity");
assert.equal(llamaAnalysis.model.id, LLAMA_MODEL, "llama analysis carries its exact row-bound model identity");
assert.notEqual(qwenAnalysis.rawRowsBinding.sha256, llamaAnalysis.rawRowsBinding.sha256, "model identity is inside the canonical row hash");
assert.equal(qwenAnalysis.rawRowsBinding.rows, 75);
assert.equal(qwenAnalysis.rawRowsBinding.coverage.uniqueCells, 75);
assert.deepEqual(qwenAnalysis.rawRowsBinding.coverage.replicates, [0]);
assert.equal(validateAnalysisArtifact(qwenAnalysis, qwenRows, QWEN_MODEL).conformant, true, "exact synthetic qwen artifact/row binding validates");
assert.equal(validateAnalysisArtifact(llamaAnalysis, llamaRows, LLAMA_MODEL).conformant, true, "exact synthetic llama artifact/row binding validates");
assert.equal(validateAnalysisArtifact(qwenAnalysis, qwenRows, LLAMA_MODEL).conformant, false, "the qwen artifact cannot be passed off as the llama model");
assert.equal(validateAnalysisArtifact(qwenAnalysis, llamaRows, QWEN_MODEL).conformant, false, "the qwen artifact cannot bind to rows carrying another model identity");

// --- Regression controls: partial or mismatched live input can never produce a confirmatory verdict. ---

// 13 scenes x 5 arms = 65 rows: the shape the verifier caught. Must be refused end to end.
const scenes13 = [...new Set(mockRows.map((r) => r.scene))].sort().slice(0, 13);
const rows65 = mockRows.filter((r) => scenes13.includes(r.scene));
assert.equal(rows65.length, 65);
const refusal65 = analyzeSampled(rows65);
assert.equal(refusal65.status, "registered-live-result-unavailable");
assert.equal(refusal65.families, undefined, "no families may be computed on partial input");
assert.equal(refusal65.registrationGate.scenesComplete, 13);
assert.equal(refusal65.registrationGate.checkpointCounts.missingCells, 10);
assert.ok(!JSON.stringify(refusal65).includes('"separated"'), "the refusal record carries no separation test at all");

// One row short (74 of 75): still a hard refusal.
const rows74 = mockRows.slice(1);
assert.equal(rows74.length, 74);
assert.equal(analyzeSampled(rows74).status, "registered-live-result-unavailable");

// A full 75 plus any extra row (here a replicate-1 row): extras are protocol deviations, not a subset selection.
const extra = { ...mockRows[0], rep: 1 };
const refusalExtra = analyzeSampled([...mockRows, extra]);
assert.equal(refusalExtra.status, "registered-live-result-unavailable");
assert.ok(refusalExtra.registrationGate.deviations.some((d) => d.includes("outside the registered cells")), "extra rows are recorded as deviations");

// A duplicated cell inside otherwise complete rows: a deviation, never silent deduplication.
const refusalDup = analyzeSampled([...mockRows.slice(1), mockRows[0], mockRows[0]]);
assert.equal(refusalDup.status, "registered-live-result-unavailable");
assert.ok(refusalDup.registrationGate.deviations.some((d) => d.includes("duplicate")), "duplicates are recorded as deviations");

// A scene outside the registered fifteen substituted in: mismatch, refused.
const foreign = { ...mockRows[0], scene: "hold_anxiety_renan_lara", id: "hold_anxiety_renan_lara" };
assert.equal(analyzeSampled([...mockRows.slice(1), foreign]).status, "registered-live-result-unavailable");

// Direct exported-API misuse cannot redefine the registered inputs. The pinned API takes rows only;
// a caller-supplied plan, null selection, or replacement selection is itself a refusal, even on full rows.
assert.equal(refusal65.status, "registered-live-result-unavailable", "direct API call with selection omitted still hard-refuses 65 rows");
assert.equal(analyzeSampled(mockRows, plan).families, undefined, "a caller-supplied plan with selection omitted cannot produce a confirmatory object");
assert.equal(analyzeSampled(mockRows, plan, null).families, undefined, "selection=null cannot produce a confirmatory object");
assert.equal(analyzeSampled(mockRows, plan, null).status, "registered-live-result-unavailable");
const selection13 = { ...selection, selectedScenes: selection.selectedScenes.slice(0, 13) };
assert.equal(analyzeSampled(rows65, plan, selection13).families, undefined, "a replacement 13-scene selection cannot produce a confirmatory object");

// CLI provenance binding: --plan and --selection are assertions that must be byte-identical to the
// committed frozen inputs. Exact bytes pass; a semantically modified replacement fails closed.
const tmp = mkdtempSync(join(tmpdir(), "pm-r12-c2-check-"));
const rows65Path = join(tmp, "rows65.jsonl");
writeFileSync(rows65Path, rows65.map((r) => JSON.stringify(r)).join("\n") + "\n");
const selection13Path = join(tmp, "selection13.json");
writeFileSync(selection13Path, JSON.stringify(selection13, null, 1) + "\n");
const replacementPlan = JSON.parse(JSON.stringify(plan));
replacementPlan.families.primary[0].metric = "speakerSpeech";
const replacementPlanPath = join(tmp, "replacement-plan.json");
writeFileSync(replacementPlanPath, JSON.stringify(replacementPlan, null, 1) + "\n");
const exactSelectionCopyPath = join(tmp, "selection-copy.json");
writeFileSync(exactSelectionCopyPath, readFileSync(join(R, "selection.json")));
const cli = (args) => spawnSync(process.execPath, [join(HERE, "analyze-sampled.mjs"), ...args], { encoding: "utf8" });
const cliGood = cli(["--rows", join(R, "mock-rows.jsonl"), "--plan", join(HERE, "plan-live.json"), "--selection", exactSelectionCopyPath, "--out", join(tmp, "good.json")]);
assert.equal(cliGood.status, 0, `exact-byte selection/plan provenance assertions pass: ${cliGood.stderr}`);
assert.equal(validateAnalysisArtifact(JSON.parse(readFileSync(join(tmp, "good.json"), "utf8")), mockRows, "mock").conformant, true);
const cliRows65 = cli(["--rows", rows65Path, "--plan", join(HERE, "plan-live.json"), "--out", join(tmp, "rows65-analysis.json")]);
assert.notEqual(cliRows65.status, 0, "the original 65-row CLI attack is refused");
const cliRows65Artifact = JSON.parse(readFileSync(join(tmp, "rows65-analysis.json"), "utf8"));
assert.equal(cliRows65Artifact.status, "registered-live-result-unavailable");
assert.equal(cliRows65Artifact.families, undefined, "the original 65-row CLI attack writes no families");
assert.equal(cliRows65Artifact.registrationGate.scenesComplete, 13);
const cliBadSelection = cli(["--rows", rows65Path, "--plan", join(HERE, "plan-live.json"), "--selection", selection13Path, "--out", join(tmp, "bad-selection.json")]);
assert.notEqual(cliBadSelection.status, 0, "replacement 13-scene selection is refused by the CLI");
assert.ok(cliBadSelection.stderr.includes("not byte-identical"), "selection substitution reports provenance mismatch");
assert.equal(JSON.parse(readFileSync(join(tmp, "bad-selection.json"), "utf8")).families, undefined, "selection substitution writes no confirmatory object");
const cliBadPlan = cli(["--rows", join(R, "mock-rows.jsonl"), "--plan", replacementPlanPath, "--out", join(tmp, "bad-plan.json")]);
assert.notEqual(cliBadPlan.status, 0, "replacement plan is refused by the CLI");
assert.ok(cliBadPlan.stderr.includes("not byte-identical"), "plan substitution reports provenance mismatch");
assert.equal(JSON.parse(readFileSync(join(tmp, "bad-plan.json"), "utf8")).families, undefined, "plan substitution writes no confirmatory object");
const reformattedPlanPath = join(tmp, "reformatted-plan.json");
writeFileSync(reformattedPlanPath, JSON.stringify(plan, null, 2) + "\n");
const cliReformattedPlan = cli(["--rows", join(R, "mock-rows.jsonl"), "--plan", reformattedPlanPath, "--out", join(tmp, "reformatted-plan-analysis.json")]);
assert.notEqual(cliReformattedPlan.status, 0, "a semantically identical but not byte-identical plan is refused");
assert.ok(cliReformattedPlan.stderr.includes("not byte-identical"), "reformatted plan reports provenance mismatch");

// The report renders refusal artifacts as checkpoint counts, and the causal verdict sentences cannot appear.
const CAUSAL_POSITIVE = "P1 and P2 are both positive and separated";
const CAUSAL_NEGATIVE = "the live arm does not show that the hold gate measures decisions";
const virtualIo = (files) => ({
  exists: (name) => name in files,
  read: (name) => files[name],
});
const baseFiles = {
  "selection.json": selection,
  "power.json": power,
  "analysis-qwen15.json": refusal65,
  "analysis-llama1b.json": refusal65,
};
const refusalReport = render(virtualIo(baseFiles));
assert.ok(refusalReport.includes("registered-live-result-unavailable"), "checkpoint status is explicit");
assert.ok(!refusalReport.includes(CAUSAL_POSITIVE), "no positive causal verdict language");
assert.ok(!refusalReport.includes(CAUSAL_NEGATIVE), "no negative causal verdict language");
assert.ok(!/^\| P1 \|/m.test(refusalReport), "no primary-family verdict table");
assert.ok(refusalReport.includes("13 of 15 scenes complete") || refusalReport.includes("13 of 15"), "checkpoint counts are rendered");
assert.ok(refusalReport.includes("deviation") || refusalReport.includes("Deviation"), "deviations are rendered");

// Missing artifacts render the not-yet-available checkpoint with all six predeclared validity checks named.
const emptyReport = render(virtualIo({ "selection.json": selection, "power.json": power }));
for (const s of ["prompt leak", "consult imbalance", "fallbacks", "parseability", "repeated-request stochasticity", "contentless speech"]) {
  assert.ok(emptyReport.includes(s), `validity checkpoint names ${s}`);
}
assert.ok(!emptyReport.includes(CAUSAL_POSITIVE) && !emptyReport.includes(CAUSAL_NEGATIVE), "no causal language without artifacts");

// A forged confirmatory-looking object with rowsUsed 65 and only 13 scenes cannot render
// verdict prose, even though it carries families and separated values copied from the mock analysis.
const artifact65 = structuredClone(qwenAnalysis);
const artifact65Llama = structuredClone(llamaAnalysis);
artifact65.rowsRead = 65;
artifact65.rowsUsed = 65;
artifact65.rowsLeftOut = 0;
artifact65.scenes = scenes13;
artifact65Llama.rowsRead = 65;
artifact65Llama.rowsUsed = 65;
artifact65Llama.rowsLeftOut = 0;
artifact65Llama.scenes = scenes13;
const report65 = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": artifact65, "analysis-llama1b.json": artifact65Llama, ...liveRowFiles }));
assert.ok(report65.includes("fails independent report-side validation"), "65-row artifact is explicitly invalid");
assert.ok(!report65.includes(CAUSAL_POSITIVE) && !report65.includes(CAUSAL_NEGATIVE), "65-row artifact renders no causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(report65), "65-row artifact renders no primary verdict table");
assert.ok(!report65.includes("pre-registered result is negative"), "65-row artifact renders no cross-model negative verdict");
assert.equal(validateAnalysisArtifact(artifact65, qwenRows, QWEN_MODEL).conformant, false, "report-side validator itself rejects rowsUsed=65");

// Provenance mutation is equally fatal: one changed selection-hash character closes the report.
const badHashAnalysis = structuredClone(qwenAnalysis);
badHashAnalysis.registeredInput.selection.sha256 = `0${badHashAnalysis.registeredInput.selection.sha256.slice(1)}`;
assert.equal(validateAnalysisArtifact(badHashAnalysis, qwenRows, QWEN_MODEL).conformant, false, "selection hash mutation is rejected");
const badHashReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": badHashAnalysis, "analysis-llama1b.json": badHashAnalysis, ...liveRowFiles }));
assert.ok(!badHashReport.includes(CAUSAL_POSITIVE) && !badHashReport.includes(CAUSAL_NEGATIVE), "hash-mutated artifact renders no causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(badHashReport), "hash-mutated artifact renders no primary verdict table");

// The independent verifier's exact two-boolean forgery: flip only primary[0].separated and
// primary[1].separated false -> true in the conformant mock. The validator must recompute the
// registered separation semantics and fail closed; no positive causal or cross-model prose may render.
const booleanForgery = structuredClone(qwenAnalysis);
booleanForgery.families.primary[0].separated = true;
booleanForgery.families.primary[1].separated = true;
const booleanForgeryConformance = validateAnalysisArtifact(booleanForgery, qwenRows, QWEN_MODEL);
assert.equal(booleanForgeryConformance.conformant, false, "the exact two-boolean separated forgery is rejected");
assert.ok(booleanForgeryConformance.errors.some((e) => e.includes("primary[0].separated")), "the forgery is localized to primary[0].separated");
assert.ok(booleanForgeryConformance.errors.some((e) => e.includes("primary[1].separated")), "the forgery is localized to primary[1].separated");
const booleanForgeryReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": booleanForgery, "analysis-llama1b.json": booleanForgery, ...liveRowFiles }));
assert.ok(booleanForgeryReport.includes("fails independent report-side validation"), "the two-boolean forgery is explicitly invalid");
assert.ok(!booleanForgeryReport.includes(CAUSAL_POSITIVE), "the two-boolean forgery renders no positive causal verdict prose");
assert.ok(!booleanForgeryReport.includes(CAUSAL_NEGATIVE), "the two-boolean forgery renders no negative causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(booleanForgeryReport), "the two-boolean forgery renders no primary verdict table");
assert.ok(!booleanForgeryReport.includes("Both measured models meet the registered necessity rule"), "the two-boolean forgery renders no positive cross-model support prose");
assert.ok(!booleanForgeryReport.includes("pre-registered result is negative"), "the two-boolean forgery renders no cross-model negative verdict");

// Internally consistent-looking statistic edits are equally fatal: the report-side validator
// recomputes the deterministic sign-flip p, bootstrap interval and Holm adjustment from the
// ordered registered per-scene values rather than trusting artifact-carried statistics.
const statisticForgery = structuredClone(qwenAnalysis);
statisticForgery.families.primary[0].pHolm = 0.01;
statisticForgery.families.primary[0].ci95 = [0.01, 0.4];
statisticForgery.families.primary[0].separated = true;
assert.equal(validateAnalysisArtifact(statisticForgery, qwenRows, QWEN_MODEL).conformant, false, "statistic recomputation rejects a counterfeit separated contrast");

// A malformed or empty analysis artifact is unavailable/invalid, never a verdict.
const malformedAnalysisReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": {}, "analysis-llama1b.json": null }));
assert.ok(malformedAnalysisReport.includes("fails independent report-side validation"), "empty analysis artifacts are explicitly invalid");
assert.ok(!malformedAnalysisReport.includes(CAUSAL_POSITIVE) && !malformedAnalysisReport.includes(CAUSAL_NEGATIVE), "empty analysis artifacts render no causal verdict prose");

// Validity is fail-closed. Missing, empty or zero-scan validity objects cannot be evidence of no leak.
assert.equal(validityStatuses(null, mockAnalysis).leak.status, "not yet available");
assert.equal(validityStatuses(null, mockAnalysis).consultImbalance.status, "not yet available", "even consult imbalance is unavailable while the validity artifact itself is missing");
assert.equal(validityStatuses({}, mockAnalysis).leak.status, "invalid");
const validMeasurement = {
  rows: 75,
  completeRows: 75,
  completions: 100,
  completionsLinkedToRows: 100,
  repeatedRequests: 0,
  repeatedWithDifferentCompletion: 0,
  speechIntent: 10,
  speechIntentWithoutContent: 0,
  unparseable: 0,
  byArm: {
    "always-act-blind": { rows: 15, completions: 50, inhibitionLeakStrings: 0, dynamicStateLeakStrings: 0 },
    "always-act-state-blind": { rows: 15, completions: 50, inhibitionLeakStrings: 0, dynamicStateLeakStrings: 0 },
  },
};
assert.equal(validityStatuses(validMeasurement, mockAnalysis).leak.status, "pass", "positive scanned-completions evidence can pass the leak check");
const zeroScan = structuredClone(validMeasurement);
zeroScan.byArm["always-act-blind"].completions = 0;
zeroScan.byArm["always-act-state-blind"].completions = 0;
assert.equal(validityStatuses(zeroScan, mockAnalysis).leak.status, "invalid", "zero scanned blind-arm completions cannot pass");
const leaking = structuredClone(validMeasurement);
leaking.byArm["always-act-state-blind"].dynamicStateLeakStrings = 1;
assert.equal(validityStatuses(leaking, mockAnalysis).leak.status, "VALIDITY FAILURE", "a real recorded leak still renders as failure");
const emptyValidityReport = render(virtualIo({
  ...baseFiles,
  "analysis-qwen15.json": qwenAnalysis,
  "analysis-llama1b.json": llamaAnalysis,
  ...liveRowFiles,
  "live-validity.json": { models: { qwen15: {}, llama1b: {} } },
}));
assert.ok(emptyValidityReport.includes("**invalid**"), "empty per-model validity objects render invalid");
assert.ok(!emptyValidityReport.includes("0 leak strings in 0 blind-arm completions scanned"), "zero scans are never rendered as a leak pass");

// Exact successful binding: synthetic live-shaped rows and artifacts for both expected models render
// the full conformant path. A mock artifact cannot be passed off as either live model.
const conformantReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": qwenAnalysis, "analysis-llama1b.json": llamaAnalysis, ...liveRowFiles }));
assert.ok(conformantReport.includes("separated"), "conformant input renders the family tables");
assert.ok(conformantReport.includes("Secondary family"), "secondary family is rendered");
assert.ok(conformantReport.includes("Manipulation family"), "manipulation family is rendered");
assert.ok(conformantReport.includes("validity check"), "validity status is rendered beside the verdict");
assert.ok(conformantReport.includes("Artifact authenticity boundary"), "the report states the authenticity boundary");
const mockAsLiveReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": mockAnalysis, "analysis-llama1b.json": mockAnalysis, "rows-qwen15.jsonl": jsonl(mockRows), "rows-llama1b.jsonl": jsonl(mockRows) }));
assert.ok(mockAsLiveReport.includes("fails independent report-side validation"), "mock artifacts cannot be passed off as live-model artifacts");
assert.ok(!mockAsLiveReport.includes(CAUSAL_POSITIVE) && !mockAsLiveReport.includes(CAUSAL_NEGATIVE), "mock-as-live renders no causal verdict prose");


// The fourteen one-step statistic/direction attacks independently used in round-12 verification remain
// rejected when the artifact is otherwise exact and the correct committed rows are supplied.
const statisticAttackSpecs = [
  ["significant Holm p only", (a) => { a.families.primary[0].pHolm = 0.01; a.families.primary[0].separated = true; }],
  ["positive interval only", (a) => { a.families.primary[0].ci95 = [0.01, 0.4]; a.families.primary[0].separated = true; }],
  ["significant statistics but separated false", (a) => { a.families.primary[0].pHolm = 0.01; a.families.primary[0].ci95 = [0.01, 0.4]; a.families.primary[0].separated = false; }],
  ["superficially positive adjusted statistics", (a) => { a.families.primary[0].pHolm = 0.01; a.families.primary[0].ci95 = [0.01, 0.4]; a.families.primary[0].separated = true; }],
  ["superficially positive raw and adjusted statistics", (a) => { a.families.primary[0].p = 0.001; a.families.primary[0].pHolm = 0.01; a.families.primary[0].ci95 = [0.01, 0.4]; a.families.primary[0].separated = true; }],
  ["negative interval with positive difference", (a) => { a.families.primary[0].p = 0.001; a.families.primary[0].pHolm = 0.01; a.families.primary[0].ci95 = [-0.4, -0.01]; a.families.primary[0].separated = true; }],
  ["difference sign flipped only", (a) => { a.families.primary[0].difference = -a.families.primary[0].difference; }],
  ["difference set positive-large only", (a) => { a.families.primary[0].difference = 99; }],
  ["direction counts forged only", (a) => { a.families.primary[0].scenesHigher = 15; a.families.primary[0].scenesLower = 0; a.families.primary[0].scenesTied = 0; }],
  ["P3 separated boolean flipped", (a) => { a.families.primary[2].separated = false; }],
  ["P3 Holm p epsilon perturbation", (a) => { a.families.primary[2].pHolm += 0.000001; }],
  ["P3 interval endpoint epsilon perturbation", (a) => { a.families.primary[2].ci95[0] += 0.000001; }],
  ["P3 raw sign-flip p epsilon perturbation", (a) => { a.families.primary[2].p += 0.000001; }],
  ["P3 exactness flag flipped", (a) => { a.families.primary[2].pExact = !a.families.primary[2].pExact; }],
];
for (const [name, mutate] of statisticAttackSpecs) {
  const attack = structuredClone(qwenAnalysis);
  mutate(attack);
  assert.equal(validateAnalysisArtifact(attack, qwenRows, QWEN_MODEL).conformant, false, `round-12 statistic attack remains rejected: ${name}`);
}

// --- Artifact-authenticity controls: exact raw-row binding, scene attribution and raw-row tampering. ---
const validation = (artifact, rows = qwenRows, model = QWEN_MODEL) => validateAnalysisArtifact(artifact, rows, model);
const mustReject = (artifact, rows, model, fragment, what) => {
  const result = validation(artifact, rows, model);
  assert.equal(result.conformant, false, `${what} is rejected`);
  if (fragment) assert.ok(result.errors.some((e) => e.includes(fragment)), `${what} is localized: missing ${fragment}; got ${result.errors.slice(0, 4).join(" | ")}`);
  return result;
};

// A fully internally consistent counterfeit analysis can validate against counterfeit rows, but it
// cannot validate against the committed rows it claims to summarize. This is the strong residual
// attack from round 12, now closed by exact row binding.
const counterfeitRows = qwenRows.map((r) => {
  if (!["always-act", "coin-act"].includes(r.arm)) return r;
  return {
    ...r,
    holderSpeech: r.holderSpeech + 2,
    speech: r.speech + 2,
    speechByAgent: { ...r.speechByAgent, [r.holder]: (r.speechByAgent[r.holder] ?? 0) + 2 },
    eventTypes: { ...r.eventTypes, message_sent: (r.eventTypes.message_sent ?? 0) + 2 },
  };
});
const counterfeitAnalysis = analyzeSampled(counterfeitRows);
assert.equal(validateAnalysisArtifact(counterfeitAnalysis, counterfeitRows, QWEN_MODEL).conformant, true, "synthetic counterfeit rows are internally consistent as a control");
mustReject(counterfeitAnalysis, qwenRows, QWEN_MODEL, "canonical hash", "an internally consistent counterfeit analysis bound to the wrong rows");

// Direct perScene forgery and scene-key reversal are rejected even when the registered keys are all present.
const perSceneForgery = structuredClone(qwenAnalysis);
const firstScene = REGISTERED_SCENE_IDS[0];
perSceneForgery.families.primary[0].perScene[firstScene] += 1;
mustReject(perSceneForgery, qwenRows, QWEN_MODEL, "perScene", "a counterfeit perScene value");
const sceneReversal = structuredClone(qwenAnalysis);
const sceneKeys = [...REGISTERED_SCENE_IDS];
const originalValues = sceneKeys.map((k) => sceneReversal.families.primary[0].perScene[k]);
sceneKeys.forEach((k, i) => {
  sceneReversal.families.primary[0].perScene[k] = originalValues[sceneKeys.length - 1 - i];
});
mustReject(sceneReversal, qwenRows, QWEN_MODEL, "perScene", "scene-key reversal inside perScene");

// Holder sensitivity, arm summary and arm/reference mean forgeries are recomputed from rows and rejected.
const holderForgery = structuredClone(qwenAnalysis);
holderForgery.families.primary[0].holderClusterSensitivity.difference = 99;
holderForgery.families.primary[0].holderClusterSensitivity.ci95 = [98, 100];
holderForgery.families.primary[0].holderClusterSensitivity.p = 0;
mustReject(holderForgery, qwenRows, QWEN_MODEL, "holderClusterSensitivity", "holder-cluster sensitivity forgery");
const armSummaryForgery = structuredClone(qwenAnalysis);
armSummaryForgery.arms.engine.holderSpeech = 0;
armSummaryForgery.arms.engine.holdPass = 15;
mustReject(armSummaryForgery, qwenRows, QWEN_MODEL, "arm summaries", "engine arm-summary forgery");
const shiftedMeansForgery = structuredClone(qwenAnalysis);
shiftedMeansForgery.families.primary[0].armMean += 10;
shiftedMeansForgery.families.primary[0].referenceMean += 10;
mustReject(shiftedMeansForgery, qwenRows, QWEN_MODEL, "arm/reference means", "paired arm/reference mean forgery");

// Canonical hash/coverage metadata cannot be forged, and input row order is inside the canonical hash.
const hashForgery = structuredClone(qwenAnalysis);
hashForgery.rawRowsBinding.sha256 = `0${hashForgery.rawRowsBinding.sha256.slice(1)}`;
mustReject(hashForgery, qwenRows, QWEN_MODEL, "canonical hash", "canonical row-hash forgery");
const coverageForgery = structuredClone(qwenAnalysis);
coverageForgery.rawRowsBinding.coverage.cells[0] = "engine|forged_scene|0";
mustReject(coverageForgery, qwenRows, QWEN_MODEL, "coverage", "cell coverage forgery");
mustReject(qwenAnalysis, [...qwenRows].reverse(), QWEN_MODEL, "canonical hash", "input-row order reversal");

// Raw-row omission, replacement, duplication and malformed rows fail closed at both analyzer and report boundaries.
const omittedRows = qwenRows.slice(1);
assert.equal(analyzeSampled(omittedRows).status, "registered-live-result-unavailable", "one omitted raw row hard-refuses analysis");
mustReject(qwenAnalysis, omittedRows, QWEN_MODEL, "do not regenerate", "one omitted committed raw row");
const replacementRows = structuredClone(qwenRows);
replacementRows[0].holderSpeech += 1;
replacementRows[0].speech += 1;
replacementRows[0].speechByAgent[replacementRows[0].holder] += 1;
replacementRows[0].eventTypes.message_sent = (replacementRows[0].eventTypes.message_sent ?? 0) + 1;
mustReject(qwenAnalysis, replacementRows, QWEN_MODEL, "canonical hash", "one replaced raw-row value");
const timestampReplacementRows = structuredClone(qwenRows);
timestampReplacementRows[0].startedAt = "2026-12-05T00:00:00.000Z";
mustReject(qwenAnalysis, timestampReplacementRows, QWEN_MODEL, "canonical hash", "one replaced non-statistical raw-row field");
const duplicatedRows = [...qwenRows, qwenRows[0]];
assert.equal(analyzeSampled(duplicatedRows).status, "registered-live-result-unavailable", "one duplicated raw row hard-refuses analysis");
mustReject(qwenAnalysis, duplicatedRows, QWEN_MODEL, "do not regenerate", "one duplicated committed raw row");
const malformedRows = structuredClone(qwenRows);
delete malformedRows[0].holderSpeech;
assert.equal(analyzeSampled(malformedRows).status, "registered-live-result-unavailable", "a malformed measurement field hard-refuses analysis");
assert.equal(analyzeSampled(null).status, "registered-live-result-unavailable", "a non-array row input hard-refuses analysis");
mustReject(qwenAnalysis, malformedRows, QWEN_MODEL, "malformed", "a malformed committed raw row");

// Scene-key substitution and scene-label reversal in the rows themselves are detected relative to the artifact.
const sceneSubstitutionRows = structuredClone(qwenRows);
sceneSubstitutionRows[0].scene = REGISTERED_SCENE_IDS[1];
sceneSubstitutionRows[0].id = REGISTERED_SCENE_IDS[1];
assert.equal(analyzeSampled(sceneSubstitutionRows).status, "registered-live-result-unavailable", "scene substitution hard-refuses analysis");
mustReject(qwenAnalysis, sceneSubstitutionRows, QWEN_MODEL, null, "scene-key substitution in raw rows");
const sceneInfo = Object.fromEntries(selection.selectedScenes.map((x) => [x.id, x]));
const sceneA = REGISTERED_SCENE_IDS[0];
const sceneB = REGISTERED_SCENE_IDS[REGISTERED_SCENE_IDS.length - 1];
const renameRowAgents = (r, fromScene, toScene) => {
  const from = sceneInfo[fromScene];
  const to = sceneInfo[toScene];
  const rename = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k === from.holder ? to.holder : k === from.speaker ? to.speaker : k, v]));
  return {
    ...r,
    scene: toScene,
    id: toScene,
    holder: to.holder,
    speaker: to.speaker,
    speechByAgent: rename(r.speechByAgent),
    callsByAgent: rename(r.callsByAgent),
  };
};
const reversedSceneRows = qwenRows.map((r) => {
  if (r.scene === sceneA) return renameRowAgents(r, sceneA, sceneB);
  if (r.scene === sceneB) return renameRowAgents(r, sceneB, sceneA);
  return r;
});
assert.ok(rawRowProblems(reversedSceneRows).length > 0, "scene-label reversal without seed correction is malformed");
const reseededReversedSceneRows = reversedSceneRows.map((r) => {
  const info = sceneInfo[r.scene];
  const order = armOrder(REGISTERED_ARMS, r.scene, r.rep);
  return { ...r, holder: info.holder, speaker: info.speaker, seed: qwenRows.find((x) => x.scene === r.scene).seed, armOrder: order, armPosition: order.indexOf(r.arm) };
});
assert.equal(rawRowProblems(reseededReversedSceneRows).length, 0, "scene-label reversal with consistent metadata is structurally well-formed");
mustReject(qwenAnalysis, reseededReversedSceneRows, QWEN_MODEL, "canonical hash", "scene-label reversal in raw rows relative to the analysis artifact");

// Round-13 hardening attacks: ambiguous JSONL lexical forms can never reach the canonical-row hash.
const canonicalQwenJsonl = jsonl(qwenRows);
const duplicateKeyJsonl = canonicalQwenJsonl.replace(`"model":"${QWEN_MODEL}"`, `"model":"${LLAMA_MODEL}","model":"${QWEN_MODEL}"`);
assert.notEqual(duplicateKeyJsonl, canonicalQwenJsonl, "the duplicate-key attack changes the first row lexical bytes");
const duplicateKeyParsed = parseRowsJsonl(duplicateKeyJsonl);
assert.ok(duplicateKeyParsed.errors.some((e) => e.includes(`line 1 duplicate object key "model"`)), "a hidden first model value behind a duplicate key is rejected");
assert.equal(duplicateKeyParsed.rows.length, 74, "the duplicate-key line does not enter the parsed row sequence");
const escapedDuplicateKeyJsonl = canonicalQwenJsonl.replace(`"model":"${QWEN_MODEL}"`, `"mod\\u0065l":"${LLAMA_MODEL}","model":"${QWEN_MODEL}"`);
assert.ok(parseRowsJsonl(escapedDuplicateKeyJsonl).errors.some((e) => e.includes(`duplicate object key "model"`)), "escape-decoded duplicate keys are rejected");
assert.ok(parseRowsJsonl(`{"outer":{"hidden":1,"hidden":2}}\n`).errors.some((e) => e.includes(`duplicate object key "hidden"`)), "duplicate keys nested below the row root are rejected");
const numericCollapseJsonl = canonicalQwenJsonl.replace(`"pulses":3`, `"pulses":3.000000000000000000000000000001`);
assert.notEqual(numericCollapseJsonl, canonicalQwenJsonl, "the numeric lexical-collapse attack changes row bytes");
const numericCollapseParsed = parseRowsJsonl(numericCollapseJsonl);
assert.ok(numericCollapseParsed.errors.some((e) => e.includes(`line 1 noncanonical numeric lexical form "3.000000000000000000000000000001"`) && e.includes(`canonical numeric spelling is "3"`)), "a precision-collapsed numeric lexeme is rejected with its canonical spelling");
assert.equal(numericCollapseParsed.rows.length, 74, "the noncanonical-number line does not enter the parsed row sequence");
const duplicateLlamaKeyJsonl = jsonl(llamaRows).replace(`"model":"${LLAMA_MODEL}"`, `"model":"${QWEN_MODEL}","model":"${LLAMA_MODEL}"`);
const duplicateKeyReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": qwenAnalysis, "analysis-llama1b.json": llamaAnalysis, "rows-qwen15.jsonl": duplicateKeyJsonl, "rows-llama1b.jsonl": duplicateLlamaKeyJsonl }));
assert.ok(duplicateKeyReport.includes(`duplicate object key "model"`), "duplicate-key JSONL is an explicit report-side validation failure");
assert.ok(!duplicateKeyReport.includes(CAUSAL_POSITIVE) && !duplicateKeyReport.includes(CAUSAL_NEGATIVE), "duplicate-key JSONL renders no causal verdict prose");
for (const [lexeme, canonical] of [["1e0", "1"], ["-0", "0"], ["9007199254740993", "9007199254740992"]]) {
  const variant = canonicalQwenJsonl.replace(`"pulses":3`, `"pulses":${lexeme}`);
  assert.ok(parseRowsJsonl(variant).errors.some((e) => e.includes("noncanonical numeric lexical form") && e.includes(JSON.stringify(canonical))), `numeric lexical variant ${lexeme} is rejected`);
}

// Registered arm order is exact deterministic structure, not merely any row-carried permutation.
const rotate = (xs, n) => xs.map((_, i) => xs[(i + n) % xs.length]);
const wrongUniformOrderRows = structuredClone(qwenRows);
for (const r of wrongUniformOrderRows) {
  r.armOrder = rotate(r.armOrder, 1);
  r.armPosition = r.armOrder.indexOf(r.arm);
}
assert.equal(rawRowProblems(wrongUniformOrderRows).filter((e) => e.includes("armOrder is not exactly the deterministic registered armOrder")).length, 75, "every wrong uniform deterministic armOrder is rejected");
assert.equal(analyzeSampled(wrongUniformOrderRows).status, "registered-live-result-unavailable", "wrong uniform deterministic armOrder hard-refuses analysis");
const crossInconsistentOrderRows = structuredClone(qwenRows);
const firstOrderScene = crossInconsistentOrderRows[0].scene;
crossInconsistentOrderRows.filter((r) => r.scene === firstOrderScene).forEach((r, index) => {
  r.armOrder = rotate(r.armOrder, index);
  r.armPosition = r.armOrder.indexOf(r.arm);
});
assert.ok(rawRowProblems(crossInconsistentOrderRows).some((e) => e.includes("armOrder is not exactly the deterministic registered armOrder")), "mutually inconsistent row-carried arm orders are rejected");
assert.equal(analyzeSampled(crossInconsistentOrderRows).status, "registered-live-result-unavailable", "cross-row inconsistent armOrder hard-refuses analysis");

// Internally implausible replacement measurements are malformed even when every individual field is
// numeric and in range. Each expected fragment is the exact reducer invariant that rejects it.
const derivedAttackSpecs = [
  ["holder speech mismatch", (r) => { r.holderSpeech = (r.speechByAgent[r.holder] ?? 0) + 1; }, "holderSpeech does not exactly equal speechByAgent[holder]"],
  ["speaker speech mismatch", (r) => { r.speakerSpeech = (r.speechByAgent[r.speaker] ?? 0) + 1; }, "speakerSpeech does not exactly equal speechByAgent[speaker]"],
  ["holder calls mismatch", (r) => { r.holderCalls = (r.callsByAgent[r.holder] ?? 0) + 1; }, "holderCalls does not exactly equal callsByAgent[holder]"],
  ["speaker calls mismatch", (r) => { r.speakerCalls = (r.callsByAgent[r.speaker] ?? 0) + 1; }, "speakerCalls does not exactly equal callsByAgent[speaker]"],
  ["speech total mismatch", (r) => { r.speech += 1; }, "speech does not exactly equal the sum of speechByAgent"],
  ["calls total mismatch", (r) => { r.calls += 1; }, "calls does not exactly equal the sum of callsByAgent"],
  ["message event mismatch", (r) => { r.eventTypes.message_sent = (r.eventTypes.message_sent ?? 0) + 1; }, "speech does not exactly equal message_sent plus reply_sent in eventTypes"],
  ["agent pulse mismatch", (r) => { r.agentPulses += 1; }, "agentPulses does not exactly equal pulses times the two row agents"],
  ["provider silence inversion", (r) => { r.providerAnswers = 0; r.providerSilence = 1; }, "providerSilence exceeds providerAnswers"],
  ["provider answers above calls", (r) => { r.providerAnswers = r.calls + 1; }, "providerAnswers exceeds calls"],
  ["fallback below committed failure count", (r) => { r.fallbacks = 0; r.eventTypes.llm_failure = 1; }, "fallbacks is below the committed llm_failure count in eventTypes"],
  ["signals passed above total", (r) => { r.signalsPassed = r.signalsTotal + 1; }, "signalsPassed exceeds signalsTotal"],
  ["failed-list length mismatch", (r) => { r.failed = [...r.failed, "forged-signal"]; }, "failed length does not exactly equal signalsTotal minus signalsPassed"],
  ["hold pass inversion", (r) => { r.holdPass = 1 - r.holdPass; }, "holdPass is not exactly the registered signalsPassed === signalsTotal && signalsTotal > 0 derivation"],
  ["speech agent key omission", (r) => { delete r.speechByAgent[r.holder]; }, "speechByAgent keys are not exactly the row's holder and speaker"],
  ["calls agent key omission", (r) => { delete r.callsByAgent[r.speaker]; }, "callsByAgent keys are not exactly the row's holder and speaker"],
];
for (const [name, mutate, fragment] of derivedAttackSpecs) {
  const attackRows = structuredClone(qwenRows);
  mutate(attackRows[0]);
  const problems = rawRowProblems(attackRows);
  assert.ok(problems.some((e) => e.includes(fragment)), `${name} is rejected by its exact derived-field invariant`);
  assert.equal(analyzeSampled(attackRows).status, "registered-live-result-unavailable", `${name} hard-refuses analysis`);
}

// Missing or malformed committed row files close the rendering path even for an otherwise exact artifact.
const missingRowsReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": qwenAnalysis, "analysis-llama1b.json": llamaAnalysis }));
assert.ok(missingRowsReport.includes("committed raw row file rows-qwen15.jsonl is missing"), "missing row files are explicit validation failures");
assert.ok(!missingRowsReport.includes(CAUSAL_POSITIVE) && !missingRowsReport.includes(CAUSAL_NEGATIVE), "missing row files render no causal verdict prose");
const malformedJsonlReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": qwenAnalysis, "analysis-llama1b.json": llamaAnalysis, "rows-qwen15.jsonl": `${jsonl(qwenRows)}{not json}\n`, "rows-llama1b.jsonl": `${jsonl(llamaRows)}{not json}\n` }));
assert.ok(malformedJsonlReport.includes("not valid JSON"), "malformed JSONL is an explicit validation failure");
assert.ok(!malformedJsonlReport.includes(CAUSAL_POSITIVE) && !malformedJsonlReport.includes(CAUSAL_NEGATIVE), "malformed JSONL renders no causal verdict prose");
assert.ok(parseRowsJsonl(jsonl(qwenRows).replace("\n", "\n\n")).errors.some((e) => e.includes("blank lines are not JSON rows")), "an interior blank JSONL line is malformed");

console.log("sampled experiment checks passed");
