import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { SCENARIO_REGISTRY, type RoleplayScenario } from "@perfectman/shared";
import { ScenarioRunner, type RunnerOpts } from "../run/scenario-runner.js";

interface ControlArms {
  ARMS: Record<string, (s: RoleplayScenario) => [RoleplayScenario, Partial<RunnerOpts>]>;
  holds: (calls: Record<string, number>, pulseCount: number) => boolean;
  parseOffsets: (text: string) => number[];
}
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "../../../../scripts/ci/bench-control-arms.mjs");
const { ARMS, holds, parseOffsets } = (await import(pathToFileURL(SCRIPT).href)) as ControlArms;

const scene = SCENARIO_REGISTRY.find((s) => s.id === "v1_emoji_reaction")!;
const run = async (arm: string) => {
  const [sc, opts] = ARMS[arm]!(scene);
  const a = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts });
  return { calls: Object.fromEntries(a.llmCalls) as Record<string, number>, passed: a.passedSignals, total: a.totalSignals };
};

describe("the control arms (scripts/ci/bench-control-arms.mjs)", () => {
  it("hold is true when some agent made fewer model calls than the run has pulses", () => {
    expect(holds({ a: 10, b: 9 }, 10)).toBe(true);
    expect(holds({ a: 10, b: 10 }, 10)).toBe(false);
    expect(holds({ a: 0 }, 0)).toBe(false);
  });

  it("reads offsets as a list or a range", () => {
    expect(parseOffsets("0,2,5")).toEqual([0, 2, 5]);
    expect(parseOffsets("20-23")).toEqual([20, 21, 22, 23]);
  });

  it("always-act makes one model call per agent per pulse, and the engine does not", async () => {
    const engine = await run("engine");
    const always = await run("always-act");
    expect(Object.values(always.calls).every((n) => n === scene.pulseCount)).toBe(true);
    expect(holds(always.calls, scene.pulseCount)).toBe(false);
    expect(holds(engine.calls, scene.pulseCount)).toBe(true);
    expect(always.total).toBe(engine.total);
  });

  it("a wrapper that returns the step unchanged leaves the run as it was", async () => {
    const plain = await ScenarioRunner.run(scene, { llmMode: "mock" });
    const wrapped = await ScenarioRunner.run(scene, { llmMode: "mock", stepWrap: (r) => r });
    expect(Object.fromEntries(wrapped.llmCalls)).toEqual(Object.fromEntries(plain.llmCalls));
    expect(wrapped.signalResults).toEqual(plain.signalResults);
  });
});
