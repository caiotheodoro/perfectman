#!/usr/bin/env node
/** Focused validation of the committed experiment-7 readiness artifacts. Requires the eval build for the validation module. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const OUT = join(HERE, "results");
const load = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const { canonicalBytes, canonicalSha256 } = await load("packages/eval/dist/e7-readiness/canonical.js");
const { validateThrowawayMockRows } = await load("packages/eval/dist/e7-readiness/harness.js");

const read = (name) => readFileSync(join(OUT, name));
const json = (name) => JSON.parse(read(name), "utf8");

for (const line of read("SHA256SUMS").toString("utf8").split("\n").filter(Boolean)) {
  const [hash, name] = line.split(/\s+/);
  assert.equal(createHash("sha256").update(read(name)).digest("hex"), hash, `${name} checksum`);
}

const protocol = json("protocol-readiness.json");
assert.equal(canonicalSha256(protocol), canonicalSha256(JSON.parse(read("protocol-readiness.json"), "utf8")), "protocol canonical hash stable");
assert.equal(protocol.artifactType, "e7-readiness-protocol");
assert.equal(protocol.causalRowsPermitted, false);
assert.equal(protocol.liveMeasurementPerformed, false);
assert.equal(protocol.exactGatePolicy.includes("zero tolerance"), true);
assert.equal(protocol.transport.transportRetryCount, 0);
assert.equal(protocol.transport.inferenceHttpCapPerRow, 4);
assert.equal(protocol.server.cachePolicy, undefined, "server pin is nested under server, not flattened");
assert.equal(protocol.server.flags.cachePolicy, "single_llama_object_reset_before_each_request_no_persona_keying_no_kv_reuse");
assert.equal(protocol.server.flags.resetGranularity, "every_inference_request");

const assignment = json("assignment-throwaway.json");
assert.equal(canonicalSha256(assignment), canonicalSha256(JSON.parse(read("assignment-throwaway.json"), "utf8")), "assignment canonical hash stable");
assert.equal(assignment.protocolSha256, canonicalSha256(protocol), "assignment binds the exact protocol bytes");
assert.equal(assignment.randomization.readsOutcomeData, false);
assert.equal(assignment.label, "readiness-throwaway-not-a-measurement-frame");
assert.equal(assignment.rows.length, 4);
assert.equal(assignment.rows.every((row) => Number.isInteger(row.modelSeed)), true, "every row carries a pre-outcome derived model seed");
assert.equal(new Set(assignment.rows.map((row) => row.modelSeed)).size, assignment.rows.length, "throwaway row model seeds are row-specific");
assert.equal(new Set(assignment.rows.map((row) => row.sceneId.startsWith("e7readiness_throwaway"))).size, 1);

const rows = read("canonical-mock-rows.jsonl").toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
assert.equal(rows.length, assignment.rows.length);
assert.equal(rows.every((row) => row.label === "wiring-regression-pin-only" && row.causalEvidence === false && row.scientificResult === false), true);
assert.equal(rows.every((row) => row.row.sceneId.startsWith("e7readiness_throwaway")), true);
assert.equal(rows.every((row) => row.pulseResults === 1 && row.schedulerConsults.holder === 1 && row.schedulerConsults.speaker === 0), true);
assert.equal(rows.every((row) => row.stableCanonicalArtifact === true && Array.isArray(row.volatileFieldsNormalized)), true, "mock regression pins explicitly hash stable canonical artifacts");
assert.equal(rows.some((row) => row.endpoint.systemOutcome === "visible_response_committed"), true, "endpoint wiring observes both visible and non-visible mock pin shapes");
assert.equal(rows.some((row) => row.endpoint.systemOutcome !== "visible_response_committed"), true);

const validation = validateThrowawayMockRows(rows, assignment);
assert.equal(validation.pass, true, `validation failed: ${JSON.stringify(validation.gates.filter((gate) => !gate.pass))}`);
assert.deepEqual(validation, json("mock-wiring-validation.json"), "committed validation regenerates exactly from raw mock rows");

const power = json("power-readiness.json");
assert.equal(power.artifactType, "e7-power-readiness");
assert.equal(power.label, "planning-simulation-only-not-behavioral-evidence");
assert.equal(power.config.minimumEffectOfInterest, 0.2);
assert.equal(typeof power.power, "number");
assert.equal(power.dependenceModel.constrainedRandomization.includes("exact half"), true);
assert.equal(power.dependenceModel.ties.includes("discards"), true);
assert.equal(power.dependenceModel.constrainedRandomization.includes("dynamic programming"), true);
assert.equal(power.dependenceModel.replicateDependence.includes("never assumed"), true);
assert.equal(power.sensitivity.cellCount > 0, true);
assert.equal(power.sensitivity.cells.some((cell) => cell.modelSeedPolicy === "shared-fixed"), true);

const serverPin = json("server-pin.json");
assert.equal(serverPin.scriptSha256, protocol.server.scriptSha256);
assert.equal(serverPin.flags.cachePolicy, "single_llama_object_reset_before_each_request_no_persona_keying_no_kv_reuse");
assert.equal(serverPin.flags.chatTemplatePolicy, "gguf_embedded_chat_template_required_forced_chat_template.default_sha256_reported_no_override");
assert.equal(serverPin.modelArtifactPolicy.includes("no model or template hash is fabricated"), true);
assert.equal(typeof protocol.provenance.harnessSourceSha256["experiments/decision-gate/e7-readiness/run-readiness.mjs"], "string");
assert.equal(typeof protocol.provenance.harnessSourceSha256["experiments/decision-gate/e7-readiness/validate-readiness.mjs"], "string");

assert.equal(protocol.endpoint.version, "e7-endpoint-v2");
assert.equal(protocol.neutralization.preTreatmentEquivalence.includes("exactly equivalent"), true);
assert.equal(protocol.ledgers.liveRowGates.includes("pre-inference"), true);

console.log(JSON.stringify({
  artifactValidation: "pass",
  mockRows: rows.length,
  mockEvidenceClass: "wiring-regression-pin-only",
  liveMeasurementPerformed: false,
  causalEvidence: false,
  power: power.power,
  freezeDecisionInput: power.passesReadinessThreshold0_8 ? "power-threshold-passed" : "power-threshold-not-met",
}, null, 2));
