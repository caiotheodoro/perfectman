import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  HOLD_PULSES,
  REPLICATION_PERSONAS,
  REPLICATION_PERSONA_PACKS,
  VASCO_PACK,
  buildHoldScene,
  holdRoles,
  personaProvenanceUseProblem,
  type RoleplayScenario,
} from "@perfectman/shared";
import type { LLMProvider } from "@perfectman/server";
import { ScenarioRunner, personaRegistryResolver, type RunnerOpts } from "../run/scenario-runner.js";

type HoldArtifact = Awaited<ReturnType<typeof ScenarioRunner.run>>;
interface HoldRow {
  holderSpeech: number;
  speakerSpeech: number;
  holderCalls: number;
  speakerCalls: number;
  holdPass: number;
}
interface ReplicationArms {
  REPLICATION_ARMS: Record<string, (s: RoleplayScenario) => [RoleplayScenario, Partial<RunnerOpts>]>;
  yokedRandom: (
    counts: Record<string, number>,
    key: { sceneId: string; rep: number; model: string; pulses: number },
  ) => (s: RoleplayScenario) => [RoleplayScenario, Partial<RunnerOpts>];
  yokedSlots: (key: { sceneId: string; rep: number; model: string; agentId: string; pulses: number; count: number }) => number[];
  replicationOrder: (arms: string[], sceneId: string, rep: number) => string[];
}
interface HoldSupport {
  hashedSeed: (id: string, rep: number) => number;
  holdRow: (
    scenario: RoleplayScenario,
    roles: { holder: string; speaker: string },
    artifact: HoldArtifact,
    pulses: number,
  ) => HoldRow;
}

interface RunnerSkeleton {
  armsForRep: (plan: { arms: string[]; replicates: Record<string, number[]> }, rep: number) => string[];
  plannedRowTotal: () => number;
  modelCpuSecondsSoFar: (path: string) => number;
}

interface FrameModule {
  frameDocument: (personas?: readonly string[]) => {
    sourceCells: number;
    frameCells: number;
    pilotCellExcluded: string;
    outcomeDataRead: boolean;
    artifactStatus: string;
    cells: Array<{ id: string; recipe: string; holder: string; speaker: string }>;
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const load = async <T>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;
const { REPLICATION_ARMS, yokedRandom, yokedSlots, replicationOrder } = await load<ReplicationArms>("experiments/decision-gate/replication/arms-replication.mjs");
const { hashedSeed, holdRow } = await load<HoldSupport>("experiments/decision-gate/hold/arms-hold.mjs");
const { frameDocument } = await load<FrameModule>("experiments/decision-gate/replication/select-cells.mjs");
const runnerSkeleton = await load<RunnerSkeleton>("experiments/decision-gate/replication/run-replication.mjs");

const personaRegistry = { configs: REPLICATION_PERSONAS, packs: REPLICATION_PERSONA_PACKS };
const frame = frameDocument();
const frameCells = frame.cells.slice(0, 3).map((cell) => buildHoldScene(cell.recipe as Parameters<typeof buildHoldScene>[0], cell.holder, cell.speaker));

async function runFixedArm(armName: string, scenario: RoleplayScenario, rep = 0): Promise<{ row: HoldRow; artifact: HoldArtifact }> {
  const seeded = { ...scenario, seed: hashedSeed(scenario.id, rep) };
  const arm = REPLICATION_ARMS[armName];
  if (!arm) throw new Error(`missing replication arm ${armName}`);
  const [sc, opts] = arm(seeded);
  const pulses = Math.min(opts.pulseLimit ?? scenario.pulseCount, scenario.pulseCount);
  const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: pulses, personas: personaRegistry });
  return { row: holdRow(sc, holdRoles(scenario), artifact, pulses), artifact };
}

async function runYokedAgainstEngine(scenario: RoleplayScenario, rep = 0, model = "mock-model"): Promise<{ engine: HoldRow; yoked: HoldRow }> {
  const engine = (await runFixedArm("engine", scenario, rep)).row;
  const roles = holdRoles(scenario);
  const seeded = { ...scenario, seed: hashedSeed(scenario.id, rep) };
  const counts = { [roles.holder]: engine.holderCalls, [roles.speaker]: engine.speakerCalls };
  const [sc, opts] = yokedRandom(counts, { sceneId: scenario.id, rep, model, pulses: HOLD_PULSES })(seeded);
  const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: HOLD_PULSES, personas: personaRegistry });
  const yoked = holdRow(sc, roles, artifact, HOLD_PULSES);
  return { engine, yoked };
}

describe("experiment-5 replication prefreeze frame plumbing", () => {
  it("builds a 59-cell census after one seeded pilot exclusion without reading outcomes", () => {
    expect(frame.sourceCells).toBe(60);
    expect(frame.frameCells).toBe(59);
    expect(frame.cells).toHaveLength(59);
    expect(frame.cells.some((cell) => cell.id === frame.pilotCellExcluded)).toBe(false);
    expect(frame.outcomeDataRead).toBe(false);
    expect(frame.artifactStatus).toBe("prefreeze-frame-plumbing-non-evidence");

    const committed = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/replication/results/frame.json"), "utf8")) as ReturnType<FrameModule["frameDocument"]>;
    expect(committed).toEqual(frame);
  });

  it("marks the mock census and power arithmetic as consult-count/planning plumbing only", () => {
    const census = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/replication/pilot/mock-consults.json"), "utf8")) as {
      artifactStatus: string;
      consultCountsOnly: boolean;
      outcomeDataRead: boolean;
      cells: Array<Record<string, unknown>>;
    };
    expect(census.artifactStatus).toBe("prefreeze-mock-consult-count-plumbing-non-evidence");
    expect(census.consultCountsOnly).toBe(true);
    expect(census.outcomeDataRead).toBe(false);
    expect(census.cells).toHaveLength(59);
    for (const cell of census.cells) {
      expect(Number.isInteger(cell["holderCalls"])).toBe(true);
      expect(Number.isInteger(cell["speakerCalls"])).toBe(true);
      expect(cell).not.toHaveProperty("holderSpeech");
      expect(cell).not.toHaveProperty("speakerSpeech");
      expect(cell).not.toHaveProperty("holdPass");
    }

    const power = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/replication/results/power.json"), "utf8")) as {
      artifactStatus: string;
      outcomeDataRead: boolean;
      models: Record<string, { exposureP5: { expectation: string; expectedDifference: number } }>;
      registeredExpectations: Record<string, string>;
    };
    expect(power.artifactStatus).toBe("prefreeze-power-plumbing-non-evidence");
    expect(power.outcomeDataRead).toBe(false);
    expect(power.models["qwen15"]?.exposureP5.expectation).toBe("positive-under-experiment-4-like-rates");
    expect(power.models["llama1b"]?.exposureP5.expectation).toBe("not-positive-registered-expectation");
    expect(power.models["llama1b"]?.exposureP5.expectedDifference).toBeLessThan(0);
    expect(power.registeredExpectations["llama1b"]).toContain("not positive");
  });

  it("places yoked-random immediately after engine in the deterministic arm order", () => {
    const arms = ["engine", "yoked-random", "always-act", "always-act-blind", "always-act-state-blind", "coin-act", "never-act"];
    const order = replicationOrder(arms, "hold_anxiety_brisa_celso", 0);
    expect(order).toHaveLength(arms.length);
    expect(order[order.indexOf("engine") + 1]).toBe("yoked-random");
    expect(new Set(order)).toEqual(new Set(arms));
  });
});

describe("experiment-5 replication arms", () => {
  it("yoked-random consults each agent exactly as often as its engine row", async () => {
    for (const scenario of frameCells) {
      const { engine, yoked } = await runYokedAgainstEngine(scenario);
      expect(yoked.holderCalls, `${scenario.id} holder calls`).toBe(engine.holderCalls);
      expect(yoked.speakerCalls, `${scenario.id} speaker calls`).toBe(engine.speakerCalls);
    }
  }, 60_000);

  it("yoked positions depend only on scene, replicate, model and agent", () => {
    const key = { sceneId: "hold_anxiety_brisa_celso", rep: 0, model: "qwen15", agentId: "brisa", pulses: HOLD_PULSES, count: 2 };
    expect(yokedSlots(key)).toEqual(yokedSlots({ ...key }));
    expect(yokedSlots({ ...key, rep: 1 })).not.toEqual(yokedSlots({ ...key, rep: 0 }));

    let modelDifferenceSeen = false;
    for (const cell of frame.cells) {
      for (const agentId of [cell.holder, cell.speaker]) {
        const base = { sceneId: cell.id, rep: 0, agentId, pulses: HOLD_PULSES, count: 1 };
        if (yokedSlots({ ...base, model: "qwen15" })[0] !== yokedSlots({ ...base, model: "llama1b" })[0]) modelDifferenceSeen = true;
      }
    }
    expect(modelDifferenceSeen).toBe(true);
  });

  it("yoked-random honors partial per-agent pulse counts", async () => {
    const scenario = frameCells[0]!;
    const roles = holdRoles(scenario);
    const seeded = { ...scenario, seed: hashedSeed(scenario.id, 0) };
    const counts = { [roles.holder]: 1, [roles.speaker]: 2 };
    const [sc, opts] = yokedRandom(counts, { sceneId: scenario.id, rep: 0, model: "mock-model", pulses: HOLD_PULSES })(seeded);
    const artifact = await ScenarioRunner.run(sc, { llmMode: "mock", ...opts, pulseLimit: HOLD_PULSES, personas: personaRegistry });
    const row = holdRow(sc, roles, artifact, HOLD_PULSES);

    expect(row.holderCalls).toBe(1);
    expect(row.speakerCalls).toBe(2);
  }, 30_000);

  it("yoked-random with every pulse consults like always-act", async () => {
    const scenario = frameCells[0]!;
    const roles = holdRoles(scenario);
    const seeded = { ...scenario, seed: hashedSeed(scenario.id, 0) };
    const counts = { [roles.holder]: HOLD_PULSES, [roles.speaker]: HOLD_PULSES };
    const [yokedScene, yokedOpts] = yokedRandom(counts, { sceneId: scenario.id, rep: 0, model: "mock-model", pulses: HOLD_PULSES })(seeded);
    const yokedArtifact = await ScenarioRunner.run(yokedScene, { llmMode: "mock", ...yokedOpts, pulseLimit: HOLD_PULSES, personas: personaRegistry });
    const yoked = holdRow(yokedScene, roles, yokedArtifact, HOLD_PULSES);
    const always = (await runFixedArm("always-act", scenario)).row;

    expect(yoked.holderCalls).toBe(always.holderCalls);
    expect(yoked.speakerCalls).toBe(always.speakerCalls);
    expect(always.holderCalls).toBe(HOLD_PULSES);
    expect(always.speakerCalls).toBe(HOLD_PULSES);
  }, 30_000);

  it("never-act makes no model call and fails holdPass", async () => {
    const scenario = frameCells[0]!;
    const { row, artifact } = await runFixedArm("never-act", scenario);
    const totalCalls = [...artifact.llmCalls.values()].reduce((sum, count) => sum + count, 0);
    expect(totalCalls).toBe(0);
    expect(row.holderCalls).toBe(0);
    expect(row.speakerCalls).toBe(0);
    expect(row.holdPass).toBe(0);
  }, 30_000);
});



describe("experiment-5 outcome-blind runner skeleton", () => {
  it("derives replicate-active arms and the full planned row count from the plan", () => {
    const plan = JSON.parse(readFileSync(join(ROOT, "experiments/decision-gate/replication/plan-replication.json"), "utf8")) as { arms: string[]; replicates: Record<string, number[]> };
    expect(runnerSkeleton.armsForRep(plan, 0).sort()).toEqual([...plan.arms].sort());
    expect(runnerSkeleton.armsForRep(plan, 3)).toEqual(["engine", "yoked-random"]);
    expect(runnerSkeleton.plannedRowTotal()).toBe(1003);
  });

  it("sums compute budget input without reading row outcomes", () => {
    const dir = mkdtempSync(join(tmpdir(), "replication-runner-calls-"));
    const calls = join(dir, "calls.jsonl");
    writeFileSync(calls, `${JSON.stringify({ cpu_s: 2.5 })}\n${JSON.stringify({ cpu_s: 1.25 })}\n`);
    expect(runnerSkeleton.modelCpuSecondsSoFar(calls)).toBeCloseTo(3.75);
  });

  it("statically contains count-only progress and no analyzer execution path", () => {
    const source = readFileSync(join(ROOT, "experiments/decision-gate/replication/run-replication.mjs"), "utf8");
    const consoleLines = source.split("\n").filter((line) => line.includes("console."));
    expect(consoleLines.length).toBeGreaterThan(0);
    for (const line of consoleLines) {
      expect(line).not.toMatch(/holderSpeech|speakerSpeech|holdPass|fallbacks|providerSilence|holderCalls|speakerCalls/);
    }
    expect(source).not.toContain("analyzeReplication(");
    expect(source).not.toContain("analyze-replication.mjs");
    expect(source).not.toContain("report-replication.mjs");
  });
});

describe("experiment-5 replication personas", () => {
  it("pass the research_local gate while a canonical pack does not", () => {
    expect(REPLICATION_PERSONA_PACKS).toHaveLength(5);
    for (const pack of REPLICATION_PERSONA_PACKS) {
      expect(personaProvenanceUseProblem(pack.provenance, "research_local"), pack.personaId).toBeUndefined();
      expect(pack.provenance?.originKind).toBe("synthetic_original");
      expect(pack.provenance?.permissions.mayUseInPublishedArtifacts).toBe(false);
      expect(pack.provenance?.permissions.mayUseInHumanDeployment).toBe(false);
    }
    expect(personaProvenanceUseProblem(VASCO_PACK.provenance, "research_local")).toBe("real local model inference requires every derived input to have documented or not-applicable consent; sourceRefs[0] is unresolved");
  });

  it("passes a frame cell through ScenarioRunner with a non-mock stub provider and no provenance-blocked decision", async () => {
    const scenario = frameCells[0]!;
    const stubProvider: LLMProvider = {
      generateIntent: async (input) => ({
        content: JSON.stringify({
          id: `stub_${input.agentId}`,
          actorId: input.agentId,
          intentType: "no_op",
          personTargets: [],
          privateMotiveSummary: "stub provider chooses silence for plumbing validation",
          emotionDrivers: [],
          motivationDrivers: [],
          memoryWrites: [],
        }),
        usage: { inputTokens: 1, outputTokens: 1 },
        latencyMs: 0,
        model: "non-mock-stub",
      }),
    };
    const artifact = await ScenarioRunner.run(scenario, {
      llmMode: "local",
      pulseLimit: 1,
      personas: personaRegistry,
      providerFactory: () => stubProvider,
      seed: 1,
    });

    expect(artifact.operatorEventCounts?.["persona_provenance_blocked"] ?? 0).toBe(0);
    const blocked = artifact.events.filter((event) => JSON.stringify(event.payload).includes("Persona provenance blocked"));
    expect(blocked).toEqual([]);
  }, 30_000);

  it("a run with a persona registry rejects an unknown persona id", async () => {
    const scenario = frameCells[0]!;
    const broken = {
      ...scenario,
      agents: scenario.agents.map((agent, index) => (index === 0 ? { ...agent, personaId: "not-in-replication-registry" } : agent)),
    };
    await expect(ScenarioRunner.run(broken, { llmMode: "mock", pulseLimit: 0, personas: personaRegistry })).rejects.toThrow(/Unknown persona "not-in-replication-registry"/);
  });

  it("fails closed in mock mode when any registry config has no matching pack", async () => {
    const missingPack = { configs: REPLICATION_PERSONAS, packs: REPLICATION_PERSONA_PACKS.slice(1) };
    const missingId = REPLICATION_PERSONA_PACKS[0]!.personaId;
    expect(() => personaRegistryResolver(missingPack)).toThrow(new RegExp(`config ${missingId} has no matching pack`));
    await expect(ScenarioRunner.run(frameCells[0]!, { llmMode: "mock", pulseLimit: 0, personas: missingPack })).rejects.toThrow(/has no matching pack/);
  });

  it("rejects one-to-one registry mutations before resolution", () => {
    const firstConfig = REPLICATION_PERSONAS[0]!;
    const firstPack = REPLICATION_PERSONA_PACKS[0]!;
    expect(() => personaRegistryResolver({ configs: [...REPLICATION_PERSONAS, firstConfig], packs: REPLICATION_PERSONA_PACKS })).toThrow(/duplicates config id/);
    expect(() => personaRegistryResolver({ configs: REPLICATION_PERSONAS, packs: [...REPLICATION_PERSONA_PACKS, firstPack] })).toThrow(/duplicates pack id/);
    const orphanPack = { ...firstPack, personaId: "orphan-pack-persona" };
    expect(() => personaRegistryResolver({ configs: REPLICATION_PERSONAS, packs: [...REPLICATION_PERSONA_PACKS, orphanPack] })).toThrow(/pack orphan-pack-persona has no matching config/);
  });
});
