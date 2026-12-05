#!/usr/bin/env node
/** Focused validation of experiment 4's deterministic artifacts and state-blind wrapper. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateBlindProvider } from "./arms-sampled.mjs";
import { analyzeSampled, registrationGate } from "./analyze-sampled.mjs";
import { render } from "./report-sampled.mjs";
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
// 5 arms x replicate 0, so the registration gate passes and the confirmatory shape is unchanged.
const plan = JSON.parse(readFileSync(join(HERE, "plan-live.json"), "utf8"));
const selection = JSON.parse(readFileSync(join(R, "selection.json"), "utf8"));
const mockAnalysis = analyzeSampled(mockRows, plan, selection);
assert.deepEqual(mockAnalysis, JSON.parse(readFileSync(join(R, "mock-analysis.json"), "utf8")), "mock-analysis.json regenerates exactly under the registration gate");
assert.equal(registrationGate(mockRows, selection).conformant, true, "mock rows are the conformant registered design");

// --- Regression controls: partial or mismatched live input can never produce a confirmatory verdict. ---

// 13 scenes x 5 arms = 65 rows: the shape the verifier caught. Must be refused end to end.
const scenes13 = [...new Set(mockRows.map((r) => r.scene))].sort().slice(0, 13);
const rows65 = mockRows.filter((r) => scenes13.includes(r.scene));
assert.equal(rows65.length, 65);
const refusal65 = analyzeSampled(rows65, plan, selection);
assert.equal(refusal65.status, "registered-live-result-unavailable");
assert.equal(refusal65.families, undefined, "no families may be computed on partial input");
assert.equal(refusal65.registrationGate.scenesComplete, 13);
assert.equal(refusal65.registrationGate.checkpointCounts.missingCells, 10);
assert.ok(!JSON.stringify(refusal65).includes('"separated"'), "the refusal record carries no separation test at all");

// One row short (74 of 75): still a hard refusal.
const rows74 = mockRows.slice(1);
assert.equal(rows74.length, 74);
assert.equal(analyzeSampled(rows74, plan, selection).status, "registered-live-result-unavailable");

// A full 75 plus any extra row (here a replicate-1 row): extras are protocol deviations, not a subset selection.
const extra = { ...mockRows[0], rep: 1 };
const refusalExtra = analyzeSampled([...mockRows, extra], plan, selection);
assert.equal(refusalExtra.status, "registered-live-result-unavailable");
assert.ok(refusalExtra.registrationGate.deviations.some((d) => d.includes("outside the registered cells")), "extra rows are recorded as deviations");

// A duplicated cell inside otherwise complete rows: a deviation, never silent deduplication.
const refusalDup = analyzeSampled([...mockRows.slice(1), mockRows[0], mockRows[0]], plan, selection);
assert.equal(refusalDup.status, "registered-live-result-unavailable");
assert.ok(refusalDup.registrationGate.deviations.some((d) => d.includes("duplicate")), "duplicates are recorded as deviations");

// A scene outside the registered fifteen substituted in: mismatch, refused.
const foreign = { ...mockRows[0], scene: "hold_anxiety_renan_lara", id: "hold_anxiety_renan_lara" };
assert.equal(analyzeSampled([...mockRows.slice(1), foreign], plan, selection).status, "registered-live-result-unavailable");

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

// A conformant mock analysis rendered as if live does render verdicts: the gate is the only thing
// that separates the two paths, which is why the refusals above matter.
const conformantReport = render(virtualIo({ ...baseFiles, "analysis-qwen15.json": mockAnalysis, "analysis-llama1b.json": mockAnalysis }));
assert.ok(conformantReport.includes("separated"), "conformant input renders the family tables");
assert.ok(conformantReport.includes("Secondary family"), "secondary family is rendered");
assert.ok(conformantReport.includes("Manipulation family"), "manipulation family is rendered");
assert.ok(conformantReport.includes("validity check"), "validity status is rendered beside the verdict");

console.log("sampled experiment checks passed");
