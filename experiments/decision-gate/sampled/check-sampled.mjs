#!/usr/bin/env node
/** Focused validation of experiment 4's deterministic artifacts and state-blind wrapper. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stateBlindProvider } from "./arms-sampled.mjs";
import { analyzeSampled, registrationGate } from "./analyze-sampled.mjs";
import { render, validateAnalysisArtifact, validityStatuses } from "./report-sampled.mjs";
import { REGISTERED_INPUT_PROVENANCE } from "./registered-inputs.mjs";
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

const mockRows = readFileSync(join(R, "mock-rows.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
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
assert.equal(validateAnalysisArtifact(mockAnalysis).conformant, true, "the committed mock analysis passes independent report-side conformance validation");
assert.equal(mockAnalysis.registeredInput.selection.sha256, REGISTERED_INPUT_PROVENANCE.selection.sha256, "mock analysis records the pinned selection hash");
assert.equal(mockAnalysis.registeredInput.plan.sha256, REGISTERED_INPUT_PROVENANCE.plan.sha256, "mock analysis records the pinned plan hash");
assert.equal(mockAnalysis.registrationGate.conformant, true, "mock analysis carries the conformant registration-gate record");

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
assert.equal(validateAnalysisArtifact(JSON.parse(readFileSync(join(tmp, "good.json"), "utf8"))).conformant, true);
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
const artifact65 = structuredClone(mockAnalysis);
artifact65.rowsRead = 65;
artifact65.rowsUsed = 65;
artifact65.rowsLeftOut = 0;
artifact65.scenes = scenes13;
const report65 = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": artifact65, "analysis-llama1b.json": artifact65 }));
assert.ok(report65.includes("fails independent report-side validation"), "65-row artifact is explicitly invalid");
assert.ok(!report65.includes(CAUSAL_POSITIVE) && !report65.includes(CAUSAL_NEGATIVE), "65-row artifact renders no causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(report65), "65-row artifact renders no primary verdict table");
assert.ok(!report65.includes("pre-registered result is negative"), "65-row artifact renders no cross-model negative verdict");
assert.equal(validateAnalysisArtifact(artifact65).conformant, false, "report-side validator itself rejects rowsUsed=65");

// Provenance mutation is equally fatal: one changed selection-hash character closes the report.
const badHashAnalysis = structuredClone(mockAnalysis);
badHashAnalysis.registeredInput.selection.sha256 = `0${badHashAnalysis.registeredInput.selection.sha256.slice(1)}`;
assert.equal(validateAnalysisArtifact(badHashAnalysis).conformant, false, "selection hash mutation is rejected");
const badHashReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": badHashAnalysis, "analysis-llama1b.json": badHashAnalysis }));
assert.ok(!badHashReport.includes(CAUSAL_POSITIVE) && !badHashReport.includes(CAUSAL_NEGATIVE), "hash-mutated artifact renders no causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(badHashReport), "hash-mutated artifact renders no primary verdict table");

// The independent verifier's exact two-boolean forgery: flip only primary[0].separated and
// primary[1].separated false -> true in the conformant mock. The validator must recompute the
// registered separation semantics and fail closed; no positive causal or cross-model prose may render.
const booleanForgery = structuredClone(mockAnalysis);
booleanForgery.families.primary[0].separated = true;
booleanForgery.families.primary[1].separated = true;
const booleanForgeryConformance = validateAnalysisArtifact(booleanForgery);
assert.equal(booleanForgeryConformance.conformant, false, "the exact two-boolean separated forgery is rejected");
assert.ok(booleanForgeryConformance.errors.some((e) => e.includes("primary[0].separated")), "the forgery is localized to primary[0].separated");
assert.ok(booleanForgeryConformance.errors.some((e) => e.includes("primary[1].separated")), "the forgery is localized to primary[1].separated");
const booleanForgeryReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": booleanForgery, "analysis-llama1b.json": booleanForgery }));
assert.ok(booleanForgeryReport.includes("fails independent report-side validation"), "the two-boolean forgery is explicitly invalid");
assert.ok(!booleanForgeryReport.includes(CAUSAL_POSITIVE), "the two-boolean forgery renders no positive causal verdict prose");
assert.ok(!booleanForgeryReport.includes(CAUSAL_NEGATIVE), "the two-boolean forgery renders no negative causal verdict prose");
assert.ok(!/^\| P1 \|/m.test(booleanForgeryReport), "the two-boolean forgery renders no primary verdict table");
assert.ok(!booleanForgeryReport.includes("Both measured models meet the registered necessity rule"), "the two-boolean forgery renders no positive cross-model support prose");
assert.ok(!booleanForgeryReport.includes("pre-registered result is negative"), "the two-boolean forgery renders no cross-model negative verdict");

// Internally consistent-looking statistic edits are equally fatal: the report-side validator
// recomputes the deterministic sign-flip p, bootstrap interval and Holm adjustment from the
// ordered registered per-scene values rather than trusting artifact-carried statistics.
const statisticForgery = structuredClone(mockAnalysis);
statisticForgery.families.primary[0].pHolm = 0.01;
statisticForgery.families.primary[0].ci95 = [0.01, 0.4];
statisticForgery.families.primary[0].separated = true;
assert.equal(validateAnalysisArtifact(statisticForgery).conformant, false, "statistic recomputation rejects a counterfeit separated contrast");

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
  "analysis-qwen15.json": mockAnalysis,
  "analysis-llama1b.json": mockAnalysis,
  "live-validity.json": { models: { qwen15: {}, llama1b: {} } },
}));
assert.ok(emptyValidityReport.includes("**invalid**"), "empty per-model validity objects render invalid");
assert.ok(!emptyValidityReport.includes("0 leak strings in 0 blind-arm completions scanned"), "zero scans are never rendered as a leak pass");

// A conformant mock analysis rendered as if live does render verdicts: the gate is the only thing
// that separates the two paths, which is why the refusals above matter.
const conformantReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": mockAnalysis, "analysis-llama1b.json": mockAnalysis }));
assert.ok(conformantReport.includes("separated"), "conformant input renders the family tables");
assert.ok(conformantReport.includes("Secondary family"), "secondary family is rendered");
assert.ok(conformantReport.includes("Manipulation family"), "manipulation family is rendered");
assert.ok(conformantReport.includes("validity check"), "validity status is rendered beside the verdict");

console.log("sampled experiment checks passed");
