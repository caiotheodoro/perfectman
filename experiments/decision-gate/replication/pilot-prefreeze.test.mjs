import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  PILOT_STRUCTURAL_CALL_CAP_PER_MODEL,
  PILOT_STRUCTURAL_ROW_CAP_PER_MODEL,
  assertNoPilotOutcomeFields,
  assertPilotDesign,
  contentlessSpeechCountsFromCommittedEvents,
  provenanceBlockedHits,
  providerCompletionParseFailures,
  reconcilePilotExecution,
} from "./pilot-operational.mjs";
import { renderReplicationReport } from "./report-replication.mjs";
import { draftPreregistration } from "./build-draft-preregistration.mjs";
import { ensureModel } from "../../../scripts/repro/fetch-models.mjs";
import { computeConfirmatoryCaps } from "./compute-confirmatory-caps.mjs";
import { assertScratchStaging, assertTcpPortFree } from "../../../scripts/repro/live.mjs";
import { reconcileMeasurementJournal } from "./row-journal.mjs";
import { analyzeReplication } from "./analyze-replication.mjs";
import { PILOT_PINNED_ARTIFACTS, pinPilotArtifacts } from "./pin-pilot-artifacts.mjs";
import { createServer } from "node:net";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

test("replication CLI entrypoints execute through symlinked invocation paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-cli-link-"));
  for (const name of ["summarize-pilot-operational.mjs", "build-draft-preregistration.mjs"]) {
    const link = join(dir, name);
    symlinkSync(join(HERE, name), link);
    const result = spawnSync(process.execPath, [link], { encoding: "utf8" });
    assert.notEqual(result.status, 0, `${name} silently skipped main through a symlink`);
  }
  const frameLink = join(dir, "select-cells.mjs");
  symlinkSync(join(HERE, "select-cells.mjs"), frameLink);
  const frame = spawnSync(process.execPath, [frameLink], { encoding: "utf8" });
  assert.equal(frame.status, 0, frame.stderr);
  assert.match(frame.stdout, /"frameCells": 59/);
});

test("pilot construction constants are exact", () => {
  assert.equal(PILOT_STRUCTURAL_ROW_CAP_PER_MODEL, 7);
  assert.equal(PILOT_STRUCTURAL_CALL_CAP_PER_MODEL, 42);
  assert.doesNotThrow(() => assertPilotDesign({
    arms: ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"],
    replicate: 0,
    rowsPlanned: 7,
  }));
  assert.throws(() => assertPilotDesign({ arms: ["engine"], replicate: 0, rowsPlanned: 1 }), /exactly the seven/);
});

test("provenance scan fails closed on events and fallback motive strings", () => {
  assert.equal(provenanceBlockedHits({ events: [{ type: "persona_provenance_blocked" }] }).length, 1);
  assert.equal(provenanceBlockedHits({ events: [{ payload: { motive: "Persona provenance blocked: x" } }] }).length, 1);
  assert.equal(provenanceBlockedHits({ events: [{ payload: { motive: "ordinary" } }] }).length, 0);
});

test("pilot rows reject outcome fields structurally", () => {
  for (const field of ["holderSpeech", "speakerSpeech", "holdPass", "failed", "eventTypes"]) {
    assert.throws(() => assertNoPilotOutcomeFields({ [field]: 0 }), new RegExp(field));
  }
  assert.doesNotThrow(() => assertNoPilotOutcomeFields({ holderCalls: 1, measurement: {} }));
});

test("contentless speech operational count measures committed events, never raw uncommitted completions", () => {
  const rejectedRawCompletion = JSON.stringify({ intentType: "send_message", visibleContent: "" });
  // This raw provider completion is parseable but is not an engine-committed
  // speech event; with no committed events it contributes neither numerator nor denominator.
  assert.equal(providerCompletionParseFailures([rejectedRawCompletion]), 0);
  assert.deepEqual(contentlessSpeechCountsFromCommittedEvents([]), { committedSpeechEvents: 0, contentlessSpeech: 0 });
  assert.deepEqual(contentlessSpeechCountsFromCommittedEvents([
    { type: "message_sent", payload: { content: "" } },
    { type: "reply_sent", payload: {} },
    { type: "message_sent", payload: { content: "committed text" } },
    { type: "message_sent", payload: { content: "" }, visibility: { visibilityReason: "scenario_seed" } },
    { type: "no_op_recorded", payload: {} },
  ]), { committedSpeechEvents: 3, contentlessSpeech: 2 });
  assert.equal(providerCompletionParseFailures(["not-json"]), 1);
});

function fixture(stateSequence) {
  const dir = mkdtempSync(join(tmpdir(), "pilot-journal-test-"));
  const rowId = "row-" + "0".repeat(32);
  const paths = { journalPath: join(dir, "journal.jsonl"), rowsPath: join(dir, "rows.jsonl"), sessionsPath: join(dir, "sessions.jsonl"), callsPath: join(dir, "calls.jsonl") };
  const journal = stateSequence.map((state) => ({ kind: "exp5-pilot-row-journal-v1", rowId, state }));
  writeFileSync(paths.journalPath, journal.map((x) => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(paths.rowsPath, JSON.stringify({ measurement: { rowId }, providerWireCallCount: 0, holderCalls: 0, speakerCalls: 0 }) + "\n");
  writeFileSync(paths.sessionsPath, [
    { rowId, event: "open" },
    { rowId, event: "close", expectedCallCount: 0, actualCallCount: 0 },
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(paths.callsPath, "");
  return paths;
}

test("journal reconciliation accepts only exact committed sequences", () => {
  const good = reconcilePilotExecution(fixture(["opened", "scenario-complete", "close-accepted", "row-committed"]));
  assert.equal(good.ok, true, good.problems.join("; "));
  const bad = reconcilePilotExecution(fixture(["opened", "scenario-complete"]));
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join("; "), /incomplete or ambiguous/);
});

test("static boundaries: runner wiring, blindness, caps, no analysis", () => {
  const pilot = read("experiments/decision-gate/replication/run-replication-pilot.mjs");
  assert.match(pilot, /measurementRowId/);
  assert.match(pilot, /openMeasurementRow/);
  assert.match(pilot, /measurementRequestFields/);
  assert.match(pilot, /closeMeasurementRow/);
  assert.match(pilot, /models: \[args\.modelKey\]/);
  assert.match(pilot, /enforcePilotModelOrder/);
  assert.match(pilot, /fixed pilot model order violation/);
  assert.match(pilot, /provenanceBlockedHits\(artifact\)/);
  assert.match(pilot, /contentlessSpeechCountsFromCommittedEvents\(artifact\.events\)/);
  assert.match(pilot, /PILOT_STRUCTURAL_CALL_CAP_PER_MODEL/);
  assert.doesNotMatch(pilot, /analyze-replication|report-replication|analyzeReplication\(/);
  assert.doesNotMatch(pilot, /console\.(?:error|log)\([^\n]*(?:holderSpeech|speakerSpeech|holdPass|visibleContent|privateMotiveSummary|completion)/);
  const confirmatory = read("experiments/decision-gate/replication/run-replication.mjs");
  assert.match(confirmatory, /confirmatory runner error class/);
  assert.doesNotMatch(confirmatory, /console\.error\(err instanceof Error \? err\.message/);
});

test("static boundaries: phase gate, operational-only summary, report refusal design", () => {
  const phase = read("experiments/decision-gate/replication/check-prefreeze.mjs");
  assert.match(phase, /plumbing.*pilot.*freeze-preparation/s);
  assert.match(phase, /PILOT_SEALED_FILES/);
  assert.match(phase, /validateExactNamespace/);
  assert.match(phase, /typed exact namespaces/);
  const summary = read("experiments/decision-gate/replication/summarize-pilot-operational.mjs") + "\n" + read("experiments/decision-gate/replication/pilot-operational-summary-core.mjs");
  assert.match(summary, /prohibitedOutputsAbsent/);
  assert.match(summary, /PILOT_PROHIBITED_OUTPUT_NAMES/);
  assert.match(summary, /contentlessSpeechOperational/);
  assert.match(summary, /contentlessSpeechCountsFromCommittedEvents|committedSpeechEvents/);
  assert.match(summary, /costExtrapolationInputs/);
  assert.match(read("experiments/decision-gate/replication/pilot-operational.mjs"), /rawPromptsOrCompletions/);
  assert.doesNotMatch(summary, /prohibitedOutputsAbsent:\s*\{/);
  const analyzer = read("experiments/decision-gate/replication/analyze-replication.mjs");
  assert.match(analyzer, /pilot-cell or pilot-identity rows are prohibited/);
  const report = read("experiments/decision-gate/replication/report-replication.mjs");
  assert.match(report, /Validity is read before any contrast/);
  assert.match(report, /analysis\?\.status === "complete"/);
  for (const file of [
    "check-prefreeze.mjs",
    "check-replication.mjs",
    "pin-pilot-artifacts.mjs",
    "seal-pilot-artifacts.mjs",
    "pilot-evidence-validation.mjs",
    "analyze-replication.mjs",
    "report-replication.mjs",
    "summarize-pilot-operational.mjs",
  ]) {
    assert.doesNotMatch(read(`experiments/decision-gate/replication/${file}`), /\breaddirSync\s*\(/, `${file} contains a hidden second direct walker`);
  }
});

test("static boundaries: host, fetch, server hard cap, evidence boundary, freeze closure, draft", () => {
  const live = read("scripts/repro/live.mjs");
  assert.match(live, /assertTcpPortFree/);
  assert.match(live, /assertScratchStaging/);
  assert.match(live, /--max-cpu-seconds/);
  const server = read("experiments/measurement-runtime/serve_llama_v2.py");
  assert.match(server, /RLIMIT_CPU/);
  const fetcher = read("scripts/repro/fetch-models.mjs");
  assert.ok(fetcher.indexOf("await verifyModelFile(`${dest}.part`, m)") < fetcher.indexOf("renameSync(`${dest}.part`, dest)"), "fetch verifies .part before final rename");
  assert.match(fetcher, /quarantined/);
  const boundary = JSON.parse(read("provenance/experiment-evidence-boundary.json"));
  assert.ok(boundary.futureArtifacts.some((entry) => entry.path.includes("replication/pilot") && entry.providerEgress === false && entry.selfDeclared === true));
  const checker = read("experiments/decision-gate/replication/check-replication.mjs");
  assert.match(checker, /freezeDependencyClosure/);
  assert.match(checker, /--dry-run-frozen/);
  const closureSpec = JSON.parse(read("experiments/decision-gate/replication/freeze-closure-spec.json"));
  assert.ok(closureSpec.recursiveRoots.includes("packages/shared/src"));
  assert.ok(closureSpec.recursiveRoots.includes("examples/simulations/live-quickstart"));
  assert.ok(closureSpec.explicitFiles.includes("experiments/decision-gate/sampled/results/analysis-qwen15.json"));
  assert.match(checker, /walkEvidenceTree/);
  assert.match(checker, /writeExclusiveControlledFile/);
  const draft = read("experiments/decision-gate/replication/build-draft-preregistration.mjs");
  assert.match(draft, /DRAFT — unfrozen — not evidence/);
  assert.match(draft, /refusing to write the frozen filename/);
});

test("post-completion report renderer is validity-first and incomplete inputs stay unavailable", () => {
  const dir = mkdtempSync(join(tmpdir(), "replication-report-test-"));
  writeFileSync(join(dir, "analysis-synthetic.json"), JSON.stringify({
    status: "complete",
    validity: { engineHoldPass: 2, engineRuns: 3, barMet: true },
    yokedExact: true,
    rowsUsed: 1003,
    families: { primary: [{ arm: "always-act", reference: "engine", metric: "holderSpeech", difference: 0, ci95: [0, 0], pHolm: 1, separated: false }] },
  }));
  const rendered = renderReplicationReport({ resultsDir: dir });
  assert.match(rendered, /Validity is read before any contrast/);
  assert.match(rendered, /engine strict-majority bar met/);
  assert.match(rendered, /Family tables/);
  const emptyDir = mkdtempSync(join(tmpdir(), "replication-report-empty-"));
  assert.match(renderReplicationReport({ resultsDir: emptyDir }), /registered-live-result-unavailable/);
  assert.doesNotMatch(renderReplicationReport({ resultsDir: emptyDir }), /Family tables/);
});

test("fetch hygiene verifies before final rename and quarantines mismatches without network", async () => {
  const cache = mkdtempSync(join(tmpdir(), "fetch-hygiene-test-"));
  const fetchImpl = async () => new Response("short-corrupt-test-bytes");
  await assert.rejects(() => ensureModel("qwen15", cache, fetchImpl), /quarantined/);
  assert.equal(existsSync(join(cache, "qwen2.5-1.5b-instruct-q4_k_m.gguf")), false);
  assert.ok(readdirSync(cache).some((name) => name.includes(".quarantined-")));
});

test("shared-host port preflight fails closed without touching another listener", async () => {
  const blocker = createServer();
  await new Promise((resolvePromise) => blocker.listen(0, "127.0.0.1", resolvePromise));
  const port = blocker.address().port;
  await assert.rejects(() => assertTcpPortFree(port), /not free/);
  await new Promise((resolvePromise) => blocker.close(resolvePromise));
  await assertTcpPortFree(port);
  assert.doesNotThrow(() => assertScratchStaging(join(tmpdir(), "external-scratch"), ROOT));
});

test("confirmatory cap computation is exact pilot-scaling arithmetic with explicit overrun semantics", () => {
  const arms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
  const perArmCostInputs = Object.fromEntries(arms.map((arm) => [arm, { serverCpuSeconds: 1 }]));
  const summary = {
    artifactClass: "prefreeze_operational_pilot_nonconfirmatory_setup_evidence",
    outcomeDataRead: false,
    analysisPermitted: false,
    models: {
      qwen15: {
        valid: true,
        rows: { completed: 7 },
        setupFailures: { provenanceBlockedCount: 0 },
        costExtrapolationInputs: { perArmCostInputs },
      },
    },
  };
  const caps = computeConfirmatoryCaps(summary);
  assert.equal(caps.valid, true);
  assert.equal(caps.structuralRowsPerModel, 1003);
  assert.equal(caps.structuralAcceptedProviderCallsPerModel, 6018);
  assert.equal(caps.models.qwen15.estimatedConfirmatoryServerCpuSeconds, 59 * 17);
  assert.equal(caps.models.qwen15.scientificBudgetCpuSeconds, 2 * 59 * 17);
  assert.equal(caps.models.qwen15.rowStartThresholdCpuSeconds, 0);
  assert.match(caps.models.qwen15.scientificBudgetSemantics, /do not pretend/);
});

test("post-completion report renderer is validity-first while incomplete inputs stay unavailable", () => {
  const tmp = mkdtempSync(join(tmpdir(), "exp5-report-"));
  writeFileSync(join(tmp, "analysis-qwen15.json"), JSON.stringify({
    status: "complete",
    validity: { engineHoldPass: 1, engineRuns: 1, barMet: true },
    yokedExact: true,
    rowsUsed: 1003,
    families: { consultReduction: [{ arm: "never-act", reference: "engine", metric: "calls", difference: -1, ci95: [-1, -1], pHolm: 0, separated: true }] },
  }));
  const complete = renderReplicationReport({ resultsDir: tmp });
  assert.match(complete, /Validity is read before any contrast/);
  assert.match(complete, /generated confirmatory report/);
  assert.doesNotMatch(complete, /holderSpeech|speakerSpeech/);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "analysis-qwen15.json"), JSON.stringify({ status: "registered-live-result-unavailable" }));
  const incomplete = renderReplicationReport({ resultsDir: tmp });
  assert.match(incomplete, /registered-live-result-unavailable/);
  assert.doesNotMatch(incomplete, /Family tables/);
  rmSync(tmp, { recursive: true, force: true });
});

test("draft pre-registration renders validated cap arithmetic without retaining outcome fields", () => {
  const arms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
  const model = {
    valid: true,
    rows: { completed: 7 },
    setupFailures: { provenanceBlockedCount: 0 },
    costExtrapolationInputs: { perArmCostInputs: Object.fromEntries(arms.map((arm) => [arm, { serverCpuSeconds: 1 }])) },
  };
  const summary = {
    artifactClass: "prefreeze_operational_pilot_nonconfirmatory_setup_evidence",
    outcomeDataRead: false,
    analysisPermitted: false,
    models: { qwen15: model, llama1b: model },
  };
  const summaryDir = mkdtempSync(join(tmpdir(), "draft-summary-test-"));
  const summaryPath = join(summaryDir, "operational-summary.json");
  writeFileSync(summaryPath, JSON.stringify(summary, null, 1) + "\n");
  const draft = draftPreregistration({ operationalSummary: summary, operationalSummaryPath: summaryPath, generatedAt: "test" });
  assert.match(draft, /`qwen15`: scientific budget placeholder `2006` CPU-seconds/);
  assert.match(draft, /engine-committed `message_sent` and `reply_sent` events created during measured pulses; scenario-seed prior events are excluded/);
  assert.match(draft, /absent or zero-length `content` member/);
  assert.match(draft, /Raw provider completions and uncommitted parse attempts are neither the numerator nor the denominator/);
  assert.doesNotMatch(draft, /parsed provider completions with intentType/);
  assert.doesNotMatch(draft, /holderSpeech: [^`]/);
});

test("confirmatory journal reconciliation refuses orphan sessions or calls even without journal entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "confirmatory-journal-test-"));
  const paths = {
    journalPath: join(dir, "journal.jsonl"),
    rowsPath: join(dir, "rows.jsonl"),
    callsPath: join(dir, "calls.jsonl"),
    sessionsPath: join(dir, "sessions.jsonl"),
  };
  writeFileSync(paths.journalPath, "");
  writeFileSync(paths.rowsPath, "");
  writeFileSync(paths.callsPath, JSON.stringify({ rowId: "row-orphan" }) + "\n");
  writeFileSync(paths.sessionsPath, JSON.stringify({ rowId: "row-orphan", event: "open" }) + "\n");
  const result = reconcileMeasurementJournal(paths);
  assert.equal(result.valid, false);
  assert.match(result.problems.join("; "), /orphan session/);
  assert.match(result.problems.join("; "), /orphan call/);
});

test("analyzer refuses pilot identity and excluded pilot cell before design analysis", () => {
  for (const row of [
    { experimentId: "exp5-replication-prefreeze-operational-pilot-v1" },
    { scene: "hold_anxiety_otto_celso" },
  ]) {
    const result = analyzeReplication([row]);
    assert.equal(result.status, "registered-live-result-unavailable");
    assert.match(result.reason, /pilot-cell or pilot-identity/);
    assert.equal("families" in result, false);
  }
});

test("pilot artifact pinning validates evidence before hashing and refuses opaque invalid bytes", () => {
  assert.equal(PILOT_PINNED_ARTIFACTS.length, 17);
  const dir = mkdtempSync(join(tmpdir(), "pilot-pin-test-"));
  for (const rel of PILOT_PINNED_ARTIFACTS) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rel === "operational-summary.json" ? "{}\n" : "opaque-test-bytes\n");
  }
  writeFileSync(join(dir, "mock-consults.json"), "{}\n");
  assert.throws(() => pinPilotArtifacts(dir), /cannot pin invalid pilot evidence/);
  assert.equal(existsSync(join(dir, "SHA256SUMS")), false);
});
