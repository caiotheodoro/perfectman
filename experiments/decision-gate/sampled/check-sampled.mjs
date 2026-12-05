#!/usr/bin/env node
/** Focused validation of experiment 4's deterministic artifacts and state-blind wrapper. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stateBlindProvider } from "./arms-sampled.mjs";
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
console.log("sampled experiment checks passed");
