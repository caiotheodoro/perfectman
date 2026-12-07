#!/usr/bin/env node
/** Focused validation of experiment 5's deterministic artifacts, random control, knockout and report binding. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseRowsJsonl } from "../sampled/analyze-sampled.mjs";
import { REPLICATION_ARMS, decisionInputKnockout } from "./arms-replication.mjs";
import { analyzeReplication, rawRowProblems, registrationGate, EXPECTED_ROWS } from "./analyze-replication.mjs";
import { render, validateAnalysisArtifact } from "./report-replication.mjs";
import { REGISTERED_INPUT_PROVENANCE, REGISTERED_SCENE_IDS, REGISTERED_ASSIGNMENT } from "./registered-inputs.mjs";
import { selectionDocument } from "./scenes-replication.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");

// Knockout is exact and non-mutating: direct decision inputs vanish, public events and other state remain.
const original = {
  pressures: [{ type: "urge_to_message", intensity: "medium" }],
  inhibitions: [{ type: "social_anxiety_block", strength: "medium" }],
  motivations: [{ description: "kept" }],
  perceptionPacket: {
    visibleContextEvents: [{ id: "public-event" }],
    translatedEmotionalState: {
      moodDescription: "afraid",
      pressureDescriptions: ["reply now"],
      inhibitionDescriptions: ["do not reply"],
    },
  },
};
const blind = decisionInputKnockout(original);
assert.equal(blind.pressures.length, 0);
assert.equal(blind.inhibitions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.pressureDescriptions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length, 0);
assert.equal(blind.perceptionPacket.visibleContextEvents.length, 1, "public events stay visible");
assert.equal(blind.motivations.length, 1, "motivations are outside this narrow knockout");
assert.equal(original.inhibitions.length, 1, "input is not mutated");

// Selection and power regenerate exactly and match the frozen design constraints.
const selection = selectionDocument();
assert.deepEqual(JSON.parse(readFileSync(join(R, "selection.json"), "utf8")), selection, "selection.json regenerates exactly");
assert.equal(selection.selectedScenes.length, 24);
assert.equal(selection.frameCells, 60);
for (const dose of [0.5, 0.6, 0.7]) assert.equal(selection.selectedScenes.filter((s) => s.dose === dose).length, 8, `dose ${dose} has exactly 8 scenes`);
for (const s of selection.selectedScenes) assert(s.seedSocialAnxietyInhibitionScore >= 0.4 && s.seedSocialAnxietyInhibitionScore < 0.65, "selected input dose is in the registered moderate band");
const power = JSON.parse(readFileSync(join(R, "power.json"), "utf8"));
assert.equal(power.homogeneousMagnitudeSignDecision.minimumPositiveResultsWhenNoTies, 18);
assert(Math.abs(power.homogeneousMagnitudeSignDecision.exactPowerByPositiveSceneProbability["0.80000"] - 0.8110710551188801) < 1e-12);
assert.equal(power.computeCostBound.rows, 216);
assert.equal(power.computeCostBound.gpuSeconds, 0);
assert.equal(power.computeCostBound.usd, 0);

// Checksum-pinned artifacts.
for (const line of readFileSync(join(R, "SHA256SUMS"), "utf8").split("\n").filter((l) => l.trim())) {
  const [hash, name] = line.trim().split(/\s+/);
  assert.equal(createHash("sha256").update(readFileSync(join(R, name))).digest("hex"), hash, `checksum mismatch on results/${name}`);
}

// Strict row parsing, exact coverage, provenance and byte-exact analysis regeneration.
const mockRowsText = readFileSync(join(R, "mock-rows.jsonl"), "utf8");
const strict = parseRowsJsonl(mockRowsText);
assert.deepEqual(strict.errors, [], "strict JSONL parsing accepts committed mock rows");
const rows = strict.rows;
assert.equal(rows.length, EXPECTED_ROWS);
assert.deepEqual(rawRowProblems(rows), [], "committed mock rows pass structural validation");
assert.equal(registrationGate(rows).conformant, true, "mock rows cover exactly the registered design");
const analysis = analyzeReplication(rows);
assert.equal(analysis.status, undefined);
assert.equal(JSON.stringify(analysis, null, 1) + "\n", readFileSync(join(R, "analysis-mock.json"), "utf8"), "analysis-mock.json regenerates byte-exactly");
assert.equal(analysis.registrationGate.conformant, true);
assert.equal(validateAnalysisArtifact(analysis, rows, "mock").conformant, true, "committed mock analysis passes independent exact-row validation");
assert.equal(analysis.registeredInput.selection.sha256, REGISTERED_INPUT_PROVENANCE.selection.sha256);
assert.equal(analysis.registeredInput.assignment.sha256, REGISTERED_INPUT_PROVENANCE.assignment.sha256);
assert.equal(analysis.consultMargins.holderConsultMatch.pass, true, "mock engine and matched-random holder margins meet the frozen tolerance");

// The assignment itself exactly matches reference margins and the random rows follow it.
const referenceRows = parseRowsJsonl(readFileSync(join(R, "reference-engine-mock-rows.jsonl"), "utf8")).rows;
assert.equal(referenceRows.length, 72);
for (const margin of REGISTERED_ASSIGNMENT.margins) {
  const referenceCount = referenceRows.reduce((n, r) => n + r.decisionTrace.filter((t) => t.role === margin.role && t.pulseIndex === margin.pulse && t.engineNeedsLLM === 1).length, 0);
  assert.equal(referenceCount, margin.referenceConsults, `reference count ${margin.role}/${margin.pulse}`);
  const assigned = REGISTERED_ASSIGNMENT.cells.filter((c) => c.role === margin.role && c.pulse === margin.pulse && c.consult).length;
  assert.equal(assigned, margin.referenceConsults, `assigned count exactly matches ${margin.role}/${margin.pulse}`);
}
for (const r of rows.filter((x) => x.arm === "matched-random-input-knockout")) {
  for (const t of r.decisionTrace) {
    const assigned = REGISTERED_ASSIGNMENT.cells.find((c) => c.role === t.role && c.pulse === t.pulseIndex && c.scene === r.scene && c.rep === r.rep)?.consult;
    assert.equal(t.assignedNeedsLLM, assigned ? 1 : 0, `random row follows assignment ${r.scene}/${r.rep}/${t.role}/${t.pulseIndex}`);
  }
}

// Per-consult endpoint accounting is independently recomputed from row fields and separates accepted intents from engine-authored fallback classes.
for (const arm of REPLICATION_ARMS) {
  const x = rows.filter((r) => r.arm === arm);
  const sum = (f) => x.reduce((a, r) => a + r[f], 0);
  assert.equal(analysis.arms[arm].holderAcceptedSpeechIntents, sum("holderAcceptedSpeechIntents"));
  assert.equal(analysis.arms[arm].holderParseFallbacks, sum("holderParseFallbacks"));
  assert.equal(analysis.arms[arm].holderProviderOrRetryFailures, sum("holderProviderOrRetryFailures"));
  const denom = sum("holderCalls");
  assert.equal(analysis.arms[arm].holderAcceptedSpeechPerConsult, denom === 0 ? null : sum("holderAcceptedSpeechIntents") / denom);
}

// Negative registration gates: partial, duplicate, extra and foreign rows never produce families.
const refusal215 = analyzeReplication(rows.slice(1));
assert.equal(refusal215.status, "registered-live-result-unavailable");
assert.equal(refusal215.families, undefined);
assert.equal(refusal215.registrationGate.checkpointCounts.missingCells, 1);
const refusalExtra = analyzeReplication([...rows, { ...rows[0], rep: 99 }]);
assert.equal(refusalExtra.status, "registered-live-result-unavailable");
assert.equal(refusalExtra.families, undefined);
const refusalDup = analyzeReplication([...rows.slice(1), rows[0], rows[0]]);
assert.equal(refusalDup.status, "registered-live-result-unavailable");
const foreign = { ...rows[0], scene: "holdmod_a050_vasco_dario", id: "holdmod_a050_vasco_dario" };
assert.equal(analyzeReplication([...rows.slice(1), foreign]).status, "registered-live-result-unavailable");
const badTrace = structuredClone(rows);
badTrace[0].decisionTrace[0].consulted = badTrace[0].decisionTrace[0].consulted === 1 ? 0 : 1;
assert(rawRowProblems(badTrace).some((e) => e.includes("holderCalls") || e.includes("consulted")), "trace/call inconsistency is malformed");

// CLI provenance assertions fail closed on replacement inputs.
const tmp = mkdtempSync(join(tmpdir(), "pm-exp5-check-"));
const badPlan = JSON.parse(readFileSync(join(HERE, "plan-live.json"), "utf8"));
badPlan.families.primary[0].metric = "holderSpeech";
const badPlanPath = join(tmp, "bad-plan.json");
writeFileSync(badPlanPath, JSON.stringify(badPlan, null, 1) + "\n");
const cli = spawnSync(process.execPath, [join(HERE, "analyze-replication.mjs"), "--rows", join(R, "mock-rows.jsonl"), "--plan", badPlanPath, "--out", join(tmp, "bad.json")], { encoding: "utf8" });
assert.notEqual(cli.status, 0, "replacement plan refuses");
assert(cli.stderr.includes("not byte-identical"), "replacement plan reports provenance mismatch");

// The committed report contains no live causal claim. A forged live-flavored object cannot validate against mock rows.
const report = readFileSync(join(HERE, "RESULTS.md"), "utf8");
assert(report.includes("Registered live result unavailable"), "report states live unavailability");
assert(!report.includes("shows an effect beyond marginally matched random consult exposure"), "no positive live causal verdict");
assert(!report.includes("does not show decision necessity under the registered rule"), "no negative live causal verdict");
const liveForgery = structuredClone(analysis);
liveForgery.model = { id: "qwen2.5-1.5b-instruct-q4_k_m", mode: "live", source: "forged" };
assert.equal(validateAnalysisArtifact(liveForgery, rows, "live", "qwen2.5-1.5b-instruct-q4_k_m").conformant, false, "mock rows cannot validate as the registered live model");
const virtualEmpty = render({ exists: () => false, readText: () => { throw new Error("missing"); }, readJson: () => { throw new Error("missing"); } });
assert(virtualEmpty.includes("Registered live result unavailable"));
assert(!virtualEmpty.includes("shows an effect beyond marginally matched random consult exposure"));

console.log("experiment-5 focused checks passed");
