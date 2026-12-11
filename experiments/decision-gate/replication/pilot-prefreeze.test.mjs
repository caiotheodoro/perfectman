import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  PILOT_ARTIFACT_CLASS,
  PILOT_EXPERIMENT_ID,
  PILOT_JOURNAL_KIND,
  PILOT_PROHIBITED_OUTPUT_NAMES,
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
import {
  LIVE_CALL_KIND,
  LIVE_SESSION_KIND,
  createStartupEnvelope,
  finalizeMeasurementBinding,
  measurementRequestFields,
  measurementRowId,
  measurementRowIdentity,
  sha256Canonical,
  sha256Text,
} from "../../measurement-runtime/envelope.mjs";
import { REGISTERED_FRAME, REGISTERED_PLAN } from "./registered-inputs.mjs";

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
  assert.match(phase, /exactPilotArtifactNames/);
  assert.match(phase, /plumbing phase keeps the old pilot-artifact prohibition/);
  const summary = read("experiments/decision-gate/replication/summarize-pilot-operational.mjs");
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
  assert.match(checker, /packages\/shared\/src/);
  assert.match(checker, /examples\/simulations\/live-quickstart/);
  assert.match(checker, /experiments\/decision-gate\/sampled\/results\/analysis-qwen15\.json/);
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

test("draft pre-registration uses artifact-missing placeholders and validated cap arithmetic only", () => {
  const missing = draftPreregistration({ operationalSummary: null, operationalSummaryPath: null, generatedAt: "test" });
  assert.match(missing, /DRAFT — unfrozen — not evidence — not authorization/);
  assert.match(missing, /ARTIFACT-MISSING/);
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
  const draft = draftPreregistration({ operationalSummary: summary, operationalSummaryPath: "/tmp/operational-summary.json", generatedAt: "test" });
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

function copyReplicationPhaseTree() {
  const sandbox = mkdtempSync(join(tmpdir(), "pilot-phase-integration-"));
  const repoRoot = join(sandbox, "repo");
  const decisionGate = join(repoRoot, "experiments/decision-gate");
  const replicationRoot = join(decisionGate, "replication");
  mkdirSync(replicationRoot, { recursive: true });
  mkdirSync(join(decisionGate, "sampled/results"), { recursive: true });
  mkdirSync(join(decisionGate, "hold"), { recursive: true });
  mkdirSync(join(repoRoot, "packages/shared"), { recursive: true });
  mkdirSync(join(repoRoot, "experiments/measurement-runtime"), { recursive: true });
  mkdirSync(join(repoRoot, "scripts/repro"), { recursive: true });
  cpSync(HERE, replicationRoot, { recursive: true });
  cpSync(join(HERE, "../arms.mjs"), join(decisionGate, "arms.mjs"));
  cpSync(join(HERE, "../hold/arms-hold.mjs"), join(decisionGate, "hold/arms-hold.mjs"));
  cpSync(join(ROOT, "packages/shared/dist"), join(repoRoot, "packages/shared/dist"), { recursive: true });
  cpSync(join(ROOT, "experiments/measurement-runtime/envelope.mjs"), join(repoRoot, "experiments/measurement-runtime/envelope.mjs"));
  for (const rel of ["requirements-build.lock", "requirements-live.lock"]) {
    cpSync(join(ROOT, "experiments/measurement-runtime", rel), join(repoRoot, "experiments/measurement-runtime", rel));
  }
  cpSync(join(ROOT, "scripts/repro/models.json"), join(repoRoot, "scripts/repro/models.json"));
  symlinkSync(join(ROOT, "node_modules"), join(repoRoot, "node_modules"), { type: "dir" });
  if (existsSync(join(ROOT, "packages/shared/node_modules"))) symlinkSync(join(ROOT, "packages/shared/node_modules"), join(repoRoot, "packages/shared/node_modules"), { type: "dir" });
  for (const name of ["analysis-qwen15.json", "analysis-llama1b.json"]) {
    cpSync(join(HERE, "../sampled/results", name), join(decisionGate, "sampled/results", name));
  }
  return { repoRoot, replicationRoot };
}

function syntheticPilotBundle(modelKey) {
  const commit = "d".repeat(40);
  const serverInstanceId = `server-${modelKey}-synthetic`;
  const server = {
    serverInstanceId,
    modelArtifact: { sha256: "a".repeat(64), servedModelId: modelKey, revision: "b".repeat(40), bytes: 1 },
    serverScript: { sha256: "c".repeat(64) },
    endpoint: { class: "loopback", host: "127.0.0.1", port: 1 },
    serverConfig: { threads: 1, nCtx: 4096, contexts: 2 },
    runtime: { llamaCppPython: "synthetic-python-runtime" },
  };
  const gitImpl = () => ({ status: 0, stdout: "", stderr: "" });
  const envelope = createStartupEnvelope({
    root: ROOT,
    experimentId: PILOT_EXPERIMENT_ID,
    config: { syntheticOperationalIntegrationFixture: true, modelKey },
    inputs: [],
    servers: [server],
    createdAt: "2026-12-10T00:00:00.000Z",
    envelopeId: `envelope-${modelKey}-synthetic`,
    gitImpl: (command, args) => ({ ...gitImpl(command, args), stdout: args.includes("rev-parse") ? `${commit}\n` : "" }),
  });
  const rows = [];
  const calls = [];
  const sessions = [];
  const sceneId = REGISTERED_FRAME.pilotCellExcluded;
  const sceneParts = sceneId.split("_");
  const holder = sceneParts.at(-2);
  const speaker = sceneParts.at(-1);
  for (const [position, arm] of REGISTERED_PLAN.arms.entries()) {
    const seed = 7700 + position;
    const rowId = measurementRowId({ experimentId: PILOT_EXPERIMENT_ID, arm, sceneId, replicate: 0, modelId: modelKey, seed });
    const identity = measurementRowIdentity({ envelope, serverInstanceId, rowId });
    const binding = finalizeMeasurementBinding(identity, 1);
    const request = { syntheticOperationalFixture: true, measurement: measurementRequestFields(binding) };
    const completion = JSON.stringify({ intentType: "send_message", visibleContent: "" });
    rows.push({
      schemaVersion: 1,
      artifactClass: PILOT_ARTIFACT_CLASS,
      experimentId: PILOT_EXPERIMENT_ID,
      arm,
      id: sceneId,
      scene: sceneId,
      rep: 0,
      seed,
      mode: "live",
      model: modelKey,
      pulses: 3,
      armPosition: position,
      armOrder: REGISTERED_PLAN.arms,
      startedAt: "2026-12-10T00:00:00.000Z",
      finishedAt: "2026-12-10T00:00:01.000Z",
      holder,
      speaker,
      holderCalls: 1,
      speakerCalls: 0,
      providerWireCallCount: 1,
      acceptedProviderCallCount: 1,
      harnessCpuSeconds: 0.1,
      operational: { committedSpeechEvents: 2, contentlessCommittedSpeechEvents: 1 },
      provenanceBlockedCount: 0,
      measurement: binding,
      outcomeFieldsPersisted: false,
      analysisPermitted: false,
    });
    calls.push({
      kind: LIVE_CALL_KIND,
      schemaVersion: 2,
      callId: `${rowId}/call/1`,
      rowId,
      callOrdinal: 1,
      envelopeId: binding.envelopeId,
      serverInstanceId: binding.serverInstanceId,
      sourceCommit: binding.sourceCommit,
      configSha256: binding.configSha256,
      modelSha256: binding.modelSha256,
      model: modelKey,
      llama_cpp_python: server.runtime.llamaCppPython,
      threads: server.serverConfig.threads,
      request,
      requestCanonicalSha256: sha256Canonical(request),
      completion,
      completionSha256: sha256Text(completion),
      cpu_s: 0.25,
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    for (const event of ["open", "close"]) {
      sessions.push({
        kind: LIVE_SESSION_KIND,
        schemaVersion: 2,
        event,
        rowId,
        envelopeId: binding.envelopeId,
        serverInstanceId: binding.serverInstanceId,
        sourceCommit: binding.sourceCommit,
        configSha256: binding.configSha256,
        modelSha256: binding.modelSha256,
        ...(event === "close" ? { expectedCallCount: 1, actualCallCount: 1 } : {}),
      });
    }
  }
  return { envelope, rows, calls, sessions };
}

function writeSyntheticPilotModel(dir, modelKey) {
  const bundle = syntheticPilotBundle(modelKey);
  mkdirSync(dir, { recursive: true });
  const lines = (records) => records.map((record) => JSON.stringify(record)).join("\n") + "\n";
  writeFileSync(join(dir, "rows.jsonl"), lines(bundle.rows));
  writeFileSync(join(dir, `calls-${modelKey}.jsonl`), lines(bundle.calls));
  writeFileSync(join(dir, `sessions-${modelKey}.jsonl`), lines(bundle.sessions));
  writeFileSync(join(dir, "live-envelope.json"), JSON.stringify(bundle.envelope, null, 1) + "\n");
  const journal = bundle.rows.flatMap((row) => ["opened", "scenario-complete", "close-accepted", "row-committed"].map((state) => ({ kind: PILOT_JOURNAL_KIND, rowId: row.measurement.rowId, state })));
  writeFileSync(join(dir, "row-journal.jsonl"), lines(journal));
  writeFileSync(join(dir, `server-${modelKey}.log`), "synthetic no-inference operational fixture\n");
  writeFileSync(join(dir, "runtime.txt"), "synthetic no-inference operational fixture\n");
  writeFileSync(join(dir, "shared-host-preflight.json"), JSON.stringify({ ok: true, synthetic: true }, null, 1) + "\n");
}

test("actual summarizer output passes pilot and freeze-preparation phase shape without inference", () => {
  const { repoRoot, replicationRoot } = copyReplicationPhaseTree();
  const pilotDir = join(replicationRoot, "pilot");
  for (const name of readdirSync(pilotDir)) if (name !== "mock-consults.json") rmSync(join(pilotDir, name), { recursive: true, force: true });
  for (const name of ["DRAFT-PRE-REGISTRATION.md", "FROZEN.draft.sha256"]) rmSync(join(replicationRoot, name), { force: true });
  for (const modelKey of ["qwen15", "llama1b"]) writeSyntheticPilotModel(join(pilotDir, `pilot-live-${modelKey}`), modelKey);
  const summaryPath = join(pilotDir, "operational-summary.json");
  const summarizer = spawnSync(process.execPath, [
    join(replicationRoot, "summarize-pilot-operational.mjs"),
    "--model", `qwen15=${join(pilotDir, "pilot-live-qwen15")}`,
    "--model", `llama1b=${join(pilotDir, "pilot-live-llama1b")}`,
    "--out", summaryPath,
  ], { encoding: "utf8" });
  assert.equal(summarizer.status, 0, summarizer.stdout + summarizer.stderr);
  const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
  for (const modelKey of ["qwen15", "llama1b"]) {
    assert.equal(summary.models[modelKey].valid, true, JSON.stringify(summary.models[modelKey].operationalValidation));
    assert.equal(summary.models[modelKey].rows.completed, 7);
    assert.deepEqual(summary.models[modelKey].prohibitedOutputsAbsent, PILOT_PROHIBITED_OUTPUT_NAMES);
    assert.equal(summary.models[modelKey].contentlessSpeechOperational.committedSpeechEvents, 14);
    assert.equal(summary.models[modelKey].contentlessSpeechOperational.contentlessCommittedSpeechEvents, 7);
    assert.equal(summary.models[modelKey].setupFailures.completionParseFailureCount, 0);
    assert.match(summary.models[modelKey].contentlessSpeechOperational.definition, /raw provider completions and uncommitted parse attempts are outside/);
  }

  assert.equal(pinPilotArtifacts(pilotDir), 17);
  const pilotPhase = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs"), "--phase", "pilot"], { encoding: "utf8" });
  assert.equal(pilotPhase.status, 0, pilotPhase.stdout + pilotPhase.stderr);

  const draftPath = join(replicationRoot, "DRAFT-PRE-REGISTRATION.md");
  const draftBuild = spawnSync(process.execPath, [join(replicationRoot, "build-draft-preregistration.mjs"), "--out", draftPath, "--operational-summary", summaryPath], { encoding: "utf8" });
  assert.equal(draftBuild.status, 0, draftBuild.stdout + draftBuild.stderr);
  const draft = readFileSync(draftPath, "utf8");
  assert.doesNotMatch(draft, /ARTIFACT-MISSING/);
  assert.match(draft, /engine-committed `message_sent` and `reply_sent` events/);
  assert.match(draft, /Raw provider completions and uncommitted parse attempts are neither the numerator nor the denominator/);

  const fileHash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const lines = [];
  for (let i = 0; i < 120; i++) lines.push(`${createHash("sha256").update(`fixture-${i}`).digest("hex")}  fixture/dependency-${i}.txt`);
  lines.push(`${fileHash(draftPath)}  experiments/decision-gate/replication/DRAFT-PRE-REGISTRATION.md`);
  lines.push(`${fileHash(summaryPath)}  experiments/decision-gate/replication/pilot/operational-summary.json`);
  writeFileSync(join(replicationRoot, "FROZEN.draft.sha256"), lines.join("\n") + "\n");
  const freezeShape = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs"), "--phase", "freeze-preparation"], { encoding: "utf8" });
  assert.equal(freezeShape.status, 0, freezeShape.stdout + freezeShape.stderr);

  const colliding = JSON.parse(readFileSync(summaryPath, "utf8"));
  colliding.models.qwen15.prohibitedOutputsAbsent = { holderSpeech: true, speakerSpeech: true };
  writeFileSync(summaryPath, JSON.stringify(colliding, null, 1) + "\n");
  const collisionPhase = spawnSync(process.execPath, [join(replicationRoot, "check-prefreeze.mjs"), "--phase", "pilot"], { encoding: "utf8" });
  assert.notEqual(collisionPhase.status, 0);
  assert.match(collisionPhase.stderr, /prohibited outcome\/content field operational-summary\.models\.qwen15\.prohibitedOutputsAbsent\.holderSpeech/);
  assert.ok(existsSync(repoRoot));
});

test("pilot artifact pinning covers exact opaque names without parsing content", () => {
  assert.equal(PILOT_PINNED_ARTIFACTS.length, 17);
  const dir = mkdtempSync(join(tmpdir(), "pilot-pin-test-"));
  for (const rel of PILOT_PINNED_ARTIFACTS) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, rel === "operational-summary.json" ? "{}\n" : "opaque-test-bytes\n");
  }
  assert.equal(pinPilotArtifacts(dir), 17);
  const lines = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.equal(lines.length, 17);
  assert.ok(lines.every((line) => /^[0-9a-f]{64}  \S+$/.test(line)));
});
