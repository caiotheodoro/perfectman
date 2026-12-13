import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const MECHANISM = join(ROOT, "scripts/ci/check-bench-mechanism.mjs");
const SUMMARY = join(ROOT, "scripts/ci/bench-summary.mjs");
const SIG = { kind: "emotion_stays", agentId: "ana", field: "resentment", min: 0.6 };

type Row = {
  id: string;
  mode: "mock";
  name: string;
  category: string;
  signalPassRate: number;
  signalsPassed: number;
  signalsTotal: number;
  signalsFailed?: Array<{ signal: string; detail: string }>;
  probePasses: number;
  probeIndeterminate?: number;
  probeTotal: number;
  probeStates: Array<{ probe: string; verdict: "pass" | "fail" | "indeterminate" }>;
};

const defaultProbeStates = (passes: number, indeterminate: number): Row["probeStates"] =>
  Array.from({ length: 8 }, (_, i) => ({ probe: `probe-${i}`, verdict: i < passes ? "pass" as const : i < passes + indeterminate ? "indeterminate" as const : "fail" as const }));

const row = (id: string, probePasses: number, probeIndeterminate: number, failsSignal = false, probeStates = defaultProbeStates(probePasses, probeIndeterminate)): Row => ({
  id,
  mode: "mock",
  name: id.split("__")[0]!,
  category: "test",
  signalPassRate: failsSignal ? 0.5 : 1,
  signalsPassed: failsSignal ? 1 : 2,
  signalsTotal: 2,
  ...(failsSignal ? { signalsFailed: [{ signal: JSON.stringify(SIG), detail: `${id} fell` }] } : {}),
  probePasses,
  ...(probeIndeterminate > 0 ? { probeIndeterminate } : {}),
  probeTotal: 8,
  probeStates,
});

const report = (perScenario: Row[], extra: Record<string, number | string | string[]> = {}) => {
  const total = perScenario.reduce((a, r) => a + r.probeTotal, 0);
  const passed = perScenario.reduce((a, r) => a + r.probePasses, 0);
  const indeterminate = perScenario.reduce((a, r) => a + (r.probeIndeterminate ?? 0), 0);
  return {
    version: "behavior-report-v1",
    mode: "mock",
    scenariosRun: perScenario.length,
    scenariosFailed: 0,
    signalPassRate: 1,
    probePassRate: total > 0 ? passed / total : 0,
    ...(indeterminate > 0 ? { probesIndeterminate: indeterminate } : {}),
    probeAverages: {
      "act-rate": {
        mean: 1,
        passedPct: total > 0 ? passed / total : 0,
        indeterminatePct: total > 0 ? indeterminate / total : 0,
      },
    },
    perScenario,
    ...extra,
  };
};

const registryForRows = (rows: Row[]) => ({
  version: "perfectman-behavior-registry-v1",
  source: "tri-state consumer test slice",
  mode: "mock",
  scenarios: rows.map((r) => ({
    id: r.id.split("__")[0]!,
    name: r.name,
    category: r.category,
    status: "active",
    seedVariants: 1,
    runs: [{ id: r.id, mode: "mock" }],
  })),
  exclusions: [],
});

const tmpFile = (dir: string, name: string, value: unknown): string => {
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};

describe("tri-state probe propagation in generated bench consumers", () => {
  it("check-bench-mechanism separates an indeterminate probe row from ordinary boolean non-passes", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-tristate-mechanism-"));
    const engineRows = [row("a__v0", 8, 0), row("b__v0", 8, 0)];
    const offRows = [row("a__v0", 7, 1, true), row("b__v0", 8, 0)];
    const engine = report(engineRows);
    const off = report(offRows, { mechanismOff: ["inhibitions"] });
    const out = join(dir, "mechanism.json");
    const stdout = execFileSync("node", [
      MECHANISM,
      "--blind-spots",
      tmpFile(dir, "spots.json", { insensitiveToMechanismOff: [] }),
      "--registry",
      tmpFile(dir, "registry.json", registryForRows(engineRows)),
      "--json",
      out,
      tmpFile(dir, "engine.json", engine),
      tmpFile(dir, "off.json", off),
    ], { encoding: "utf8" });
    const summary = JSON.parse(readFileSync(out, "utf8")) as {
      probeOutcomeRowsChanged: string[];
      probeTriState: {
        engine: { passed: number; indeterminate: number; ordinaryNonPasses: number; total: number; indeterminatePct: number };
        mechanismOff: { passed: number; indeterminate: number; ordinaryNonPasses: number; total: number; indeterminatePct: number };
      };
    };
    expect(summary).toMatchObject({
      probeOutcomeRowsChanged: ["a__v0"],
      probeTriState: {
        engine: { passed: 16, indeterminate: 0, ordinaryNonPasses: 0, total: 16, indeterminatePct: 0 },
        mechanismOff: { passed: 15, indeterminate: 1, ordinaryNonPasses: 0, total: 16, indeterminatePct: 1 / 16 },
      },
    });
    expect(stdout).toContain("probe states engine pass/indeterminate/ordinary-non-pass 16/0/0 of 16   off 15/1/0 of 16; rows changed: 1");
  });

  it("check-bench-mechanism detects a same-count probe identity/state swap", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-probe-identity-"));
    const state = (indeterminateProbe: string): Row["probeStates"] => [
      { probe: "act-rate", verdict: indeterminateProbe === "act-rate" ? "indeterminate" : "pass" },
      { probe: "dead-speech", verdict: indeterminateProbe === "dead-speech" ? "indeterminate" : "pass" },
      ...Array.from({ length: 6 }, (_, i) => ({ probe: `probe-${i}`, verdict: "pass" as const })),
    ];
    const rows = [row("a__v0", 7, 1, false, state("act-rate"))];
    const swapped = [row("a__v0", 7, 1, false, state("dead-speech"))];
    const out = join(dir, "mechanism.json");
    execFileSync("node", [
      MECHANISM,
      "--blind-spots",
      tmpFile(dir, "spots.json", { insensitiveToMechanismOff: [{ mechanism: "inhibitions", reason: "test fixture isolates probe comparison" }] }),
      "--registry",
      tmpFile(dir, "registry.json", registryForRows(rows)),
      "--json",
      out,
      tmpFile(dir, "engine.json", report(rows)),
      tmpFile(dir, "off.json", report(swapped, { mechanismOff: ["inhibitions"] })),
    ], { encoding: "utf8" });
    const summary = JSON.parse(readFileSync(out, "utf8")) as { probeOutcomeRowsChanged: string[]; runsChanged: number };
    expect(summary).toMatchObject({ probeOutcomeRowsChanged: ["a__v0"], runsChanged: 1 });
  });

  it.each([
    ["missing", (r: Row) => { const copy = { ...r } as Partial<Row>; delete copy.probeStates; return copy as Row; }, "missing or non-array probeStates"],
    ["malformed verdict", (r: Row) => ({ ...r, probeStates: r.probeStates.map((x, i) => i === 0 ? ({ ...x, verdict: "unknown" } as never) : x) }), "malformed probeStates[0]"],
    ["duplicate identity", (r: Row) => ({ ...r, probeStates: r.probeStates.map((x, i) => i === 1 ? { ...x, probe: r.probeStates[0]!.probe } : x) }), "duplicate probeStates identity"],
    ["unsorted", (r: Row) => ({ ...r, probeStates: [...r.probeStates].reverse() }), "not in canonical sorted order"],
    ["count mismatch", (r: Row) => ({ ...r, probeTotal: 9 }), "does not equal probeTotal 9"],
  ] as Array<[string, (r: Row) => Row, string]>)("check-bench-mechanism fails closed on %s probeStates", (_label, mutate, detail) => {
    const dir = mkdtempSync(join(tmpdir(), "bench-probe-shape-"));
    const engineRows = [row("a__v0", 8, 0)];
    const offRows = [row("a__v0", 7, 1, true)];
    const engine = report(engineRows.map(mutate));
    const off = report(offRows, { mechanismOff: ["inhibitions"] });
    const result = spawnSync("node", [
      MECHANISM,
      "--blind-spots",
      tmpFile(dir, "spots.json", { insensitiveToMechanismOff: [] }),
      "--registry",
      tmpFile(dir, "registry.json", registryForRows(engineRows)),
      tmpFile(dir, "engine.json", engine),
      tmpFile(dir, "off.json", off),
    ], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(detail);
  });

  it("bench-summary carries top-level and per-probe indeterminate evidence instead of only a depressed pass rate", () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-tristate-summary-"));
    const rows = [row("a__v0", 7, 1)];
    writeFileSync(join(dir, "behavior.json"), JSON.stringify(report(rows)));
    writeFileSync(join(dir, "behavior-zero-pulse.json"), JSON.stringify(report(rows, { pulseLimit: 0 })));
    writeFileSync(join(dir, "behavior-inhibitions-off.json"), JSON.stringify(report(rows, { mechanismOff: ["inhibitions"] })));
    const out = join(dir, "summary.json");
    const program = `import { writeFileSync } from "node:fs"; import { summary } from ${JSON.stringify(pathToFileURL(SUMMARY).href)}; writeFileSync(process.argv[2], JSON.stringify(summary(process.argv[1])));`;
    execFileSync("node", ["--input-type=module", "-e", program, dir, out], { cwd: ROOT, encoding: "utf8" });
    const generated = JSON.parse(readFileSync(out, "utf8")) as {
      engine: { probes: Record<string, unknown> };
      mechanismComparison: { probeOutcomeRowsChanged: number; probeTriState: { engine: { indeterminate: number }; mechanismOff: { indeterminate: number } } };
    };
    expect(generated.engine.probes).toMatchObject({
      passRate: 7 / 8,
      passRateCountsIndeterminateAsNonPass: true,
      total: 8,
      passed: 7,
      indeterminate: 1,
      indeterminatePct: 1 / 8,
      ordinaryNonPasses: 0,
      ordinaryNonPassPct: 0,
      byProbe: { "act-rate": { passedPct: 7 / 8, indeterminatePct: 1 / 8 } },
    });
    expect(generated.mechanismComparison.probeTriState.engine.indeterminate).toBe(1);
    expect(generated.mechanismComparison.probeTriState.mechanismOff.indeterminate).toBe(1);
  });
});
