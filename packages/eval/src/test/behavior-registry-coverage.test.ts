import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DECISION_HOLD_CELLS,
  DECISION_HOLD_SCENARIOS,
  SCENARIO_REGISTRY,
  expandVariants,
  holdRoles,
} from "@perfectman/shared";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const GATE = join(ROOT, "scripts/ci/check-bench-gate.mjs");
const REGISTRY_PATH = join(ROOT, "scripts/ci/behavior-registry.json");
const COVERAGE = join(ROOT, "scripts/ci/behavior-registry-coverage.mjs");

type Registry = {
  mode: string;
  scenarios: Array<{
    id: string;
    name: string;
    category: string;
    status: string;
    seedVariants: number;
    runs: Array<{ id: string; mode: string }>;
  }>;
  exclusions: Array<{
    id: string;
    status: string;
    category: string;
    owner: string;
    protocol: string;
    engineArm: string;
    replicates: number[];
    mutants: string[];
    scenarios: Array<{
      id: string;
      name: string;
      category: string;
      status: string;
      seedVariants: number;
      pulseCount: number;
      recipe: string;
      holder: string;
      speaker: string;
    }>;
  }>;
};
type CoverageModule = {
  validateBehaviorRegistry: (registry: unknown) => string[];
  checkDecisionHoldRegistry: (scenarios: readonly unknown[], cells: unknown, mutants: string[], registry: Registry) => string[];
  checkDecisionRowCoverage: (rows: Array<Record<string, unknown>>, reps: number[], registry: Registry) => { problems: string[]; expected: Array<Record<string, unknown>> };
};

const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf8")) as Registry;
const knownFailures = JSON.parse(readFileSync(join(ROOT, "scripts/ci/bench-known-failures.json"), "utf8")) as { knownFailures: Array<{ runs: string[]; signal: Record<string, unknown>; reason: string }> };
const knownFailureByRun = new Map(knownFailures.knownFailures.flatMap((entry) => entry.runs.map((run) => [run, entry] as const)));
const coverage = (await import(pathToFileURL(COVERAGE).href)) as CoverageModule;
const { GATE_MUTANTS } = (await import(pathToFileURL(join(ROOT, "experiments/decision-gate/hold/arms-hold.mjs")).href)) as { GATE_MUTANTS: string[] };

const conformantRows = () =>
  registry.scenarios.flatMap((scenario) =>
    scenario.runs.map((run) => {
      const known = knownFailureByRun.get(run.id);
      return {
        id: run.id,
        mode: run.mode,
        name: scenario.name,
        category: scenario.category,
        signalPassRate: known ? 0 : 1,
        signalsPassed: known ? 0 : 1,
        signalsTotal: 1,
        ...(known ? { signalsFailed: [{ signal: JSON.stringify(known.signal), detail: `${run.id} known failure` }] } : {}),
        probePasses: 1,
        probeTotal: 1,
      };
    }),
  );
const conformantReport = (rows = conformantRows()) => ({
  version: "behavior-report-v1",
  mode: "mock",
  scenariosRun: rows.length,
  scenariosFailed: 0,
  signalPassRate: rows.reduce((sum, row) => sum + row.signalsPassed, 0) / rows.reduce((sum, row) => sum + row.signalsTotal, 0),
  probePassRate: 1,
  perScenario: rows,
});
const tmp = (name: string, value: unknown): string => {
  const file = join(mkdtempSync(join(tmpdir(), "behavior-registry-coverage-")), name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};
const runGate = (report: unknown, registryOverride?: unknown): { code: number; out: string } => {
  const args = [GATE];
  if (registryOverride) args.push("--registry", tmp("registry.json", registryOverride));
  args.push(tmp("behavior.json", report));
  try {
    return { code: 0, out: execFileSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: `${e.stdout}${e.stderr}` };
  }
};

describe("the frozen behavior registry mirror", () => {
  it("is itself valid and exactly mirrors SCENARIO_REGISTRY order, metadata, variants and mode", () => {
    expect(coverage.validateBehaviorRegistry(registry)).toEqual([]);
    expect(registry.scenarios.map((s) => s.id)).toEqual(SCENARIO_REGISTRY.map((s) => s.id));
    for (const [index, scenario] of SCENARIO_REGISTRY.entries()) {
      const frozen = registry.scenarios[index]!;
      expect(frozen.name, scenario.id).toBe(scenario.name);
      expect(frozen.category, scenario.id).toBe(scenario.category);
      expect(frozen.status, scenario.id).toBe("active");
      expect(frozen.seedVariants, scenario.id).toBe(scenario.seedVariants);
      expect(frozen.runs.map((r) => r.id), scenario.id).toEqual(expandVariants([scenario], 7).map((s) => s.id));
      expect(frozen.runs.every((r) => r.mode === "mock"), scenario.id).toBe(true);
    }
    expect(registry.scenarios).toHaveLength(42);
    expect(registry.scenarios.flatMap((s) => s.runs)).toHaveLength(132);
    expect(registry.scenarios.some((s) => s.category === "decision_hold")).toBe(false);
  });

  it("documents the decision-hold exclusion exactly and points at the gate and protocol that govern it", () => {
    expect(registry.exclusions).toHaveLength(1);
    const exclusion = registry.exclusions[0]!;
    expect(exclusion.status).toBe("governed-exclusion");
    expect(exclusion.category).toBe("decision_hold");
    expect(exclusion.mutants).toEqual(GATE_MUTANTS);
    expect(existsSync(join(ROOT, exclusion.owner))).toBe(true);
    expect(existsSync(join(ROOT, exclusion.protocol))).toBe(true);
    expect(exclusion.scenarios.map((s) => s.id)).toEqual(DECISION_HOLD_SCENARIOS.map((s) => s.id));
    for (const [index, scenario] of DECISION_HOLD_SCENARIOS.entries()) {
      const frozen = exclusion.scenarios[index]!;
      const [recipe, holder, speaker] = DECISION_HOLD_CELLS[index]!;
      expect(frozen).toMatchObject({
        name: scenario.name,
        category: scenario.category,
        status: "active",
        seedVariants: scenario.seedVariants,
        pulseCount: scenario.pulseCount,
        recipe,
        holder,
        speaker,
      });
      expect(holdRoles(scenario)).toEqual({ holder, speaker });
    }
    expect(coverage.checkDecisionHoldRegistry(DECISION_HOLD_SCENARIOS, DECISION_HOLD_CELLS, GATE_MUTANTS, registry)).toEqual([]);
  });
});

describe("the main behavior gate's exact full-registry coverage", () => {
  it("passes an exact conformant control report", () => {
    const result = runGate(conformantReport());
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("BENCH GATE PASSED");
  });

  it("fails closed when a non-core registry run is deleted", () => {
    const rows = conformantRows();
    const victim = rows.findIndex((r) => r.id === "hoc_fatia_que_nao_existe__v0");
    expect(victim).toBeGreaterThanOrEqual(0);
    rows.splice(victim, 1);
    const result = runGate(conformantReport(rows));
    expect(result.code).toBe(1);
    expect(result.out).toContain("missing behavior registry run(s)");
    expect(result.out).toContain("hoc_fatia_que_nao_existe__v0");
  });

  it("fails closed on an added row outside the registry", () => {
    const rows = [...conformantRows(), { ...conformantRows()[0]!, id: "intruder__v0" }];
    const result = runGate(conformantReport(rows));
    expect(result.code).toBe(1);
    expect(result.out).toContain("extra behavior run(s) outside the frozen registry");
    expect(result.out).toContain("intruder__v0");
  });

  it("fails closed on a rename even when the row count is unchanged", () => {
    const rows = conformantRows();
    rows[0] = { ...rows[0]!, id: "v1_casual_chat_renamed__v0" };
    const result = runGate(conformantReport(rows));
    expect(result.code).toBe(1);
    expect(result.out).toContain("missing behavior registry run(s)");
    expect(result.out).toContain("v1_casual_chat__v0");
    expect(result.out).toContain("extra behavior run(s) outside the frozen registry");
    expect(result.out).toContain("v1_casual_chat_renamed__v0");
  });

  it("fails closed on a duplicated run and names the duplication", () => {
    const rows = conformantRows();
    rows[1] = { ...rows[0]! };
    const result = runGate(conformantReport(rows));
    expect(result.code).toBe(1);
    expect(result.out).toContain("duplicate behavior run entr");
    expect(result.out).toContain("v1_casual_chat__v0 (2 rows)");
  });

  it("fails closed when the same exact set is reordered", () => {
    const rows = conformantRows();
    [rows[0], rows[1]] = [rows[1]!, rows[0]!];
    const result = runGate(conformantReport(rows));
    expect(result.code).toBe(1);
    expect(result.out).toContain("coverage order/identity mismatch at perScenario[0]");
  });

  it("fails closed on wrong-mode rows and on a wrong report mode", () => {
    const wrongRow = conformantReport();
    wrongRow.perScenario[4]!.mode = "live" as never;
    const rowResult = runGate(wrongRow);
    expect(rowResult.code).toBe(1);
    expect(rowResult.out).toContain("stale or wrong-mode behavior registry entr");
    expect(rowResult.out).toContain("mode \"live\", expected mock");
    const wrongReport = { ...conformantReport(), mode: "live" };
    const reportResult = runGate(wrongReport);
    expect(reportResult.code).toBe(1);
    expect(reportResult.out).toContain("report mode is \"live\"");
  });

  it("fails closed on stale scenario metadata", () => {
    const report = conformantReport();
    report.perScenario[2]!.category = "stale_category" as never;
    report.perScenario[2]!.name = "stale name";
    const result = runGate(report);
    expect(result.code).toBe(1);
    expect(result.out).toContain("stale or wrong-mode behavior registry entr");
    expect(result.out).toContain("category \"stale_category\"");
    expect(result.out).toContain("stale name");
  });

  it("fails closed when a floor or mechanism-off report is passed as the main behavior run", () => {
    expect(runGate({ ...conformantReport(), pulseLimit: 0 }).out).toContain("not the full behavior mode");
    expect(runGate({ ...conformantReport(), mechanismOff: ["inhibitions"] }).out).toContain("not the full behavior mode");
  });

  it("fails closed on registry status drift rather than silently deactivating an entry", () => {
    const drift = structuredClone(registry);
    drift.scenarios[0]!.status = "inactive";
    const result = runGate(conformantReport(), drift);
    expect(result.code).toBe(2);
    expect(result.out).toContain("status is \"inactive\", expected \"active\"");
  });

  it("fails closed when an ungoverned exclusion is used to shrink non-core behavior coverage", () => {
    const drift = structuredClone(registry);
    const victimIndex = drift.scenarios.findIndex((s) => s.id === "hoc_fatia_que_nao_existe");
    expect(victimIndex).toBeGreaterThanOrEqual(0);
    const [victim] = drift.scenarios.splice(victimIndex, 1);
    drift.exclusions.push({
      id: "ad-hoc-exclusion",
      status: "governed-exclusion",
      category: victim!.category,
      mode: "mock",
      owner: "nowhere",
      protocol: "nowhere",
      reason: "an attempted unreviewed coverage exclusion",
      engineArm: "none",
      replicates: [0],
      mutants: ["none"],
      scenarios: [{ id: victim!.id, name: victim!.name, category: victim!.category, status: "active", seedVariants: victim!.seedVariants, pulseCount: 1, recipe: "none", holder: "a", speaker: "b" }],
    } as never);
    const rows = conformantRows().filter((r) => !r.id.startsWith("hoc_fatia_que_nao_existe__"));
    const result = runGate(conformantReport(rows), drift);
    expect(result.code).toBe(2);
    expect(result.out).toContain("not a governed exclusion");
  });
});

describe("the governed decision-hold exclusion's exact coverage", () => {
  const exclusion = registry.exclusions[0]!;
  const exactRows = () => {
    const rows: Array<Record<string, unknown>> = [];
    for (const arm of [exclusion.engineArm, ...exclusion.mutants]) {
      for (const scenario of exclusion.scenarios) {
        for (const rep of exclusion.replicates) rows.push({ arm, scene: scenario.id, rep, mode: "mock" });
      }
    }
    return rows;
  };

  it("accepts the exact frozen three-replicate row grid as a control", () => {
    expect(exclusion.replicates).toEqual([0, 1, 2]);
    expect(coverage.checkDecisionRowCoverage(exactRows(), [0, 1, 2], registry).problems).toEqual([]);
  });

  it("rejects replicate-range shrink or drift before any row comparison can excuse it", () => {
    expect(coverage.checkDecisionRowCoverage(exactRows(), [0], registry).problems.join(" ")).toContain("expected exact frozen replicates [0,1,2]");
    expect(coverage.checkDecisionRowCoverage(exactRows(), [0, 1, 3], registry).problems.join(" ")).toContain("expected exact frozen replicates [0,1,2]");
  });

  it("rejects deletion, addition, rename, duplication, reorder and wrong mode in the decision rows", () => {
    const missing = exactRows().slice(1);
    expect(coverage.checkDecisionRowCoverage(missing, [0, 1, 2], registry).problems.join(" ")).toContain("expected exactly");
    const added = [...exactRows(), { arm: exclusion.engineArm, scene: exclusion.scenarios[0]!.id, rep: 1, mode: "mock" }];
    expect(coverage.checkDecisionRowCoverage(added, [0, 1, 2], registry).problems.join(" ")).toContain("extra decision-gate row");
    const renamed = exactRows();
    renamed[0]!.scene = "hold_renamed";
    expect(coverage.checkDecisionRowCoverage(renamed, [0, 1, 2], registry).problems.join(" ")).toContain("identity/order/mode mismatch");
    const duplicated = exactRows();
    duplicated[1] = { ...duplicated[0]! };
    expect(coverage.checkDecisionRowCoverage(duplicated, [0, 1, 2], registry).problems.join(" ")).toContain("duplicate decision-gate row");
    const reordered = exactRows();
    [reordered[0], reordered[1]] = [reordered[1]!, reordered[0]!];
    expect(coverage.checkDecisionRowCoverage(reordered, [0, 1, 2], registry).problems.join(" ")).toContain("identity/order/mode mismatch");
    const wrongMode = exactRows();
    wrongMode[0]!.mode = "live";
    expect(coverage.checkDecisionRowCoverage(wrongMode, [0, 1, 2], registry).problems.join(" ")).toContain("mode \"live\"");
  });

  it("rejects deletion, addition, rename/order and holder/recipe drift in the live decision-hold registry", () => {
    expect(coverage.checkDecisionHoldRegistry(DECISION_HOLD_SCENARIOS.slice(1), DECISION_HOLD_CELLS.slice(1), GATE_MUTANTS, registry).join(" ")).toContain("expected exactly 8");
    expect(coverage.checkDecisionHoldRegistry([...DECISION_HOLD_SCENARIOS, DECISION_HOLD_SCENARIOS[0]], DECISION_HOLD_CELLS, GATE_MUTANTS, registry).join(" ")).toContain("extra decision-hold scenario");
    const renamed = DECISION_HOLD_SCENARIOS.map((s, i) => (i === 0 ? { ...s, id: "hold_renamed" } : s));
    expect(coverage.checkDecisionHoldRegistry(renamed, DECISION_HOLD_CELLS, GATE_MUTANTS, registry).join(" ")).toContain("identity/order mismatch");
    const reversed = [...DECISION_HOLD_SCENARIOS].reverse();
    expect(coverage.checkDecisionHoldRegistry(reversed, DECISION_HOLD_CELLS, GATE_MUTANTS, registry).join(" ")).toContain("identity/order mismatch");
    const wrongCells = DECISION_HOLD_CELLS.map((cell, i) => (i === 0 ? ["exclusion", cell[1], cell[2]] : cell));
    expect(coverage.checkDecisionHoldRegistry(DECISION_HOLD_SCENARIOS, wrongCells, GATE_MUTANTS, registry).join(" ")).toContain(".recipe");
    expect(coverage.checkDecisionHoldRegistry(DECISION_HOLD_SCENARIOS, DECISION_HOLD_CELLS, GATE_MUTANTS.slice(1), registry).join(" ")).toContain("mutants");
  });
});
