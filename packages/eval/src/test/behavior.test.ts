import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../run/scenario-runner.js", () => ({
  canonicalPersonaResolver: vi.fn(() => ({ id: "canonical-exact-v1", resolve: vi.fn() })),
  ScenarioRunner: {
    run: vi.fn().mockResolvedValue({
      scenarioId: "mock-scenario",
      events: [],
      agentStates: new Map(),
      llmCalls: new Map(),
      fallbackCount: 0,
      operatorFailures: 0,
      recoveredFallbacks: 0,
      probeResults: [{ probe: "silence-rate", measured: 0.5, passed: true }],
      signalResults: [],
      passedSignals: 3,
      totalSignals: 4,
      skippedSignals: 1,
      latencyMs: 1,
      pulseResults: 1,
      promptVersions: [],
      templateVersions: [],
    }),
  },
}));

const { ScenarioRunner } = await import("../run/scenario-runner.js");
const { runBehavior } = await import("../cli/behavior.js");
const { BENCH_SLICES, resolveBenchSlice } = await import("../bench-slices.js");

describe("runBehavior", () => {
  it("aggregates signals and probes and writes the report", async () => {
    const outPath = join(mkdtempSync(join(tmpdir(), "behavior-")), "report.json");
    const report = await runBehavior({ limit: 2, out: outPath });

    expect(report.version).toBe("behavior-report-v1");
    expect(report.scenariosRun).toBe(2);
    expect(report.signalPassRate).toBe(0.75);
    expect(report.signalsSkipped).toBe(2);
    expect(report.probeAverages["silence-rate"]).toEqual({ mean: 0.5, passedPct: 1 });
    expect(report.drama).toBeUndefined();
    expect(JSON.parse(readFileSync(outPath, "utf8")).scenariosRun).toBe(2);
  });

  it("always runs with the mock provider", async () => {
    await runBehavior({ limit: 1 });
    expect(vi.mocked(ScenarioRunner.run).mock.calls.at(-1)?.[1]).toMatchObject({ llmMode: "mock" });
    expect(vi.mocked(ScenarioRunner.run).mock.calls.at(-1)?.[1]?.personaResolver).toMatchObject({ id: "canonical-exact-v1" });
  });

  it("rejects --seeds: the mock never reads a sampling seed, so N seeds would be N identical rows", async () => {
    await expect(runBehavior({ limit: 1, seeds: [1, 2] })).rejects.toThrow(/--seeds has no effect/);
    await expect(runBehavior({ limit: 1, seeds: [] })).resolves.toMatchObject({ scenariosRun: 1 });
  });

  it("threads pulseLimit to the runner and records it in the report", async () => {
    const report = await runBehavior({ limit: 1, pulseLimit: 0 });
    expect(report.pulseLimit).toBe(0);
    expect(vi.mocked(ScenarioRunner.run).mock.calls.at(-1)?.[1]).toMatchObject({ pulseLimit: 0 });
  });

  it("threads --mechanism-off to the runner as an ablation, records it, and rejects a stage the engine does not name", async () => {
    const report = await runBehavior({ limit: 1, mechanismOff: ["inhibitions"] });
    expect(report.mechanismOff).toEqual(["inhibitions"]);
    expect(vi.mocked(ScenarioRunner.run).mock.calls.at(-1)?.[1]).toMatchObject({ ablation: { inhibitions: true } });
    expect((await runBehavior({ limit: 1 })).mechanismOff).toBeUndefined();
    await expect(runBehavior({ limit: 1, mechanismOff: ["bogus_stage"] })).rejects.toThrow(/Unknown mechanism\(s\) for --mechanism-off: bogus_stage/);
  });

  it("names every failed signal of a run in the report, and nothing for a clean run", async () => {
    const failing = { signal: '{"kind":"event_committed","eventType":"message_sent"}', passed: false, detail: "message_sent committed 0 by the run (min 1)" };
    vi.mocked(ScenarioRunner.run).mockResolvedValueOnce({
      ...(await vi.mocked(ScenarioRunner.run)({} as never)),
      signalResults: [failing, { signal: '{"kind":"no_llm_failures"}', passed: true, detail: "ok" }, { signal: '{"kind":"memory_referenced"}', passed: true, skipped: true, detail: "skipped" }],
      passedSignals: 1,
      totalSignals: 2,
    });
    const report = await runBehavior({ limit: 2 });
    expect(report.perScenario[0]).toMatchObject({ signalsPassed: 1, signalsTotal: 2, signalsFailed: [{ signal: failing.signal, detail: failing.detail }] });
    expect(report.perScenario[1]?.signalsFailed).toBeUndefined();
  });

  it("records a failing run instead of throwing", async () => {
    vi.mocked(ScenarioRunner.run).mockRejectedValueOnce(new Error("boom"));
    const report = await runBehavior({ limit: 1 });
    expect(report.scenariosFailed).toBe(1);
    expect(report.perScenario[0]?.failed).toBe("boom");
  });
});

describe("runBehavior scenario selection", () => {
  it("rejects an unknown --scenarios id instead of running the ones it recognised", async () => {
    await expect(runBehavior({ scenarios: ["v1_casual_chat", "bogus_id_xyz"] })).rejects.toThrow(/Unknown scenario id\(s\): bogus_id_xyz/);
  });

  it("rejects --slice combined with --category", async () => {
    await expect(runBehavior({ slice: "edges", category: "edge_chaos" })).rejects.toThrow(/--slice or --category/);
  });

  it("rejects a bare --slice flag rather than falling back to the whole registry", async () => {
    await expect(runBehavior({ slice: "" })).rejects.toThrow(/Unknown slice ""/);
  });

  it("rejects a registered slice that resolves to no scenarios", async () => {
    BENCH_SLICES.empty = [];
    try {
      await expect(runBehavior({ slice: "empty" })).rejects.toThrow(/resolved to no scenarios/);
    } finally {
      delete BENCH_SLICES.empty;
    }
  });

  it("truncates with --limit after variant expansion", async () => {
    const report = await runBehavior({ slice: "edges", limit: 3 });
    expect(resolveBenchSlice("edges")).toHaveLength(4);
    expect(report.scenariosRun).toBe(3);
  });
});
