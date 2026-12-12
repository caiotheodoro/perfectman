#!/usr/bin/env node
/**
 * PR-gate assertion over a behavior-report-v1 JSON file.
 *
 * Fails (exit 1) when:
 *  - any scenario run failed outright, or
 *  - a signal failed that the known-failures ledger does not list, or
 *  - the ledger lists a failure for a run in the report and that signal passed (a stale entry), or
 *  - the pass rate is below 1.0 and the report does not say which signals failed, or
 *  - the report is not exactly the frozen behavior registry in canonical order (all active entries,
 *    every deterministic variant, correct metadata and mock mode; no missing, extra, renamed,
 *    duplicated, reordered, stale or wrong-mode rows), or
 *  - the report carries floor/mechanism-off execution mode rather than the full behavior mode, or
 *  - the drama bench (report.drama, mock runs) has a failing scenario, or is missing when --require-drama is passed.
 *
 * Usage: node scripts/ci/check-bench-gate.mjs [--skip-signal-gate] [--require-drama] [--known-failures <ledger.json>] [--registry <registry.json>] <bench-report.json> [expectedIdsCsv]
 *
 * --skip-signal-gate: skip only the known-failures signal comparison. Exact frozen-registry
 * coverage, structural sanity and mock mode still apply, so this is not a wrong-mode escape.
 *
 * --known-failures: the ledger of signals that are red on purpose
 * (default: bench-known-failures.json beside this script). A ledger entry
 * is a named, reasoned exception; it lowers no threshold. The gate prints
 * every entry it used, and the printed pass rate still counts them as failed.
 *
 * --registry: an exact registry mirror for focused tests or a deliberately narrowed local slice.
 * The committed default is the full frozen registry. This flag never makes coverage approximate:
 * the supplied registry itself is validated and then matched exactly.
 *
 * When expectedIdsCsv is provided, every id must still appear in the report. It is an additional
 * regression pin, never permission to omit the rest of the registry.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBehaviorCoverage, readBehaviorRegistry } from "./behavior-registry-coverage.mjs";

const argv = process.argv.slice(2);
const skipSignalGate = argv.includes("--skip-signal-gate");
const requireDrama = argv.includes("--require-drama");
const ledgerFlag = argv.indexOf("--known-failures");
const registryFlag = argv.indexOf("--registry");
const ledgerPath = ledgerFlag >= 0
  ? argv[ledgerFlag + 1]
  : join(dirname(fileURLToPath(import.meta.url)), "bench-known-failures.json");
const registryPath = registryFlag >= 0 ? argv[registryFlag + 1] : undefined;
const valueIndexes = new Set([ledgerFlag, registryFlag].filter((i) => i >= 0).map((i) => i + 1));
const positional = argv.filter((a, i) => !a.startsWith("--") && !valueIndexes.has(i));
const path = positional[0];
if (!path || !ledgerPath || (ledgerFlag >= 0 && !ledgerPath) || (registryFlag >= 0 && !registryPath)) {
  console.error("usage: node scripts/ci/check-bench-gate.mjs [--skip-signal-gate] [--require-drama] [--known-failures <ledger.json>] [--registry <registry.json>] <bench-report.json> [expectedIdsCsv]");
  process.exit(2);
}

/** Key order must not decide whether two signals are the same one. */
function canonicalSignal(signal) {
  const obj = typeof signal === "string" ? JSON.parse(signal) : signal;
  return JSON.stringify(Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** run id + canonical signal -> reason */
function loadLedger(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    console.error(`cannot read known-failures ledger at ${file}: ${err.message}`);
    process.exit(2);
  }
  const out = new Map();
  for (const entry of raw.knownFailures ?? []) {
    if (!Array.isArray(entry.runs) || entry.runs.length === 0 || !entry.signal || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      console.error(`known-failures ledger entry needs runs, signal and a reason: ${JSON.stringify(entry)}`);
      process.exit(2);
    }
    for (const run of entry.runs) out.set(`${run} ${canonicalSignal(entry.signal)}`, { run, reason: entry.reason });
  }
  return out;
}

let report;
try {
  report = JSON.parse(readFileSync(path, "utf8"));
} catch (err) {
  console.error(`cannot read bench report at ${path}: ${err.message}`);
  process.exit(2);
}

if (report.version !== "behavior-report-v1") {
  console.error(`unexpected report version: ${report.version}`);
  process.exit(2);
}

let registry;
try {
  registry = readBehaviorRegistry(registryPath);
} catch (err) {
  console.error(err.message);
  process.exit(2);
}

const failures = [];
if (report.pulseLimit !== undefined || report.mechanismOff !== undefined) {
  failures.push(
    `report is not the full behavior mode: pulseLimit=${JSON.stringify(report.pulseLimit)}, mechanismOff=${JSON.stringify(report.mechanismOff)}; ` +
      "the main behavior gate accepts only a full mock-registry run",
  );
}
const coverage = checkBehaviorCoverage(report, registry);
if (coverage.problems.length > 0) {
  failures.push(`behavior registry coverage is not exact:\n    ${coverage.problems.join("\n    ")}`);
}
if (report.scenariosFailed > 0) {
  const failed = (report.perScenario ?? [])
    .filter(s => s.failed)
    .map(s => `${s.id}: ${s.failed}`);
  failures.push(`${report.scenariosFailed} scenario run(s) failed:\n    ${failed.join("\n    ")}`);
}
const allowed = [];
if (!skipSignalGate) {
  const ledger = loadLedger(ledgerPath);
  const runsInReport = new Set((report.perScenario ?? []).map(s => s.id));
  const failedKeys = new Set();
  const unexpected = [];
  for (const s of report.perScenario ?? []) {
    for (const f of s.signalsFailed ?? []) {
      const key = `${s.id} ${canonicalSignal(f.signal)}`;
      failedKeys.add(key);
      if (ledger.has(key)) allowed.push(`${s.id}: ${f.detail}`);
      else unexpected.push(`${s.id}: ${f.detail}`);
    }
  }
  if (unexpected.length > 0) {
    failures.push(`${unexpected.length} signal(s) failed outside the known-failures ledger:\n    ${unexpected.join("\n    ")}`);
  }
  const stale = [...ledger.entries()].filter(([key, e]) => runsInReport.has(e.run) && !failedKeys.has(key)).map(([key]) => key);
  if (stale.length > 0) {
    failures.push(`${stale.length} known-failures ledger entr(ies) no longer fail; remove them from ${ledgerPath}:\n    ${stale.join("\n    ")}`);
  }
  // A rate below 100% with nothing attributed is a report this gate cannot audit.
  if (report.signalPassRate < 1 && failedKeys.size === 0) {
    failures.push(`signal pass rate ${(report.signalPassRate * 100).toFixed(1)}% < 100% and the report names no failed signal`);
  }
}

const expectedIds = (positional[1] ?? "").split(",").map(s => s.trim()).filter(Boolean);
if (expectedIds.length > 0) {
  // Variant-expanded ids carry a __vN suffix (e.g. motive_gossip__v2);
  // match on the base id before the suffix.
  const seen = new Set(
    (report.perScenario ?? []).map(s => s.id.split("__")[0]),
  );
  const missing = expectedIds.filter(id => !seen.has(id));
  if (missing.length > 0) {
    failures.push(`expected scenario id(s) missing from the run: ${missing.join(", ")}`);
  }
}

// The drama bench is its own gate: every scenario of the act contract must hold, and the roleplay numbers above never stand in for it.
if (report.drama) {
  const failed = (report.drama.perScenario ?? []).filter((s) => !s.passed);
  if (failed.length > 0) {
    failures.push(
      `${failed.length} drama bench scenario(s) failed:\n    ` +
        failed
          .map((s) => `${s.id}: ${s.failed ?? ""}${(s.probesFailed ?? []).length ? ` probes ${s.probesFailed.join(", ")};` : ""}${(s.probesIndeterminate ?? []).length ? ` indeterminate ${s.probesIndeterminate.join(", ")};` : ""}${(s.checks ?? []).filter((c) => !c.ok).map((c) => ` ${c.name}`).join(";")}`)
          .join("\n    "),
    );
  }
} else if (requireDrama) {
  failures.push("the report has no drama bench (run bench with --drama, or a full mock run)");
}

console.log(
  `bench gate: ${report.scenariosRun} scenarios, signal pass ${(report.signalPassRate * 100).toFixed(1)}%, probe pass ${(report.probePassRate * 100).toFixed(1)}%` +
    (report.drama ? `, drama bench ${report.drama.scenariosRun - report.drama.scenariosFailed}/${report.drama.scenariosRun}` : ""),
);

if (allowed.length > 0) {
  console.log(`${allowed.length} signal failure(s) allowed by the known-failures ledger (still counted as failed above):`);
  for (const a of allowed) console.log(`  ${a}`);
}

if (failures.length > 0) {
  console.error(`\nBENCH GATE FAILED:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("BENCH GATE PASSED");
