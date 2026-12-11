import { appendFileSync, mkdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { classifyPath, readControlledUtf8 } from "./evidence-kernel.mjs";
import { parseStrictJsonl } from "../../measurement-runtime/strict-json.mjs";

/** Exact machine-checkable live row journal. No model content or outcome content belongs here. */
export function appendRowJournal(path, entry) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ schemaVersion: 1, ...entry }) + "\n");
}

function readJsonlFailClosed(path, label) {
  if (classifyPath(path) === "absent") return [];
  const problems = [];
  const records = parseStrictJsonl(readControlledUtf8(dirname(path), basename(path)), label, problems);
  if (problems.length > 0) throw new Error(`${label}: malformed or duplicate-key JSONL`);
  return records;
}

export function readRowJournal(path) {
  return readJsonlFailClosed(path, "row journal");
}

export function reconcileMeasurementJournal({ journalPath, rowsPath, callsPath, sessionsPath, rowIdField = "rowId" }) {
  const readJsonl = (path) => readJsonlFailClosed(path, "measurement evidence JSONL");
  const entries = readRowJournal(journalPath);
  const rows = readJsonl(rowsPath);
  const calls = readJsonl(callsPath);
  const sessions = readJsonl(sessionsPath);
  const problems = [];
  const byRow = new Map();
  for (const entry of entries) {
    if (!entry.rowId) {
      problems.push("journal entry lacks rowId");
      continue;
    }
    if (!byRow.has(entry.rowId)) byRow.set(entry.rowId, []);
    byRow.get(entry.rowId).push(entry);
  }
  const exactStates = ["opened", "scenario-complete", "close-accepted", "row-committed"];
  const committed = new Set();
  for (const [rowId, rowEntries] of byRow) {
    const states = rowEntries.map((entry) => entry.state);
    if (states.includes("failed") || states.includes("invalidated")) {
      problems.push(`${rowId}: failed or invalidated measurement row cannot be resumed or silently rerun`);
      continue;
    }
    if (JSON.stringify(states) !== JSON.stringify(exactStates)) {
      problems.push(`${rowId}: journal state sequence is incomplete, duplicated, or out of order; fail closed`);
      continue;
    }
    committed.add(rowId);
  }
  const rowIds = rows.map((row) => row[rowIdField]).filter(Boolean);
  if (new Set(rowIds).size !== rowIds.length) problems.push("rows contain a duplicate measurement rowId");
  for (const rowId of rowIds) {
    if (!committed.has(rowId)) problems.push(`${rowId}: row exists without an exact committed journal sequence`);
  }
  for (const rowId of committed) {
    if (!rowIds.includes(rowId)) problems.push(`${rowId}: row-committed journal entry has no row record`);
    const opens = sessions.filter((session) => session?.rowId === rowId && session.event === "open").length;
    const closes = sessions.filter((session) => session?.rowId === rowId && session.event === "close");
    if (opens !== 1 || closes.length !== 1) problems.push(`${rowId}: row does not have exactly one open and one close session`);
    const accepted = calls.filter((call) => call?.rowId === rowId).length;
    if (closes[0] && closes[0].actualCallCount !== accepted) problems.push(`${rowId}: accepted server-call count does not match close acceptance`);
  }
  for (const session of sessions) {
    if (typeof session?.rowId === "string" && !committed.has(session.rowId)) problems.push(`${session.rowId}: orphan session outside exactly committed rows; fail closed`);
  }
  for (const call of calls) {
    if (typeof call?.rowId === "string" && !committed.has(call.rowId)) problems.push(`${call.rowId}: orphan call outside exactly committed rows; fail closed`);
  }
  return { valid: problems.length === 0, problems, rowCount: rows.length, journalRows: byRow.size };
}
