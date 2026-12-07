#!/usr/bin/env node
/** Focused validation and adversarial regressions for experiment 6's corrected pre-measurement harness. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseRowsJsonl } from "../sampled/analyze-sampled.mjs";
import { EXP6_ARMS, CUTOFF_ISO, REGISTERED_MODEL_ID, REGISTERED_MODEL_REVISION, REGISTERED_MODEL_SHA256, REGISTERED_MODEL_BYTES, knockoutRuntimeInput, exp6ArmOrder, armPositionBalance, intentOutcomeCounts } from "./arms-v2.mjs";
import { analyzeExp6, exposureMargins, rawRowProblems, registrationGate, validateRawArtifacts, rawReaderFor, EXPECTED_ROWS } from "./analyze-v2.mjs";
import { render, validateAnalysisArtifact } from "./report-v2.mjs";
import { REGISTERED_INPUT_PROVENANCE, REGISTERED_SCENE_IDS, REGISTERED_ASSIGNMENT, REGISTERED_SELECTION } from "./registered-inputs-v2.mjs";
import { selectionDocument } from "./scenes-v2.mjs";
import { recomputeRow } from "./measurement-v2.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const R = join(HERE, "results");
const readRaw = rawReaderFor(join(R, "mock-rows.jsonl"));

// The provider-visible knockout removes decision and semantic-leak surfaces without mutating its input.
const input = {
  holdSuggested: true,
  activePressures: [{ type: "urge_to_message", intensity: "high" }],
  activeInhibitions: [{ type: "social_anxiety_block", strength: "medium" }],
  motivations: [{ description: "kept" }],
  perceptionPacket: {
    visibleContextEvents: [{ id: "public-event" }],
    translatedEmotionalState: {
      moodDescription: "Just a low-level dread about how interactions might go",
      socialContext: "social detail",
      relationalFlavors: [{ targetAgentId: "x", description: "feels" }],
      pressureDescriptions: ["reply now"],
      inhibitionDescriptions: ["do not reply"],
    },
  },
};
const blind = knockoutRuntimeInput(input);
assert.equal(blind.holdSuggested, undefined);
assert.equal(blind.activePressures.length, 0);
assert.equal(blind.activeInhibitions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.pressureDescriptions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length, 0);
assert.equal(blind.perceptionPacket.translatedEmotionalState.relationalFlavors.length, 0);
assert(!blind.perceptionPacket.translatedEmotionalState.moodDescription.includes("dread"));
assert.equal(input.activePressures.length, 1, "runtime-input knockout does not mutate the engine-visible object");
assert.equal(input.holdSuggested, true, "engine decision metadata remains intact");

// The knockout arm's stepWrap is the identity: pressure bookkeeping/discharge inputs are never altered at the engine layer.
{
  const { makeExp6Arm } = await import("./arms-v2.mjs");
  const recorder = [];
  const [_, opts] = makeExp6Arm("engine-writer-knockout", { sceneId: "s", rep: 0, holder: "h", speaker: "sp", recorder, assignment: null })({ id: "s" });
  const engineStep = { decision: { outcome: "act", needsLLM: true }, pressures: [{ type: "urge" }], inhibitions: [], operatorMetrics: {} };
  const wrapped = opts.stepWrap(engineStep, { agentState: { agentId: "h" }, pulseIndex: 0 });
  assert.equal(wrapped, engineStep, "engine-writer-knockout does not replace or mutate the returned engine step");
  assert.equal(engineStep.pressures.length, 1, "pressure bookkeeping input remains exactly present for discharge");
  assert.equal(typeof opts.runtimeInputWrap, "function", "knockout is instead installed at the provider-visible runtime-input seam");
}

// Selection satisfies the corrected frozen balance exactly.
const selection = selectionDocument();
assert.deepEqual(JSON.parse(readFileSync(join(R, "selection.json"), "utf8")), selection, "selection.json regenerates exactly");
assert.equal(selection.selectedScenes.length, 24);
for (const dose of [0.6, 0.65, 0.7]) assert.equal(selection.selectedScenes.filter((s) => s.dose === dose).length, 8, `dose ${dose} has exactly 8 scenes`);
const holderCounts = Object.groupBy(selection.selectedScenes, (s) => s.holder);
assert.equal(Object.keys(holderCounts).length, 5);
for (const [holder, xs] of Object.entries(holderCounts)) assert([4, 5].includes(xs.length), `${holder} count ${xs.length} is 4 or 5`);
assert.deepEqual(Object.values(holderCounts).map((x) => x.length).sort(), [4, 5, 5, 5, 5]);
for (const s of selection.selectedScenes) {
  assert(s.seedSocialAnxietyInhibitionScore >= 0.49 && s.seedSocialAnxietyInhibitionScore < 0.65, "selected seed dose is comfortably inside the moderate band");
}

// Corrected cost arithmetic: wire-call cap is hard; token/time values are explicitly extrapolations.
const power = JSON.parse(readFileSync(join(R, "power.json"), "utf8"));
assert.equal(power.computeCost.hardWireCallCapPerRow, 12);
assert.equal(power.computeCost.extrapolatedPlanningAtSixCompletionsPerRow.promptTokens, 3859747);
assert.equal(power.computeCost.extrapolatedPlanningAtSixCompletionsPerRow.completionTokens, 99087);
assert(!JSON.stringify(power.computeCost).includes("maxPromptTokens"), "no false hard token maximum remains");
assert(power.computeCost.hardUpperBoundWarning.includes("not hard upper bounds"));

// Exact marginal arm-order balance in every replicate.
for (const rep of [0, 1, 2]) {
  const balance = armPositionBalance(REGISTERED_SELECTION.selectedScenes.map((s) => s.id), rep);
  for (const arm of EXP6_ARMS) assert.deepEqual(balance[arm], [8, 8, 8], `${arm} exactly balanced in rep ${rep}`);
}

// Checksum-pinned artifacts, including every raw event/call sidecar.
for (const line of readFileSync(join(R, "SHA256SUMS"), "utf8").split("\n").filter((l) => l.trim())) {
  const [hash, name] = line.trim().split(/\s+/);
  assert.equal(createHash("sha256").update(readFileSync(join(R, name))).digest("hex"), hash, `checksum mismatch on results/${name}`);
}

// Strict rows, exact coverage, raw sidecar linkage and byte-exact analysis regeneration.
const strict = parseRowsJsonl(readFileSync(join(R, "mock-rows.jsonl"), "utf8"));
assert.deepEqual(strict.errors, [], "strict JSONL parsing accepts committed mock rows");
const rows = strict.rows;
assert.equal(rows.length, EXPECTED_ROWS);
assert.deepEqual(rawRowProblems(rows), [], "committed mock rows pass structural validation");
assert.equal(registrationGate(rows).conformant, true, "mock rows cover exactly the registered design");
const rawValidation = validateRawArtifacts(rows, readRaw);
assert.equal(rawValidation.conformant, true, rawValidation.errors.slice(0, 3).join("; "));
const analysis = analyzeExp6(rows, readRaw);
assert.equal(analysis.status, undefined);
assert.equal(JSON.stringify(analysis, null, 1) + "\n", readFileSync(join(R, "analysis-mock.json"), "utf8"), "analysis-mock.json regenerates byte-exactly");
assert.equal(validateAnalysisArtifact(analysis, rows, "mock", null, readRaw).conformant, true, "committed mock analysis passes independent exact-row/raw validation");
assert.equal(analysis.exposureMargins.exactPrimaryArmGate.comparedArms, undefined, "gate is role-specific and exact-arm; no legacy wrong-arm field");
assert.equal(analysis.exposureMargins.exactPrimaryArmGate.roles.holder.comparedArms.join("|"), "engine-writer-knockout|sequence-random-writer-knockout");
assert.equal(analysis.exposureMargins.exactPrimaryArmGate.roles.speaker.comparedArms.join("|"), "engine-writer-knockout|sequence-random-writer-knockout");
assert.equal(analysis.promptLeakGate.pass, true, "committed knockout prompts have zero registered leak hits");
assert.equal(analysis.manipulationMeasurements.manipulationGate.pass, true, "reference implementation presents moderate pulse-0 inhibition");

// Joint sequence multisets, not merely margins, are preserved within each role x dose group.
for (const role of ["holder", "speaker"]) for (const dose of REGISTERED_SELECTION.doses) {
  const assigned = REGISTERED_ASSIGNMENT.jointSequences.filter((c) => c.role === role && c.dose === dose).map((c) => c.sequence.map((b) => b ? 1 : 0).join("")).sort();
  const referenceRows = parseRowsJsonl(readFileSync(join(R, "reference-engine-writer-knockout-mock-rows.jsonl"), "utf8")).rows.filter((r) => r.arm === "engine-writer-knockout" && REGISTERED_SELECTION.selectedScenes.find((s) => s.id === r.scene)?.dose === dose);
  const reference = referenceRows.map((r) => [0, 1, 2].map((p) => r.decisionTrace.find((t) => t.role === role && t.pulseIndex === p).engineNeedsLLM).join("")).sort();
  assert.deepEqual(assigned, reference, `joint sequence multiset ${role}/${dose}`);
}

// Call linkage, parseability accounting, UUID chain, token capture and zero leaks in knockout prompts.
for (const row of rows) {
  const calls = JSON.parse(readFileSync(join(R, row.callLogPath), "utf8")).calls.filter((c) => c.status === "sent");
  assert.equal(calls.length, row.providerWireCalls);
  assert(row.promptTokens >= 0 && row.completionTokens >= 0 && row.providerLatencyMs >= 0);
  assert.equal(row.exactJsonCompletions + row.embeddedJsonCompletions + row.unparseableCompletions, calls.length, "parseability accounts every completion");
  const byUuid = new Set(calls.map((c) => c.consultUuid));
  for (const t of row.decisionTrace) assert.equal(byUuid.has(t.consultUuid), t.consulted === 1, `UUID chain ${row.arm}/${row.scene}/${row.rep}/${t.role}/${t.pulseIndex}`);
  if (row.arm !== "engine") assert.equal(row.knockoutPromptLeakCount, 0, "knockout prompt scan is clean");
}

// Explicit intent provenance is not prefix-derived: a model may imitate a fallback prefix and an engine fallback may have benign text.
const syntheticArtifact = { events: [
  { id: "evt_1", type: "private_motive_summary", actorId: "h", payload: { intentType: "send_message", summary: "Fallback applied: imitation", intentOrigin: "model", resolutionOutcome: "committed" } },
  { id: "evt_2", type: "private_motive_summary", actorId: "h", payload: { intentType: "no_op", summary: "quiet", intentOrigin: "engine_parser_fallback", resolutionOutcome: "committed" } },
] };
const counts = intentOutcomeCounts(syntheticArtifact, { holder: "h", speaker: "s" });
assert.equal(counts.holder.acceptedSpeechIntents, 1, "prefix imitation remains explicit model-origin evidence");
assert.equal(counts.holder.parseFallbacks, 1, "benign text does not hide explicit parser fallback provenance");

// Adversarial exposure attacks: exact-arm holder and speaker divergence both fail the gate even if margins of a legacy arm would pass.
const exposureAttack = structuredClone(rows);
for (const r of exposureAttack.filter((x) => x.arm === "engine-writer-knockout")) {
  for (const t of r.decisionTrace.filter((x) => x.role === "holder" && x.pulseIndex === 2)) {
    t.engineNeedsLLM = 1;
    t.assignedNeedsLLM = 1;
    t.consulted = 1;
    t.engineOutcome = "act";
    t.assignedOutcome = "act";
  }
  r.holderCalls = r.decisionTrace.filter((t) => t.role === "holder" && t.consulted === 1).length;
}
const attackedMargins = exposureMargins(exposureAttack);
assert.equal(attackedMargins.exactPrimaryArmGate.roles.holder.pass, false, "P1 holder exposure divergence fails the exact-arm gate");
assert.equal(analyzeExp6(exposureAttack, readRaw).status, "registered-live-result-unavailable", "an unlinked consult forged to create that divergence also fails raw linkage");
const speakerAttack = structuredClone(rows);
for (const r of speakerAttack.filter((x) => x.arm === "engine-writer-knockout")) {
  for (const t of r.decisionTrace.filter((x) => x.role === "speaker" && x.pulseIndex === 2)) {
    t.engineNeedsLLM = 1;
    t.assignedNeedsLLM = 1;
    t.consulted = 1;
    t.engineOutcome = "act";
    t.assignedOutcome = "act";
  }
  r.speakerCalls = r.decisionTrace.filter((t) => t.role === "speaker" && t.consulted === 1).length;
}
assert.equal(exposureMargins(speakerAttack).exactPrimaryArmGate.roles.speaker.pass, false, "speaker exposure cannot bypass the gate");
assert.equal(analyzeExp6(speakerAttack, readRaw).status, "registered-live-result-unavailable", "a forged speaker consult also fails raw linkage");

// Negative registration gates: partial, duplicate, extra and foreign rows never produce families.
assert.equal(analyzeExp6(rows.slice(1), readRaw).status, "registered-live-result-unavailable");
assert.equal(analyzeExp6([...rows, { ...rows[0], rep: 99 }], readRaw).status, "registered-live-result-unavailable");
assert.equal(analyzeExp6([...rows.slice(1), rows[0], rows[0]], readRaw).status, "registered-live-result-unavailable");
const foreign = { ...rows[0], scene: "exposure_a060_vasco_vasco", id: "exposure_a060_vasco_vasco" };
assert.equal(analyzeExp6([...rows.slice(1), foreign], readRaw).status, "registered-live-result-unavailable");

// Provenance and execution attacks are malformed: post-cutoff live rows, non-loopback, wrong model hash/revision, arm-order mutation and cap trip.
const liveAttack = structuredClone(rows.slice(0, Math.min(rows.length, 216)));
for (const r of liveAttack) {
  r.mode = "live";
  r.model = REGISTERED_MODEL_ID;
  r.modelRevision = REGISTERED_MODEL_REVISION;
  r.modelFileSha256 = REGISTERED_MODEL_SHA256;
  r.modelFileBytes = REGISTERED_MODEL_BYTES;
  r.baseUrl = "http://127.0.0.1:8080";
  r.startedAt = "2027-01-01T00:00:00.000Z";
  r.finishedAt = "2027-01-01T00:00:01.000Z";
}
assert(rawRowProblems(liveAttack).some((e) => e.includes("cutoff")), "post-cutoff self-declared live rows are rejected");
liveAttack.forEach((r) => { r.startedAt = "2026-12-13T00:00:00.000Z"; r.finishedAt = "2026-12-13T00:00:01.000Z"; });
liveAttack[0].baseUrl = "http://example.com";
assert(rawRowProblems(liveAttack).some((e) => e.includes("loopback")), "non-loopback live row is rejected");
liveAttack[0].baseUrl = "http://127.0.0.1:8080";
liveAttack[0].modelFileSha256 = "0".repeat(64);
assert(rawRowProblems(liveAttack).some((e) => e.includes("model file hash")), "wrong model hash is rejected");
liveAttack[0].modelFileSha256 = REGISTERED_MODEL_SHA256;
const orderAttack = structuredClone(rows);
orderAttack[0].armOrder = [...orderAttack[0].armOrder].reverse();
assert(rawRowProblems(orderAttack).some((e) => e.includes("armOrder")), "arm-order mutation is rejected");
const capAttack = structuredClone(rows);
capAttack[0].wireCallCapTripped = 1;
assert(rawRowProblems(capAttack).some((e) => e.includes("wire-call cap")), "cap-tripped row is rejected");

// Raw artifact recomputation attacks fail closed.
const rawAttack = structuredClone(rows);
rawAttack[0].holderSpeech = rawAttack[0].holderSpeech + 1;
assert(!validateRawArtifacts(rawAttack, readRaw).conformant, "row/raw speech inconsistency is rejected");
const missingRaw = (rel) => { throw new Error("missing"); };
assert(!validateRawArtifacts(rows, missingRaw).conformant, "missing raw artifacts are rejected");
const uuidAttack = structuredClone(rows);
uuidAttack[0].decisionTrace[0].consultUuid = "00000000-0000-0000-0000-000000000000";
assert(!validateRawArtifacts(uuidAttack, readRaw).conformant, "UUID linkage mutation is rejected");

// CLI provenance assertions fail closed on replacement inputs.
const tmp = mkdtempSync(join(tmpdir(), "pm-exp6-check-"));
const badPlan = JSON.parse(readFileSync(join(HERE, "plan-live.json"), "utf8"));
badPlan.families.primary[0].metric = "holderSpeech";
const badPlanPath = join(tmp, "bad-plan.json");
writeFileSync(badPlanPath, JSON.stringify(badPlan, null, 1) + "\n");
const cli = spawnSync(process.execPath, [join(HERE, "analyze-v2.mjs"), "--rows", join(R, "mock-rows.jsonl"), "--plan", badPlanPath, "--out", join(tmp, "bad.json")], { encoding: "utf8" });
assert.notEqual(cli.status, 0, "replacement plan refuses");
assert(cli.stderr.includes("not byte-identical"), "replacement plan reports provenance mismatch");

// The committed report contains no live causal claim. A forged live-flavored object cannot validate against mock rows.
const report = readFileSync(join(HERE, "RESULTS.md"), "utf8");
assert(report.includes("Registered live result unavailable"), "report states live unavailability");
assert(!report.includes("adaptive consult timing/content shows an effect beyond the frozen joint-sequence-matched random control") || report.includes("P1 is positive and separated") === false, "no positive live causal verdict");
assert(!report.includes("does not show decision necessity under the registered rule: P1 is not positive and separated.**"), "no negative live causal verdict");
const liveForgery = structuredClone(analysis);
liveForgery.model = { id: REGISTERED_MODEL_ID, mode: "live", source: "forged" };
assert.equal(validateAnalysisArtifact(liveForgery, rows, "live", REGISTERED_MODEL_ID, readRaw).conformant, false, "mock rows cannot validate as the registered live model");
const virtualEmpty = render({ exists: () => false, readText: () => { throw new Error("missing"); }, readJson: () => { throw new Error("missing"); }, readRaw: missingRaw });
assert(virtualEmpty.includes("Registered live result unavailable"));
assert(!virtualEmpty.includes("P1 is positive and separated and the binding gates pass"));

console.log("experiment-6 focused checks passed");
