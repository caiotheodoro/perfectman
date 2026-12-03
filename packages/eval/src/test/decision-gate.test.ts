import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { SCENARIO_REGISTRY, type EngineStepResult, type RoleplayScenario } from "@perfectman/shared";
import { ScenarioRunner, type RunnerOpts } from "../run/scenario-runner.js";

interface Row {
  arm: string;
  scene: string;
  id: string;
  rep: number;
  agentPulses: number;
  calls: number;
  speech: number;
  speechByAgent: Record<string, number>;
  providerAnswers: number;
  providerSilence: number;
  fallbacks: number;
  signalsPassed: number;
  signalsTotal: number;
  failed: string[];
}
interface Comparison {
  metric: string;
  scenes: number;
  difference: number;
  ci95: [number, number];
  p: number;
  pExact: boolean;
  pHolm: number;
  unmatchedRuns: number;
}
interface Arms {
  ARMS: Record<string, (s: RoleplayScenario) => [RoleplayScenario, Partial<RunnerOpts>]>;
  hashedSeed: (id: string, rep: number) => number;
  blindProvider: (r: EngineStepResult) => EngineStepResult;
  outcomes: (s: RoleplayScenario, a: Awaited<ReturnType<typeof ScenarioRunner.run>>, pulses: number) => Omit<Row, "arm" | "scene" | "id" | "rep">;
}
interface Analyze {
  holm: (ps: number[]) => number[];
  signFlipP: (diffs: number[]) => { p: number; exact: boolean };
  bootstrapCI: (diffs: number[]) => [number, number];
  analyze: (rows: Row[], plan: { comparisons: { arm: string; reference: string; metrics: string[] }[] }) => { familySize: number; comparisons: Comparison[]; failedSets: { changed: number; runs: number }[] };
}
interface Run {
  parseArgs: (argv: string[]) => { mode: string; arms: string[]; reps: number[]; pulseLimit?: number };
}
const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../../../experiments/decision-gate");
const load = async <T>(name: string) => (await import(pathToFileURL(join(DIR, name)).href)) as T;
const { ARMS, hashedSeed, blindProvider, outcomes } = await load<Arms>("arms.mjs");
const { holm, signFlipP, bootstrapCI, analyze } = await load<Analyze>("analyze.mjs");
const { parseArgs } = await load<Run>("run.mjs");

const scene = SCENARIO_REGISTRY.find((s) => s.id === "v1_emoji_reaction")!;
const run = async (arm: string, extra: Partial<RunnerOpts> = {}) => {
  const [sc, opts] = ARMS[arm]!(scene);
  const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, ...extra });
  return outcomes(sc, artifact, sc.pulseCount);
};

describe("the decision-gate arms (experiments/decision-gate/arms.mjs)", () => {
  it("decision-only hides inhibitions from the decision and leaves them on the step the provider reads", async () => {
    const seen: { arm: string; inhibitions: number; described: number }[] = [];
    const spy =
      (arm: string, inner?: RunnerOpts["stepWrap"]): RunnerOpts["stepWrap"] =>
      (r, snap) => {
        const out = inner ? inner(r, snap) : r;
        seen.push({ arm, inhibitions: out.inhibitions.length, described: out.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length });
        return out;
      };
    for (const arm of ["engine", "decision-only", "provider-blind", "inhibitions-off"]) {
      const [sc, opts] = ARMS[arm]!(scene);
      await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, stepWrap: spy(arm, opts.stepWrap) });
    }
    const total = (arm: string, k: "inhibitions" | "described") => seen.filter((s) => s.arm === arm).reduce((a, s) => a + s[k], 0);
    expect(total("engine", "inhibitions")).toBeGreaterThan(0);
    expect(total("engine", "described")).toBeGreaterThan(0);
    expect(total("decision-only", "inhibitions")).toBeGreaterThan(0);
    expect(total("decision-only", "described")).toBeGreaterThan(0);
    expect(total("provider-blind", "inhibitions")).toBe(0);
    expect(total("provider-blind", "described")).toBe(0);
    expect(total("inhibitions-off", "inhibitions")).toBe(0);
    expect(total("inhibitions-off", "described")).toBe(0);
  });

  it("decision-only changes the decision: more consults than the engine on the same scene and seed", async () => {
    // The test above passes with the flag's branch deleted from the engine. This one fails, as does the engine's own stage-wiring case.
    const engine = await run("engine");
    const decisionOnly = await run("decision-only");
    expect(decisionOnly.agentPulses).toBe(engine.agentPulses);
    expect(decisionOnly.calls).toBeGreaterThan(engine.calls);
  });

  it("blindProvider removes inhibitions and nothing else", async () => {
    const steps: EngineStepResult[] = [];
    await ScenarioRunner.run(scene, { llmMode: "mock", pulseLimit: 6, stepWrap: (r) => (steps.push(r), r) });
    const step = steps.find((r) => r.inhibitions.length > 0 && r.perceptionPacket.translatedEmotionalState.inhibitionDescriptions.length > 0);
    expect(step).toBeDefined();
    const blind = blindProvider(step!);
    expect(blind.inhibitions).toEqual([]);
    expect(blind.perceptionPacket.translatedEmotionalState.inhibitionDescriptions).toEqual([]);
    expect(blind).toEqual({
      ...step!,
      inhibitions: [],
      perceptionPacket: { ...step!.perceptionPacket, translatedEmotionalState: { ...step!.perceptionPacket.translatedEmotionalState, inhibitionDescriptions: [] } },
    });
    expect(step!.inhibitions.length).toBeGreaterThan(0);
  });

  it("always-act consults the provider on every agent-pulse, and zero-pulse never", async () => {
    const always = await run("always-act");
    expect(always.calls).toBe(always.agentPulses);
    const zero = await run("zero-pulse");
    expect(zero.calls).toBe(0);
    expect(zero.speech).toBe(0);
  });

  it("counts only what a pulse committed: seeded prior messages are not speech", async () => {
    const seeded = SCENARIO_REGISTRY.find((s) => s.priorEvents.some((e) => e.type === "message_sent"))!;
    const [sc, opts] = ARMS["zero-pulse"]!(seeded);
    const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts });
    expect(artifact.events.some((e) => e.type === "message_sent")).toBe(true);
    expect(outcomes(sc, artifact, 0).speech).toBe(0);
  });

  it("replicate seeds are a hash of the run id and the replicate, not consecutive integers", () => {
    const seeds = [0, 1, 2, 3].map((rep) => hashedSeed("v1_emoji_reaction__v0", rep));
    expect(new Set(seeds).size).toBe(4);
    expect(seeds.every((s) => Number.isInteger(s) && s >= 0)).toBe(true);
    expect(seeds.slice(1).every((s, i) => Math.abs(s - seeds[i]!) > 1000)).toBe(true);
    expect(hashedSeed("v1_emoji_reaction__v0", 0)).toBe(hashedSeed("v1_emoji_reaction__v0", 0));
    expect(hashedSeed("v1_emoji_reaction__v1", 0)).not.toBe(seeds[0]);
  });

  it("the runner refuses flags and arms it does not know", () => {
    expect(() => parseArgs(["--mode", "mock", "--arms", "engine", "--out", "x", "--bogus", "1"])).toThrow(/unknown flag --bogus/);
    expect(() => parseArgs(["--mode", "mock", "--arms", "engine,nope", "--out", "x"])).toThrow(/unknown: nope/);
    expect(() => parseArgs(["--mode", "live", "--arms", "engine", "--out", "x"])).toThrow(/needs --base-url and --model/);
    expect(() => parseArgs(["--mode", "mock", "--arms", "engine", "--out", "x", "--reps", "a"])).toThrow(/--reps/);
    expect(parseArgs(["--mode", "mock", "--arms", "engine,coin-act", "--out", "x", "--reps", "2-4", "--pulse-limit", "6"])).toMatchObject({ arms: ["engine", "coin-act"], reps: [2, 3, 4], pulseLimit: 6 });
  });
});

describe("the paired analysis (experiments/decision-gate/analyze.mjs)", () => {
  it("Holm adjusts step-down and keeps the order of the inputs", () => {
    const adj = holm([0.01, 0.04, 0.03]);
    expect(adj[0]).toBeCloseTo(0.03);
    expect(adj[2]).toBeCloseTo(0.06);
    expect(adj[1]).toBeCloseTo(0.06);
    expect(holm([0.5, 0.9])).toEqual([1, 1]);
  });

  it("the sign-flip test is exact for few scenes and two-sided", () => {
    expect(signFlipP([1, 1, 1, 1])).toEqual({ p: 2 / 16, exact: true });
    expect(signFlipP([0, 0, 0]).p).toBe(1);
    expect(signFlipP([1, -1, 1, -1]).p).toBe(1);
    const many = signFlipP(Array.from({ length: 30 }, () => 1));
    expect(many.exact).toBe(false);
    expect(many.p).toBeLessThan(0.001);
  });

  it("the bootstrap interval is reproducible and brackets a constant difference exactly", () => {
    expect(bootstrapCI([0.5, 0.5, 0.5])).toEqual([0.5, 0.5]);
    const d = [0.1, 0.3, -0.2, 0.4, 0.0, 0.25];
    expect(bootstrapCI(d)).toEqual(bootstrapCI(d));
    const [lo, hi] = bootstrapCI(d);
    expect(lo).toBeLessThan(0.1417);
    expect(hi).toBeGreaterThan(0.1417);
  });

  it("averages runs within a scene before comparing, pairs on run and replicate, and counts what it drops", () => {
    const row = (arm: string, sc: string, id: string, rep: number, calls: number, failed: string[] = []): Row => ({ arm, scene: sc, id, rep, agentPulses: 10, calls, speech: 0, speechByAgent: { a: 0 }, providerAnswers: 0, providerSilence: 0, fallbacks: 0, signalsPassed: 1, signalsTotal: 1, failed });
    const rows = [
      row("engine", "s1", "s1__v0", 0, 2),
      row("engine", "s1", "s1__v1", 0, 4),
      row("engine", "s2", "s2__v0", 0, 5),
      row("x", "s1", "s1__v0", 0, 4),
      row("x", "s1", "s1__v1", 0, 6, ["sig"]),
      row("x", "s2", "s2__v0", 0, 5),
      row("x", "s3", "s3__v0", 0, 9),
    ];
    const out = analyze(rows, { comparisons: [{ arm: "x", reference: "engine", metrics: ["callRate", "signalPassRate"] }] });
    expect(out.familySize).toBe(2);
    const call = out.comparisons[0]!;
    expect(call.scenes).toBe(2);
    expect(call.unmatchedRuns).toBe(1);
    expect(call.difference).toBeCloseTo(0.1);
    expect(call.pExact).toBe(true);
    expect(call.pHolm).toBeGreaterThanOrEqual(call.p);
    expect(out.failedSets[0]).toMatchObject({ runs: 3, changed: 1 });
  });
});
