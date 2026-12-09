import { describe, expect, it } from "vitest";
import {
  HOLD_PULSES,
  REPLICATION_PERSONAS,
  REPLICATION_PERSONA_PACKS,
  VASCO_PACK,
  buildHoldScene,
  holdRoles,
  personaProvenanceUseProblem,
} from "@perfectman/shared";
import type { LLMProvider } from "@perfectman/server";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScenarioRunner } from "../run/scenario-runner.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
type FrameCell = { recipe: "anxiety" | "exclusion" | "anxiety_shame"; holder: string; speaker: string; id: string };
type Arm = (scenario: never) => [never, Record<string, unknown>];
type ReplicationModule = {
  REPLICATION_ARMS: Record<string, (scenario: ReturnType<typeof buildHoldScene>) => [ReturnType<typeof buildHoldScene>, Record<string, unknown>]>;
  yokedRandom: (counts: Record<string, number>, key: { sceneId: string; rep: number; model: string; pulses: number }) => (scenario: ReturnType<typeof buildHoldScene>) => [ReturnType<typeof buildHoldScene>, Record<string, unknown>];
  yokedSlots: (counts: Record<string, number>, key: { sceneId: string; rep: number; model: string; pulses: number }) => unknown[];
};
const load = async <T,>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;
const { REGISTERED_FRAME } = await load<{ REGISTERED_FRAME: { cells: FrameCell[] } }>("experiments/decision-gate/replication/registered-inputs.mjs");
const { REPLICATION_ARMS, yokedRandom, yokedSlots } = await load<ReplicationModule>("experiments/decision-gate/replication/arms-replication.mjs");

const registry = { configs: REPLICATION_PERSONAS, packs: REPLICATION_PERSONA_PACKS };
const cell = (i: number) => REGISTERED_FRAME.cells[i]!;
const scenarioFor = (i: number, seed = 100 + i) => {
  const c = cell(i);
  return { scenario: { ...buildHoldScene(c.recipe, c.holder, c.speaker), seed }, cell: c };
};
const calls = (artifact: Awaited<ReturnType<typeof ScenarioRunner.run>>, agentId: string) => artifact.llmCalls.get(agentId) ?? 0;

describe("experiment-5 replication arms", () => {
  it("yoked-random consults each agent exactly as often as its engine row", async () => {
    for (const i of [0, 1, 2]) {
      const { scenario, cell: c } = scenarioFor(i);
      const roles = holdRoles(scenario);
      const [engineScene, engineOpts] = REPLICATION_ARMS.engine!(scenario);
      const engine = await ScenarioRunner.run(engineScene, { ...engineOpts, llmMode: "mock", personas: registry });
      const counts = {
        [roles.holder]: calls(engine, roles.holder),
        [roles.speaker]: calls(engine, roles.speaker),
      };
      const [yokedScene, yokedOpts] = yokedRandom(counts, { sceneId: c.id, rep: 0, model: "mock", pulses: HOLD_PULSES })(scenario);
      const yoked = await ScenarioRunner.run(yokedScene, { ...yokedOpts, llmMode: "mock", personas: registry });
      expect(calls(yoked, roles.holder)).toBe(counts[roles.holder]);
      expect(calls(yoked, roles.speaker)).toBe(counts[roles.speaker]);
    }
  }, 30_000);

  it("yoked positions depend only on scene, replicate, model and agent", () => {
    const counts = { bram: 2, ines: 1 };
    const key = { sceneId: "hold_test", rep: 0, model: "m", pulses: HOLD_PULSES };
    expect(yokedSlots(counts, key)).toEqual(yokedSlots(counts, key));
    expect(yokedSlots(counts, key)).not.toEqual(yokedSlots(counts, { ...key, model: "other" }));
    expect(yokedSlots(counts, key)).not.toEqual(yokedSlots(counts, { ...key, sceneId: "hold_other" }));
  });

  it("yoked-random with every pulse consults like always-act", async () => {
    const { scenario, cell: c } = scenarioFor(0, 77);
    const roles = holdRoles(scenario);
    const counts = { [roles.holder]: HOLD_PULSES, [roles.speaker]: HOLD_PULSES };
    const [yScene, yOpts] = yokedRandom(counts, { sceneId: c.id, rep: 0, model: "mock", pulses: HOLD_PULSES })(scenario);
    const [aScene, aOpts] = REPLICATION_ARMS["always-act"]!(scenario);
    const yoked = await ScenarioRunner.run(yScene, { ...yOpts, llmMode: "mock", personas: registry });
    const always = await ScenarioRunner.run(aScene, { ...aOpts, llmMode: "mock", personas: registry });
    for (const agent of [roles.holder, roles.speaker]) expect(calls(yoked, agent)).toBe(calls(always, agent));
  }, 20_000);

  it("never-act makes no model call and fails holdPass", async () => {
    const { scenario } = scenarioFor(1, 78);
    const [sc, opts] = REPLICATION_ARMS["never-act"]!(scenario);
    const artifact = await ScenarioRunner.run(sc, { ...opts, llmMode: "mock", personas: registry });
    expect([...artifact.llmCalls.values()].reduce((a, b) => a + b, 0)).toBe(0);
    expect(artifact.signalResults.some((s) => !s.passed)).toBe(true);
  }, 15_000);

  it("replication personas pass research_local and the canonical ones do not", async () => {
    for (const pack of REPLICATION_PERSONA_PACKS) expect(personaProvenanceUseProblem(pack.provenance, "research_local")).toBeUndefined();
    expect(personaProvenanceUseProblem(VASCO_PACK.provenance, "research_local")).not.toBeUndefined();

    const { scenario } = scenarioFor(2, 79);
    let providerCalls = 0;
    const stub: LLMProvider = {
      generateIntent: (input) => {
        providerCalls++;
        return Promise.resolve({
          content: JSON.stringify({
            id: `stub-${input.agentId}`,
            actorId: input.agentId,
            intentType: "no_op",
            personTargets: [],
            privateMotiveSummary: "stub silence",
            emotionDrivers: [],
            motivationDrivers: [],
            memoryWrites: [],
          }),
          usage: { inputTokens: 1, outputTokens: 1 },
          latencyMs: 1,
          model: "stub-local",
        });
      },
    };
    const artifact = await ScenarioRunner.run(scenario, {
      llmMode: "local",
      personas: registry,
      providerFactory: () => stub,
      seed: scenario.seed,
    });
    expect(providerCalls).toBeGreaterThan(0);
    expect(artifact.events.map((e) => JSON.stringify(e.payload)).join("\n")).not.toContain("Persona provenance blocked");
  }, 15_000);

  it("live rows refuse to start before the prereg-exp5 tag exists", () => {
    const out = join("/tmp", `pm-replication-refusal-${process.pid}.jsonl`);
    const r = spawnSync(process.execPath, [
      join(ROOT, "experiments/decision-gate/replication/run-replication.mjs"),
      "--mode", "live", "--base-url", "http://127.0.0.1:1/v1", "--model", "blocked", "--out", out,
    ], { cwd: ROOT, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("prefreeze harness only");
  });

  it("a run with a persona registry rejects an unknown persona id", () => {
    const { scenario } = scenarioFor(0);
    const bad = { ...scenario, agents: scenario.agents.map((a, i) => (i === 0 ? { ...a, personaId: "unknown-clean-room-persona" } : a)) };
    return expect(ScenarioRunner.run(bad, { llmMode: "mock", personas: registry })).rejects.toThrow(/unknown persona/);
  });
});
