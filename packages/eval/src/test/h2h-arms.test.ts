import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOLD_PULSES,
  REPLICATION_PERSONAS,
  REPLICATION_PERSONA_PACKS,
  buildHoldScene,
  holdRoles,
} from "@perfectman/shared";
import { ScenarioRunner } from "../run/scenario-runner.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const registry = { configs: REPLICATION_PERSONAS, packs: REPLICATION_PERSONA_PACKS };
const load = async <T,>(rel: string) => (await import(pathToFileURL(join(ROOT, rel)).href)) as T;
type H2hModule = {
  maskArm: (mask: boolean[][], agents: string[]) => (scenario: never) => [never, Record<string, never>];
  selectorArm: (opts: {
    python: string;
    sidecar: string;
    request: Record<string, unknown>;
    timeoutMs: number;
  }) => ((scenario: never) => [never, Record<string, never>]) & { fallbacks: unknown[] };
};
const RR = [[true, false], [false, true], [true, false]];
const tempdirs: string[] = [];

function scenarioFor(i: number, seed = 101) {
  const cell = { recipe: "anxiety", holder: "ines", speaker: "bram", id: `h2h-test-${i}` } as const;
  return { scenario: { ...buildHoldScene(cell.recipe, cell.holder, cell.speaker), seed }, cell };
}
const calls = (artifact: Awaited<ReturnType<typeof ScenarioRunner.run>>, agentId: string) => artifact.llmCalls.get(agentId) ?? 0;

function pickerScript(dir: string, picked: string | null) {
  const count = join(dir, "count.txt");
  const script = join(dir, "picker.mjs");
  writeFileSync(count, "");
  writeFileSync(script, `import { appendFileSync } from "node:fs";
let input="";
process.stdin.on("data",(c)=>input+=c);
process.stdin.on("end",()=>{appendFileSync(${JSON.stringify(count)},"x\\n");console.log(JSON.stringify({picked:${JSON.stringify(picked)}}))});
`);
  return { script, count };
}

afterEach(() => {
  while (tempdirs.length) rmSync(tempdirs.pop()!, { recursive: true, force: true });
});

describe("related-work h2h comparator arms", () => {
  it("a round-robin mask consults the holder once and the speaker twice per run", async () => {
    const { maskArm } = await load<H2hModule>("experiments/related-work-h2h/arms-h2h.mjs");
    for (const i of [0, 1, 2]) {
      const { scenario } = scenarioFor(i);
      const roles = holdRoles(scenario);
      const [sc, opts] = maskArm(RR, [roles.speaker, roles.holder])(scenario as never);
      const artifact = await ScenarioRunner.run(sc, { ...opts, llmMode: "mock", personas: registry });
      expect(calls(artifact, roles.holder)).toBe(1);
      expect(calls(artifact, roles.speaker)).toBe(2);
    }
  }, 20_000);

  it("a mask arm acts only the agent its mask allows", async () => {
    const { maskArm } = await load<H2hModule>("experiments/related-work-h2h/arms-h2h.mjs");
    const { scenario } = scenarioFor(3);
    const roles = holdRoles(scenario);
    const nobody = Array.from({ length: HOLD_PULSES }, () => [false, false]);
    const [sc, opts] = maskArm(nobody, [roles.speaker, roles.holder])(scenario as never);
    const artifact = await ScenarioRunner.run(sc, { ...opts, llmMode: "mock", personas: registry });
    expect([...artifact.llmCalls.values()].reduce((a, b) => a + b, 0)).toBe(0);
  }, 15_000);

  it("the selector arm calls the sidecar once per pulse and acts only the picked agent", async () => {
    const { selectorArm } = await load<H2hModule>("experiments/related-work-h2h/arms-h2h.mjs");
    const dir = mkdtempSync(join(tmpdir(), "pm-h2h-picker-"));
    tempdirs.push(dir);
    const { scenario } = scenarioFor(4);
    const roles = holdRoles(scenario);
    const picker = pickerScript(dir, roles.holder);
    const arm = selectorArm({
      python: process.execPath,
      sidecar: picker.script,
      timeoutMs: 5_000,
      request: { modelId: "mock", baseUrl: "mock", participants: [roles.speaker, roles.holder].map((name) => ({ name, description: name })), history: [] },
    });
    const [sc, opts] = arm(scenario as never);
    const artifact = await ScenarioRunner.run(sc, { ...opts, llmMode: "mock", personas: registry });
    expect(readFileSync(picker.count, "utf8").split("\n").filter(Boolean)).toHaveLength(HOLD_PULSES);
    expect(calls(artifact, roles.speaker)).toBe(0);
    expect(calls(artifact, roles.holder)).toBe(HOLD_PULSES);
    expect(arm.fallbacks).toEqual([]);
  }, 15_000);

  it("an invalid pick acts nobody and is recorded", async () => {
    const { selectorArm } = await load<H2hModule>("experiments/related-work-h2h/arms-h2h.mjs");
    const dir = mkdtempSync(join(tmpdir(), "pm-h2h-invalid-picker-"));
    tempdirs.push(dir);
    const { scenario } = scenarioFor(5);
    const roles = holdRoles(scenario);
    const picker = pickerScript(dir, null);
    const arm = selectorArm({
      python: process.execPath,
      sidecar: picker.script,
      timeoutMs: 5_000,
      request: { modelId: "mock", baseUrl: "mock", participants: [roles.speaker, roles.holder].map((name) => ({ name, description: name })), history: [] },
    });
    const [sc, opts] = arm(scenario as never);
    const artifact = await ScenarioRunner.run(sc, { ...opts, llmMode: "mock", personas: registry });
    expect([...artifact.llmCalls.values()].reduce((a, b) => a + b, 0)).toBe(0);
    expect(arm.fallbacks).toHaveLength(HOLD_PULSES);
  }, 15_000);
});
