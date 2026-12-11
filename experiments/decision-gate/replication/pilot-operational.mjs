/**
 * Operational-only machinery for the experiment-5 prefreeze pilot.
 *
 * This module contains no analysis and no outcome rendering. Its row and
 * journal shapes deliberately persist design, cost, binding, and setup-failure
 * metadata while omitting speech text and behavioral outcome fields.
 */
import { appendFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { classifyPath, readControlledUtf8 } from "./evidence-kernel.mjs";

export const PILOT_EXPERIMENT_ID = "exp5-replication-prefreeze-operational-pilot-v1";
export const PILOT_REPLICATE = 0;
export const PILOT_ROWS_PER_MODEL = 7;
export const PILOT_STRUCTURAL_ROW_CAP_PER_MODEL = 7;
export const PILOT_STRUCTURAL_CALL_CAP_PER_MODEL = 42;
export const PILOT_MODEL_ORDER = Object.freeze(["qwen15", "llama1b"]);
export const PILOT_SCIENTIFIC_CPU_BUDGET_SECONDS = 3600;
export const PILOT_HARD_HOST_CPU_CAP_SECONDS = 7200;
export const PILOT_PER_CALL_TIMEOUT_MS = 900_000;
export const PILOT_MAX_CALLS_PER_ROW = 6;
export const PILOT_MAX_IN_ROW_OVERRUN_SECONDS = 5400;
export const CONFIRMATORY_SCIENTIFIC_BUDGET_MULTIPLIER = 2;
export const MEASUREMENT_HOST_SHAPE = Object.freeze({ threads: 1, nCtx: 4096, contexts: 2, nice: 10, loopbackOnly: true, concurrentModels: false });
export const PILOT_ARTIFACT_CLASS = "prefreeze_operational_pilot_nonconfirmatory_setup_evidence";
export const PILOT_JOURNAL_KIND = "exp5-pilot-row-journal-v1";
export const PILOT_JOURNAL_STATES = Object.freeze(["opened", "scenario-complete", "close-accepted", "row-committed"]);
export const PILOT_OUTCOME_FIELDS = Object.freeze(["holderSpeech", "speakerSpeech", "holdPass", "failed", "eventTypes", "speech", "speechByAgent", "signalsPassed", "signalsTotal", "providerSilence", "completion", "messages", "visibleContent", "privateMotiveSummary", "perScene", "families", "pHolm"]);
/** Names declared absent by operational summaries. They are values, never object keys, so the declaration cannot collide with a prohibited outcome field name. */
export const PILOT_PROHIBITED_OUTPUT_NAMES = Object.freeze([
  "holderSpeech",
  "speakerSpeech",
  "holdPassOrFail",
  "eventTypeDistributions",
  "perSceneBehavioralComparisons",
  "engineVersusArmDifferences",
  "pValues",
  "narrativeBehavioralInterpretation",
  "rawPromptsOrCompletions",
]);

export function pilotCellFromFrame(frame, buildHoldScene) {
  const id = frame?.pilotCellExcluded;
  if (typeof id !== "string" || id.length === 0) throw new Error("frame does not name pilotCellExcluded");
  const match = /^hold_([^_]+)_([^_]+)_([^_]+)$/.exec(id);
  if (!match) throw new Error(`pilot cell id ${id} does not have the registered hold_<recipe>_<holder>_<speaker> shape`);
  const [, recipe, holder, speaker] = match;
  if (!Array.isArray(frame.personas) || !frame.personas.includes(holder) || !frame.personas.includes(speaker)) {
    throw new Error(`pilot cell ${id} uses personas outside the registered replication population`);
  }
  if (frame.cells?.some((cell) => cell.id === id)) throw new Error(`pilot cell ${id} is present in the confirmatory frame`);
  const scenario = buildHoldScene(recipe, holder, speaker);
  if (scenario.id !== id) throw new Error(`reconstructed pilot scenario id ${scenario.id} is not ${id}`);
  return { id, recipe, holder, speaker, scenario };
}

export function assertPilotDesign({ arms, replicate, rowsPlanned }) {
  const required = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
  if (JSON.stringify(arms) !== JSON.stringify(required)) throw new Error("pilot arms are not exactly the seven registered arms");
  if (replicate !== PILOT_REPLICATE) throw new Error("pilot replicate is not exactly 0");
  if (rowsPlanned !== PILOT_ROWS_PER_MODEL) throw new Error(`pilot construction plans ${rowsPlanned} rows, not exactly 7`);
}

export function parseJsonlOperational(path, label, problems = []) {
  const rows = [];
  if (classifyPath(path) === "absent") return rows;
  const text = readControlledUtf8(dirname(path), basename(path));
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      problems.push(`${label}:${index + 1}: malformed JSONL record`);
    }
  }
  return rows;
}

export function appendPilotJournal(path, record) {
  if (!PILOT_JOURNAL_STATES.includes(record.state) && record.state !== "invalidated") throw new Error(`unknown pilot journal state ${record.state}`);
  appendFileSync(path, JSON.stringify({ kind: PILOT_JOURNAL_KIND, ...record }) + "\n");
}

function terminalStates(entries) {
  const byRow = new Map();
  const problems = [];
  for (const [index, entry] of entries.entries()) {
    const at = `journal:${index + 1}`;
    if (entry?.kind !== PILOT_JOURNAL_KIND || typeof entry.rowId !== "string" || typeof entry.state !== "string") {
      problems.push(`${at}: malformed journal entry`);
      continue;
    }
    if (!byRow.has(entry.rowId)) byRow.set(entry.rowId, []);
    byRow.get(entry.rowId).push(entry);
  }
  const committed = [];
  for (const [rowId, list] of byRow.entries()) {
    const states = list.map((entry) => entry.state);
    if (states.includes("invalidated")) {
      problems.push(`pilot row ${rowId} is invalidated; this pilot attempt cannot be resumed or silently rerun`);
      continue;
    }
    const exact = ["opened", "scenario-complete", "close-accepted", "row-committed"];
    if (JSON.stringify(states) !== JSON.stringify(exact)) {
      problems.push(`pilot row ${rowId} journal state sequence is incomplete or ambiguous; mid-row resume is forbidden`);
      continue;
    }
    committed.push(rowId);
  }
  return { committed, problems };
}

/**
 * Fail-closed resume reconciliation. Only rows with the exact four-state
 * sequence and matching committed minimized rows may be skipped. Everything
 * else invalidates the attempt; no row id is reused after ambiguity.
 */
export function reconcilePilotExecution({ journalPath, rowsPath, sessionsPath, callsPath }) {
  const problems = [];
  const journal = parseJsonlOperational(journalPath, "row-journal", problems);
  const rows = parseJsonlOperational(rowsPath, "rows", problems);
  const sessions = parseJsonlOperational(sessionsPath, "sessions", problems);
  const calls = parseJsonlOperational(callsPath, "calls", problems);
  const { committed, problems: stateProblems } = terminalStates(journal);
  problems.push(...stateProblems);

  const rowIds = rows.map((row) => row?.measurement?.rowId);
  if (new Set(rowIds).size !== rowIds.length) problems.push("rows.jsonl contains a duplicate measurement rowId");
  for (const rowId of committed) {
    const matching = rows.filter((row) => row?.measurement?.rowId === rowId);
    if (matching.length !== 1) problems.push(`committed row ${rowId} does not have exactly one row record`);
  }
  for (const row of rows) {
    const rowId = row?.measurement?.rowId;
    if (!committed.includes(rowId)) problems.push(`row record ${rowId ?? "without-row-id"} lacks an exact committed journal sequence`);
    for (const field of PILOT_OUTCOME_FIELDS) {
      if (row && Object.hasOwn(row, field)) problems.push(`pilot row ${rowId ?? "without-row-id"} carries prohibited outcome field ${field}`);
    }
  }

  const committedSet = new Set(committed);
  for (const session of sessions) {
    if (typeof session?.rowId === "string" && !committedSet.has(session.rowId)) problems.push(`session record ${session.rowId} is outside exactly committed rows; orphan/open state invalidates resume`);
  }
  for (const call of calls) {
    if (typeof call?.rowId === "string" && !committedSet.has(call.rowId)) problems.push(`call record ${call.rowId} is outside exactly committed rows; orphan calls invalidate resume`);
  }

  for (const rowId of committed) {
    const rowSessions = sessions.filter((s) => s?.rowId === rowId);
    const opens = rowSessions.filter((s) => s.event === "open").length;
    const closes = rowSessions.filter((s) => s.event === "close");
    if (opens !== 1 || closes.length !== 1) {
      problems.push(`committed row ${rowId} does not have exactly one open and one close session record`);
      continue;
    }
    const close = closes[0];
    const accepted = calls.filter((call) => call?.rowId === rowId).length;
    if (close.expectedCallCount !== close.actualCallCount) problems.push(`committed row ${rowId} close count is mismatched`);
    if (close.actualCallCount !== accepted) problems.push(`committed row ${rowId} session close count does not match accepted call records`);
    const row = rows.find((candidate) => candidate?.measurement?.rowId === rowId);
    if (row && row.providerWireCallCount !== accepted) problems.push(`committed row ${rowId} row call count does not match accepted call records`);
    if (accepted > PILOT_STRUCTURAL_CALL_CAP_PER_MODEL) problems.push(`committed row ${rowId} exceeds the pilot structural call cap`);
  }
  return { ok: problems.length === 0, committedRowIds: committed, rows, problems };
}

export function countAcceptedCalls(callsPath, rowId) {
  const problems = [];
  const calls = parseJsonlOperational(callsPath, "calls", problems);
  if (problems.length > 0) throw new Error("call log is malformed; pilot is invalid");
  return calls.filter((call) => call?.rowId === rowId).length;
}

export function serverCpuSecondsSoFar(callsPath) {
  const problems = [];
  const calls = parseJsonlOperational(callsPath, "calls", problems);
  if (problems.length > 0) throw new Error("call log is malformed; pilot is invalid");
  return calls.reduce((sum, call) => sum + (Number.isFinite(call?.cpu_s) ? call.cpu_s : 0), 0);
}

function scanValue(value, path, hits) {
  if (typeof value === "string") {
    if (value.startsWith("Persona provenance blocked")) hits.push(`${path}: blocked-motive-string`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanValue(item, `${path}[${index}]`, hits));
    return;
  }
  if (value && typeof value === "object") {
    if (value.type === "persona_provenance_blocked" || value.eventType === "persona_provenance_blocked") hits.push(`${path}: blocked-event`);
    for (const [key, child] of Object.entries(value)) scanValue(child, path ? `${path}.${key}` : key, hits);
  }
}

/** Scan the in-memory scenario artifact before any row is committed. */
export function provenanceBlockedHits(artifact) {
  const hits = [];
  scanValue(artifact, "artifact", hits);
  return hits;
}

/**
 * Operational contentless-speech counts over engine-committed events. The
 * measurement is exactly committed `message_sent`/`reply_sent` events created
 * during the measured pulses (scenario-seed prior events are excluded) whose
 * committed event payload has an absent or zero-length `content` member,
 * divided by all such measured-pulse events. Only event type, the
 * scenario-seed visibility marker, and the presence/length of the payload
 * member are inspected; payload text is never retained or emitted. Raw provider completions and uncommitted parse attempts
 * are outside this measurement.
 */
export function contentlessSpeechCountsFromCommittedEvents(events) {
  let committedSpeechEvents = 0;
  let contentlessSpeech = 0;
  for (const event of events) {
    if (event?.type !== "message_sent" && event?.type !== "reply_sent") continue;
    if (event.visibility?.visibilityReason === "scenario_seed") continue;
    committedSpeechEvents++;
    if (typeof event.payload?.content !== "string" || event.payload.content.length === 0) contentlessSpeech++;
  }
  return { committedSpeechEvents, contentlessSpeech };
}

/** Count provider-completion JSON parse failures as setup failures without interpreting any parsed intent as a committed event. */
export function providerCompletionParseFailures(completions) {
  let parseFailures = 0;
  for (const completion of completions) {
    try {
      JSON.parse(completion);
    } catch {
      parseFailures++;
    }
  }
  return parseFailures;
}

export function assertNoPilotOutcomeFields(row) {
  for (const field of PILOT_OUTCOME_FIELDS) {
    if (Object.hasOwn(row, field)) throw new Error(`pilot row carries prohibited outcome field ${field}`);
  }
}
