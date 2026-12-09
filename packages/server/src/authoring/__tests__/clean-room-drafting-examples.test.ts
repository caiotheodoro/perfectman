import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { personaProvenanceUseProblem } from "@perfectman/shared";
import { compileRunInputs } from "../compile-run-inputs.js";
import type { LLMConfig } from "../../llm/llm-config.js";

const EXAMPLES = join(__dirname, "../../../../../.claude/skills/perfectman-cast-and-scenario-drafting/examples");

const LLM: LLMConfig = {
  providerType: "mock",
  modelName: "mock",
  maxInputTokens: 4096,
  maxOutputTokens: 512,
  temperature: 0.8,
  timeoutMs: 1000,
  retryCount: 0,
};

function filesIn(dir: string) {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .sort()
    .map((filename) => ({ filename, text: readFileSync(join(dir, filename), "utf8") }));
}

describe("clean-room drafting skill examples", () => {
  it("compile as synthetic-original research-local examples, with publication and deployment still closed", () => {
    const sceneRoots = [
      join(EXAMPLES, "kiss-scene/scenes/garden-key"),
      join(EXAMPLES, "kill-scene/scenes/ultima-receita"),
    ];

    for (const sceneRoot of sceneRoots) {
      const preset = JSON.parse(readFileSync(join(sceneRoot, "preset.json"), "utf8")) as { cast?: string };
      expect(typeof preset.cast).toBe("string");
      const outer = sceneRoot.includes("kiss-scene") ? "kiss-scene" : "kill-scene";
      const castRoot = join(EXAMPLES, outer, "casts", preset.cast!);
      const scenario = filesIn(sceneRoot).find((file) => file.filename.endsWith(".scenario.md"));
      expect(scenario, `${sceneRoot} has no scenario`).toBeDefined();

      const result = compileRunInputs(
        { kind: "markdown", personas: filesIn(castRoot).filter((file) => file.filename.endsWith(".persona.md")), scenario: scenario! },
        { llm: LLM, simulationId: `sim_cleanroom_${outer}` },
      );
      const errors = result.diagnostics.filter((diagnostic) => diagnostic.level === "error");
      expect(errors, errors.map((diagnostic) => diagnostic.message).join("; ")).toEqual([]);
      expect(result.ok).toBe(true);
      expect(result.config?.agents.length).toBeGreaterThanOrEqual(3);

      for (const agent of result.config?.agents ?? []) {
        const provenance = agent.promptProfile.provenance;
        expect(provenance, agent.id).toMatchObject({ originKind: "synthetic_original", status: "active" });
        expect(personaProvenanceUseProblem(provenance, "research_local"), agent.id).toBeUndefined();
        expect(personaProvenanceUseProblem(provenance, "published"), agent.id).toContain("not cleared");
        expect(personaProvenanceUseProblem(provenance, "human_deployment"), agent.id).toContain("not cleared");
      }
    }
  });
});
