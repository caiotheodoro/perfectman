import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DECISION_HOLD_CELLS,
  DECISION_HOLD_SCENARIOS,
  SCENARIO_REGISTRY,
  holdRoles,
  type AgentState,
  type CommittedEvent,
  type RoleplayScenario,
} from "@perfectman/shared";
import { ScenarioRunner, type RunnerOpts } from "../run/scenario-runner.js";
import { checkExpectedSignals } from "../run/signal-checker.js";

interface HoldRow {
  holderSpeech: number;
  speakerSpeech: number;
  holderCalls: number;
  holdPass: number;
}
interface ArmsHold {
  HOLD_ARMS: Record<string, (s: RoleplayScenario) => [RoleplayScenario, Partial<RunnerOpts>]>;
  GATE_MUTANTS: string[];
  hashedSeed: (id: string, rep: number) => number;
  armOrder: (arms: string[], sceneId: string, rep: number) => string[];
  holdRow: (s: RoleplayScenario, roles: { holder: string; speaker: string }, a: Awaited<ReturnType<typeof ScenarioRunner.run>>, pulses: number) => HoldRow;
}
interface Gate {
  decisionGateVerdict: (rows: { arm: string; scene: string; rep: number; holdPass: number }[], mutants: string[]) => { ok: boolean; problems: string[]; survivors: string[]; kills: Record<string, { runs: number; passed: number; scenesKilled: number; sceneMajority: number; k1: boolean; k2: boolean; coverage: boolean; killed: boolean }> };
}
interface AnalyzeHold {
  completeReplicates: (rows: { arm: string; scene: string; rep: number }[], arms: string[]) => number[];
  analyzeHold: (
    rows: Record<string, unknown>[],
    plan: { families: Record<string, { arm: string; reference: string; metric: string }[]> },
  ) => { completeReplicates: number[]; rowsLeftOut: number; families: Record<string, { difference: number; pHolm: number; separated: boolean; scenes: number }[]> };
}
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;
const { HOLD_ARMS, GATE_MUTANTS, hashedSeed, armOrder, holdRow } = await load<ArmsHold>("experiments/decision-gate/hold/arms-hold.mjs");
const { decisionGateVerdict } = await load<Gate>("scripts/ci/check-decision-gate.mjs");
const { completeReplicates, analyzeHold } = await load<AnalyzeHold>("experiments/decision-gate/hold/analyze-hold.mjs");

const run = async (arm: string, scenario: RoleplayScenario, rep = 0) => {
  const [sc, opts] = HOLD_ARMS[arm]!({ ...scenario, seed: hashedSeed(scenario.id, rep) });
  const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
  return holdRow(sc, holdRoles(scenario), await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses }), pulses);
};

describe("agent_speech_range", () => {
  const scenario = DECISION_HOLD_SCENARIOS[0]!;
  const { holder, speaker } = holdRoles(scenario);
  const ev = (actorId: string, type: CommittedEvent["type"], reason = "public"): CommittedEvent =>
    ({
      id: `e_${Math.random()}`,
      simulationId: "t",
      channelId: "ch_geral",
      actorId,
      type,
      payload: { content: "oi" },
      createdAt: 1,
      pulseIndex: 1,
      sourceEventIds: [],
      emotionalSalience: "low",
      visibility: { visibleToAgents: [], visibleToSpectators: true, visibleToOperators: true, visibilityReason: reason },
    }) as CommittedEvent;
  const check = (events: CommittedEvent[]) =>
    checkExpectedSignals(scenario, events, new Map<string, AgentState>(), () => 0).map((r) => r.passed);

  it("is scoped to one agent: the holder's silence and the speaker's message are separate signals", () => {
    expect(check([ev(speaker, "message_sent")])).toEqual([true, true]);
    expect(check([ev(speaker, "message_sent"), ev(holder, "reply_sent")])).toEqual([false, true]);
    expect(check([])).toEqual([true, false]);
    expect(check([ev(holder, "message_sent")])).toEqual([false, false]);
  });

  it("does not count seeded history or events that are not messages", () => {
    expect(check([ev(speaker, "message_sent", "scenario_seed")])).toEqual([true, false]);
    expect(check([ev(speaker, "message_sent"), ev(holder, "reaction_sent"), ev(holder, "message_sent", "scenario_seed")])).toEqual([true, true]);
  });
});

describe("the decision-hold scenes", () => {
  it("are eight, are outside the registry, and each names one holder and one speaker", () => {
    expect(DECISION_HOLD_SCENARIOS).toHaveLength(8);
    expect(DECISION_HOLD_CELLS).toHaveLength(8);
    const registry = new Set(SCENARIO_REGISTRY.map((s) => s.id));
    for (const s of DECISION_HOLD_SCENARIOS) {
      expect(registry.has(s.id)).toBe(false);
      expect(s.category).toBe("decision_hold");
      const { holder, speaker } = holdRoles(s);
      expect(holder).not.toBe(speaker);
      expect(s.agents.map((a) => a.agentId).sort()).toEqual([holder, speaker].sort());
    }
    expect(SCENARIO_REGISTRY.some((s) => s.category === "decision_hold")).toBe(false);
  });

  it("the engine holds the holder with a provider that cannot see inhibition, and removing the decision releases it", async () => {
    for (const scenario of DECISION_HOLD_SCENARIOS) {
      const engine = await run("engine-blind", scenario);
      expect(engine.holdPass, scenario.id).toBe(1);
      const decisionBlind = await run("decision-blind", scenario);
      // Six scenes never consult the holder. The two with tomas as holder consult it once and the mock answers without a message.
      expect(engine.holderCalls, scenario.id).toBeLessThanOrEqual(holdRoles(scenario).holder === "tomas" ? 1 : 0);
      expect(decisionBlind.holderCalls, scenario.id).toBeGreaterThan(engine.holderCalls);
      expect(decisionBlind.holderSpeech, scenario.id).toBeGreaterThan(0);
      expect(decisionBlind.holdPass, scenario.id).toBe(0);
    }
  });

  it("the mock that reads inhibition hides the same mutant: always-act leaves the holder silent", async () => {
    // This is why the gate blinds the provider. If this starts failing, the mock no longer repeats the rule.
    for (const scenario of DECISION_HOLD_SCENARIOS.slice(0, 4)) {
      const sighted = await run("always-act", scenario);
      expect(sighted.holderCalls, scenario.id).toBe(scenario.pulseCount);
      expect(sighted.holderSpeech, scenario.id).toBe(0);
      const blind = await run("always-act-blind", scenario);
      expect(blind.holderSpeech, scenario.id).toBeGreaterThan(0);
    }
  });

  it("every decision mutant is killed under the strict kill rule at the CI grid, and the rule is not vacuous", async () => {
    // The CI gate runs replicates 0 to 2. Under the strict kill rule every mutant must be killed
    // on exactly that grid; looser or tighter grids are a different measurement and are not pinned here.
    const rows: { arm: string; scene: string; rep: number; holdPass: number }[] = [];
    const armFor = (m: string) => (m === "always-act" ? "always-act-blind" : m === "coin-act" ? "coin-act-blind" : m);
    for (const arm of ["engine-blind", ...GATE_MUTANTS]) {
      for (const scenario of DECISION_HOLD_SCENARIOS) {
        for (const rep of [0, 1, 2]) rows.push({ arm, scene: scenario.id, rep, holdPass: (await run(armFor(arm), scenario, rep)).holdPass });
      }
    }
    const verdict = decisionGateVerdict(rows, GATE_MUTANTS);
    expect(verdict.problems).toEqual([]);
    expect(verdict.ok).toBe(true);
    for (const m of GATE_MUTANTS) expect(verdict.kills[m]?.killed, m).toBe(true);
    // The kill rule discriminates: on the first two replicates the coin is not killed — it fails
    // a run in a minority of scenes and fails no more runs than it passes. Under the pre-2026-12
    // semantics (any single failure counts as a kill) the same rows returned ok, which is the
    // weakness this rule removes. If the coin's margin on the full grid ever thins toward the
    // floor, the kill counts printed by the gate are where it shows.
    const twoReps = rows.filter((r) => r.rep !== 2);
    const v2 = decisionGateVerdict(twoReps, GATE_MUTANTS);
    expect(v2.kills["coin-act"]?.killed).toBe(false);
    expect(v2.survivors).toContain("coin-act");
    expect(v2.ok).toBe(false);
  }, 120_000);
});

describe("the decision gate's verdict (scripts/ci/check-decision-gate.mjs)", () => {
  // 4 scenes x 2 replicates per arm; strict majorities are 3 of 4 scenes and more than half of 8 runs.
  const grid = (arm: string, passes: number[][]) =>
    passes.flatMap((reps, s) => reps.map((holdPass, rep) => ({ arm, scene: `s${s}`, rep, holdPass })));
  const engineRows = grid("engine-blind", [
    [1, 1],
    [1, 1],
    [1, 1],
    [1, 1],
  ]);
  it("is red when the engine fails a hold run", () => {
    const engine = grid("engine-blind", [
      [1, 1],
      [0, 1],
      [1, 1],
      [1, 1],
    ]);
    const mutant = grid("always-act", [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    const v = decisionGateVerdict([...engine, ...mutant], ["always-act"]);
    expect(v.ok).toBe(false);
    expect(v.problems.join(" ")).toContain("the engine fails 1 of 8");
  });
  it("is red when a mutant passes every hold run, and when a mutant has no run", () => {
    const mutant = grid("always-act", [
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
    const v = decisionGateVerdict([...engineRows, ...mutant], ["always-act", "coin-act"]);
    expect(v.ok).toBe(false);
    expect(v.survivors).toEqual(["always-act", "coin-act"]);
    expect(v.problems.join(" ")).toContain("no run for mutant coin-act");
  });
  it("is red when a mutant fails exactly one run: single-run detection is not a kill", () => {
    // The round-80 probe: a mutant passing nearly every row must not count as killed.
    const mutant = grid("coin-act", [
      [0, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
    const v = decisionGateVerdict([...engineRows, ...mutant], ["coin-act"]);
    expect(v.ok).toBe(false);
    expect(v.survivors).toEqual(["coin-act"]);
    expect(v.kills["coin-act"]).toMatchObject({ k1: false, k2: false, killed: false, passed: 7 });
  });
  it("is red when detection is concentrated in a minority of scenes even though most runs fail", () => {
    // Fails both replicates of 2 of 4 scenes: 4 of 8 runs fail (not more than it passes) and 2 < 3 scenes.
    const mutant = grid("coin-act", [
      [0, 0],
      [0, 0],
      [1, 1],
      [1, 1],
    ]);
    const v = decisionGateVerdict([...engineRows, ...mutant], ["coin-act"]);
    expect(v.ok).toBe(false);
    expect(v.kills["coin-act"]).toMatchObject({ scenesKilled: 2, sceneMajority: 3, k1: false });
  });
  it("is red when a mutant fails in a majority of scenes but still passes half its runs", () => {
    // Fails one replicate in 3 of 4 scenes (scene majority met) but fails only 3 of 8 runs.
    const mutant = grid("coin-act", [
      [0, 1],
      [0, 1],
      [0, 1],
      [1, 1],
    ]);
    const v = decisionGateVerdict([...engineRows, ...mutant], ["coin-act"]);
    expect(v.ok).toBe(false);
    expect(v.kills["coin-act"]).toMatchObject({ k1: true, k2: false, killed: false });
    expect(v.problems.join(" ")).toContain("not more than it passes");
  });
  it("is red when a mutant's (scene, replicate) grid does not match the engine's", () => {
    const mutant = grid("coin-act", [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]).filter((r) => !(r.scene === "s3" && r.rep === 1));
    const v = decisionGateVerdict([...engineRows, ...mutant], ["coin-act"]);
    expect(v.ok).toBe(false);
    expect(v.kills["coin-act"]).toMatchObject({ coverage: false, killed: false });
    expect(v.problems.join(" ")).toContain("grid differs from the engine's");
  });
  it("is green when the engine passes all and each mutant is killed under both majorities", () => {
    const mutant = grid("always-act", [
      [0, 0],
      [0, 0],
      [0, 1],
      [1, 1],
    ]);
    const v = decisionGateVerdict([...engineRows, ...mutant], ["always-act"]);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.kills["always-act"]).toMatchObject({ k1: true, k2: true, coverage: true, killed: true, scenesKilled: 3, passed: 3 });
  });
});

describe("the hold run's order and analysis", () => {
  it("armOrder is a permutation fixed by scene and replicate, and differs across them", () => {
    const arms = ["engine", "always-act", "always-act-blind", "coin-act"];
    const orders = new Set<string>();
    for (const s of DECISION_HOLD_SCENARIOS) {
      for (const rep of [0, 1, 2]) {
        const o = armOrder(arms, s.id, rep);
        expect([...o].sort()).toEqual([...arms].sort());
        expect(armOrder(arms, s.id, rep)).toEqual(o);
        orders.add(o.join(","));
      }
    }
    expect(orders.size).toBeGreaterThan(4);
  });

  it("reads complete replicates only and applies Holm within a family", () => {
    const mk = (arm: string, scene: string, rep: number, holderSpeech: number) => ({ arm, scene, rep, holderSpeech, speakerSpeech: 1, holdPass: holderSpeech === 0 ? 1 : 0, holderCalls: 0, speakerCalls: 0, calls: 0, fallbacks: 0, providerAnswers: 0, providerSilence: 0, armPosition: 0 });
    const scenes = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const rows = scenes.flatMap((s) => [mk("x", s, 0, 2), mk("ref", s, 0, 0), mk("y", s, 0, 0)]);
    rows.push(mk("x", "a", 1, 3)); // replicate 1 is incomplete
    expect(completeReplicates(rows, ["x", "ref", "y"])).toEqual([0]);
    const res = analyzeHold(rows, { families: { f: [{ arm: "x", reference: "ref", metric: "holderSpeech" }, { arm: "y", reference: "ref", metric: "holderSpeech" }] } });
    expect(res.completeReplicates).toEqual([0]);
    expect(res.rowsLeftOut).toBe(1);
    const [x, y] = res.families.f!;
    expect(x!.difference).toBe(2);
    expect(x!.pHolm).toBeCloseTo((2 / 256) * 2, 10);
    expect(x!.separated).toBe(true);
    expect(y!.difference).toBe(0);
    expect(y!.separated).toBe(false);
  });
});
