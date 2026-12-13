/**
 * behavior — the engine's behavior tests.
 *
 * Usage:
 *   node dist/cli/behavior.js --out out/behavior.json
 *   node dist/cli/behavior.js --scenarios v1_casual_chat --drama
 *
 * Every run uses the persona-aware mock provider, so the suite is offline and
 * deterministic. It checks what the social engine did (events committed,
 * private channels opened, emotion moving) through expected signals and
 * runtime probes. It does not score generated text and does not call a model.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  SCENARIO_REGISTRY,
  expandVariants,
  scenariosByCategory,
  getScenario,
  type RoleplayScenario,
} from "@perfectman/shared";
import { ENGINE_ABLATIONS, type EngineAblation } from "@perfectman/engine";
import { ScenarioRunner, canonicalPersonaResolver, type ScenarioRunArtifact } from "../run/scenario-runner.js";
import { runDramaBench, type DramaBenchReport } from "../bench/drama-bench.js";
import { aggregateSignalsByKind, type SignalOutcome, type SignalsByKindEntry } from "../run/signal-checker.js";
import { BENCH_SLICES, resolveBenchSlice } from "../bench-slices.js";
import { verdictOf } from "../probes/types.js";

export type BehaviorReport = {
  version: "behavior-report-v1";
  /** Provider mode of every row. The behavior bench is mock-only; the registry gate fails closed on any other mode. */
  mode: "mock";
  generatedAt: string;
  pulseLimit?: number;
  /** Engine stages switched off for every run; absent on a normal run. */
  mechanismOff?: string[];
  scenariosRun: number;
  scenariosFailed: number;
  signalPassRate: number;
  /** `liveOnly` signals skipped because every run is mock; never in a pass rate. */
  signalsSkipped: number;
  probePassRate: number;
  /** Indeterminate probe rows across every scenario, when any probe architecture emits them; never inside the pass rate. */
  probesIndeterminate?: number;
  probeAverages: Record<string, { mean: number; passedPct: number; indeterminatePct?: number }>;
  byCategory: Record<string, { runs: number; signalPassRate: number }>;
  signalsByKind: Record<string, SignalsByKindEntry>;
  /** The act-contract scenarios on the fake grid hotel; gated on its own. */
  drama?: DramaBenchReport;
  perScenario: Array<{
    id: string;
    /** Provider mode of this exact registry run; always `mock` in a conformant behavior report. */
    mode: "mock";
    name: string;
    category: string;
    signalPassRate: number;
    signalsPassed: number;
    signalsTotal: number;
    /** Every evaluated signal that failed, with what was measured; absent when none did. */
    signalsFailed?: Array<{ signal: string; detail: string }>;
    probePasses: number;
    probeIndeterminate?: number;
    probeTotal: number;
    /** Stable per-probe identities and tri-state outcomes, so count-equal identity swaps are visible to comparison gates. */
    probeStates: Array<{ probe: string; verdict: "pass" | "fail" | "indeterminate" }>;
    failed?: string;
  }>;
};

/** `hoc_fatia__v2` → 2; an un-suffixed id is variant 0. */
function variantIndex(scenarioId: string): number {
  const m = /__v(\d+)$/.exec(scenarioId);
  return m ? Number(m[1]) : 0;
}

function selectScenarios(opts: { scenarios?: string[]; slice?: string; category?: string }): RoleplayScenario[] {
  if (opts.slice !== undefined && opts.scenarios && opts.scenarios.length > 0) {
    throw new Error("Pass either --slice or --scenarios, not both");
  }
  if (opts.slice !== undefined && opts.category) {
    throw new Error("Pass either --slice or --category, not both");
  }
  if (opts.scenarios && opts.scenarios.length > 0) {
    const unknownIds = opts.scenarios.filter(id => !getScenario(id));
    if (unknownIds.length > 0) throw new Error(`Unknown scenario id(s): ${unknownIds.join(", ")}`);
    return opts.scenarios.map(id => getScenario(id)).filter((s): s is RoleplayScenario => Boolean(s));
  }
  if (opts.slice !== undefined) {
    const ids = resolveBenchSlice(opts.slice);
    if (!ids) throw new Error(`Unknown slice "${opts.slice}" (available: ${Object.keys(BENCH_SLICES).join(", ")})`);
    if (ids.length === 0) throw new Error(`Slice "${opts.slice}" resolved to no scenarios`);
    const unknownIds = ids.filter(id => !getScenario(id));
    if (unknownIds.length > 0) throw new Error(`Slice "${opts.slice}" has unknown scenario ids: ${unknownIds.join(", ")}`);
    return ids.map(id => getScenario(id)).filter((x): x is RoleplayScenario => Boolean(x));
  }
  if (opts.category) return scenariosByCategory(opts.category as never);
  return [...SCENARIO_REGISTRY];
}

export async function runBehavior(opts: {
  scenarios?: string[];
  slice?: string;
  category?: string;
  limit?: number;
  /** Keep only the first N seed variants of every selected scenario. */
  variants?: number;
  out?: string;
  /**
   * Rejected when non-empty. Every run uses the mock, whose dice come from the scenario's own seed,
   * so a sampling seed reaches nothing and N seeds would write N identical rows.
   */
  seeds?: number[];
  pulseLimit?: number;
  /** Engine stages to switch off for every run, by name (`ENGINE_ABLATIONS`). */
  mechanismOff?: string[];
  /** `true` always runs the drama scenarios, `false` never; absent runs them on a full run only. */
  drama?: boolean;
} = {}): Promise<BehaviorReport> {
  if (opts.seeds && opts.seeds.length > 0) {
    throw new Error(
      "--seeds has no effect on the behavior tests: every run uses the deterministic mock, which draws from the scenario's own seed. Seed variation comes from the scenario variants (--variants).",
    );
  }
  const mechanismOff = [...new Set(opts.mechanismOff ?? [])];
  const unknownMechanisms = mechanismOff.filter((m) => !(ENGINE_ABLATIONS as readonly string[]).includes(m));
  if (unknownMechanisms.length > 0) {
    throw new Error(`Unknown mechanism(s) for --mechanism-off: ${unknownMechanisms.join(", ")} (available: ${ENGINE_ABLATIONS.join(", ")})`);
  }
  const ablation: EngineAblation | undefined = mechanismOff.length > 0
    ? Object.fromEntries(mechanismOff.map((m) => [m, true]))
    : undefined;
  const expanded = expandVariants(selectScenarios(opts), 7);
  const capped = opts.variants && opts.variants > 0
    ? expanded.filter((s) => variantIndex(s.id) < opts.variants!)
    : expanded;
  const limited = opts.limit && opts.limit > 0 ? capped.slice(0, opts.limit) : capped;

  const report: BehaviorReport = {
    version: "behavior-report-v1",
    mode: "mock",
    generatedAt: new Date().toISOString(),
    ...(opts.pulseLimit !== undefined ? { pulseLimit: opts.pulseLimit } : {}),
    ...(ablation ? { mechanismOff } : {}),
    scenariosRun: 0,
    scenariosFailed: 0,
    signalPassRate: 0,
    signalsSkipped: 0,
    probePassRate: 0,
    probeAverages: {},
    byCategory: {},
    signalsByKind: {},
    perScenario: [],
  };

  // The legacy registry is explicitly pinned to the exact canonical substrate.
  // This is a compatibility contract, not an implicit fallback inside the runner.
  const legacyCanonicalResolver = canonicalPersonaResolver();
  const probeAgg: Record<string, { sum: number; count: number; passed: number; indeterminate: number }> = {};
  const catAgg: Record<string, { runs: number; signalsPassed: number; signalsTotal: number }> = {};
  const signalKindResults: SignalOutcome[] = [];
  let signalsPassed = 0;
  let signalsTotal = 0;
  let probesPassed = 0;
  let probesIndeterminate = 0;
  let probesTotal = 0;

  for (const scenario of limited) {
    try {
      const artifact: ScenarioRunArtifact = await ScenarioRunner.run(scenario, {
        llmMode: "mock",
        personaResolver: legacyCanonicalResolver,
        ...(opts.pulseLimit !== undefined ? { pulseLimit: opts.pulseLimit } : {}),
        ...(ablation ? { ablation } : {}),
      });
      report.scenariosRun++;
      report.signalsSkipped += artifact.skippedSignals ?? 0;
      signalsPassed += artifact.passedSignals;
      signalsTotal += artifact.totalSignals;
      signalKindResults.push(...artifact.signalResults);
      const signalsFailed = artifact.signalResults
        .filter(r => !r.skipped && !r.passed)
        .map(r => ({ signal: r.signal, detail: r.detail }));
      const probePasses = artifact.probeResults.filter(p => verdictOf(p) === "pass").length;
      const probeIndeterminate = artifact.probeResults.filter(p => verdictOf(p) === "indeterminate").length;
      probesPassed += probePasses;
      probesIndeterminate += probeIndeterminate;
      probesTotal += artifact.probeResults.length;
      for (const p of artifact.probeResults) {
        probeAgg[p.probe] ??= { sum: 0, count: 0, passed: 0, indeterminate: 0 };
        probeAgg[p.probe]!.sum += p.measured;
        probeAgg[p.probe]!.count++;
        if (verdictOf(p) === "pass") probeAgg[p.probe]!.passed++;
        else if (verdictOf(p) === "indeterminate") probeAgg[p.probe]!.indeterminate++;
      }
      catAgg[scenario.category] ??= { runs: 0, signalsPassed: 0, signalsTotal: 0 };
      catAgg[scenario.category]!.runs++;
      catAgg[scenario.category]!.signalsPassed += artifact.passedSignals;
      catAgg[scenario.category]!.signalsTotal += artifact.totalSignals;
      report.perScenario.push({
        id: scenario.id,
        mode: "mock",
        name: scenario.name,
        category: scenario.category,
        signalPassRate: artifact.totalSignals > 0 ? artifact.passedSignals / artifact.totalSignals : 1,
        signalsPassed: artifact.passedSignals,
        signalsTotal: artifact.totalSignals,
        ...(signalsFailed.length > 0 ? { signalsFailed } : {}),
        probePasses,
        ...(probeIndeterminate > 0 ? { probeIndeterminate } : {}),
        probeTotal: artifact.probeResults.length,
        probeStates: artifact.probeResults.map((p) => ({ probe: p.probe, verdict: verdictOf(p) })).sort((a, b) => a.probe.localeCompare(b.probe) || a.verdict.localeCompare(b.verdict)),
      });
    } catch (err) {
      report.scenariosFailed++;
      report.perScenario.push({
        id: scenario.id,
        mode: "mock",
        name: scenario.name,
        category: scenario.category,
        signalPassRate: 0,
        signalsPassed: 0,
        signalsTotal: 0,
        probePasses: 0,
        probeTotal: 0,
        probeStates: [],
        failed: err instanceof Error ? err.message : String(err),
      });
    }
  }

  report.signalPassRate = signalsTotal > 0 ? signalsPassed / signalsTotal : 0;
  report.signalsByKind = aggregateSignalsByKind(signalKindResults);
  report.probePassRate = probesTotal > 0 ? probesPassed / probesTotal : 0;
  if (probesIndeterminate > 0) report.probesIndeterminate = probesIndeterminate;
  report.probeAverages = Object.fromEntries(
    Object.entries(probeAgg).map(([id, a]) => [id, { mean: a.sum / a.count, passedPct: a.passed / a.count, ...(a.indeterminate > 0 ? { indeterminatePct: a.indeterminate / a.count } : {}) }]),
  );
  report.byCategory = Object.fromEntries(
    Object.entries(catAgg).map(([cat, a]) => [cat, {
      runs: a.runs,
      signalPassRate: a.signalsTotal > 0 ? a.signalsPassed / a.signalsTotal : 0,
    }]),
  );

  const narrowed = (opts.scenarios?.length ?? 0) > 0 || opts.slice !== undefined || opts.category !== undefined || (opts.limit ?? 0) > 0;
  if (opts.drama === true || (opts.drama !== false && !narrowed)) report.drama = await runDramaBench();

  if (opts.out) {
    const outPath = resolve(opts.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  }
  return report;
}

function printReport(report: BehaviorReport): void {
  console.log("\n=== Perfectman behavior tests ===");
  console.log(`scenarios: ${report.scenariosRun} run, ${report.scenariosFailed} failed`);
  console.log(`signal pass rate: ${(report.signalPassRate * 100).toFixed(1)}%${report.signalsSkipped > 0 ? ` (${report.signalsSkipped} liveOnly signal(s) skipped)` : ""}`);
  console.log(`probe pass rate: ${(report.probePassRate * 100).toFixed(1)}%${report.probesIndeterminate ? ` (${report.probesIndeterminate} indeterminate, counted as neither pass nor ordinary failure)` : ""}`);
  if (report.drama) {
    const d = report.drama;
    console.log(`drama scenarios: ${d.scenariosRun} run, ${d.scenariosFailed} failed, ${d.checksRun - d.checksFailed}/${d.checksRun} checks`);
    for (const e of d.perScenario.filter((x) => !x.passed)) {
      console.log(`  FAIL ${e.id}${e.failed ? `: ${e.failed}` : ""}${e.probesFailed.length ? ` probes ${e.probesFailed.join(", ")}` : ""}${e.probesIndeterminate.length ? ` indeterminate ${e.probesIndeterminate.join(", ")}` : ""}`);
      for (const c of e.checks.filter((x) => !x.ok)) console.log(`    - ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
    }
  }
  const byKind = Object.entries(report.signalsByKind).sort((a, b) => a[1].passRate - b[1].passRate);
  if (byKind.length > 0) {
    console.log("\nsignal pass rate by kind (worst first):");
    for (const [kind, a] of byKind) {
      console.log(`  ${kind.padEnd(26)} ${(a.passRate * 100).toFixed(0)}% (${a.passed}/${a.total})`);
      for (const ex of a.failExamples.slice(0, 2)) console.log(`    - ${ex}`);
    }
  }
  console.log("\nprobe averages (mean | passed%):");
  for (const [id, a] of Object.entries(report.probeAverages)) {
    console.log(`  ${id.padEnd(26)} ${a.mean.toFixed(3)} | ${(a.passedPct * 100).toFixed(0)}%`);
  }
  console.log("\nby category (signal pass rate):");
  for (const [cat, a] of Object.entries(report.byCategory)) {
    console.log(`  ${cat.padEnd(24)} ${(a.signalPassRate * 100).toFixed(0)}% (${a.runs} runs)`);
  }
}

const args = process.argv.slice(2);
function argValue(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function main(): Promise<void> {
  const report = await runBehavior({
    scenarios: args.includes("--scenarios") ? (argValue("--scenarios") ?? "").split(",").filter(Boolean) : undefined,
    slice: args.includes("--slice") ? (argValue("--slice") ?? "") : undefined,
    category: argValue("--category"),
    limit: argValue("--limit") ? Number(argValue("--limit")) : undefined,
    variants: argValue("--variants") ? Number(argValue("--variants")) : undefined,
    out: argValue("--out"),
    seeds: args.includes("--seeds") ? (argValue("--seeds") ?? "").split(",").map(Number) : undefined,
    pulseLimit: argValue("--pulse-limit") ? Number(argValue("--pulse-limit")) : undefined,
    mechanismOff: args.includes("--mechanism-off") ? (argValue("--mechanism-off") ?? "").split(",").filter(Boolean) : undefined,
    ...(args.includes("--no-drama") ? { drama: false } : args.includes("--drama") ? { drama: true } : {}),
  });
  printReport(report);
}

if (process.argv[1]?.endsWith("behavior.js") || process.argv[1]?.endsWith("behavior.ts")) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
