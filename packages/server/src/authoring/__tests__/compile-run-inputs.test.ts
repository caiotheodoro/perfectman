/**
 * The façade `POST /api/compile` calls, checked at the seam the preview panel
 * actually reads: the summary.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { roomFiles } from "@perfectman/shared";
import { compileRunInputs, type RunInputs } from "../compile-run-inputs.js";
import type { LLMConfig } from "../../llm/llm-config.js";

const FIXTURES = join(__dirname, "fixtures");
const SCENARIO = readFileSync(join(FIXTURES, "dinner.scenario.md"), "utf8");
const IRIS = readFileSync(join(FIXTURES, "iris.persona.md"), "utf8");

const LLM: LLMConfig = {
  providerType: "mock",
  modelName: "mock",
  maxInputTokens: 4096,
  maxOutputTokens: 512,
  temperature: 0.8,
  timeoutMs: 1000,
  retryCount: 0,
};

/** The fixture's cast names `dario` for two members, by pack id rather than filename. */
const DARIO = IRIS.replace("personaId: iris", "personaId: dario").replace(
  "displayName: Íris",
  "displayName: Dario",
).replace(/personaId: iris/g, "personaId: dario").replace(/displayName: Íris/g, "displayName: Dario");

function markdown(): Extract<RunInputs, { kind: "markdown" }> {
  return {
    kind: "markdown",
    personas: [
      { filename: "iris.persona.md", text: IRIS },
      { filename: "dario.persona.md", text: DARIO },
    ],
    scenario: { filename: "dinner.scenario.md", text: SCENARIO },
  };
}

function compile(inputs: RunInputs = markdown()) {
  return compileRunInputs(inputs, { llm: LLM, simulationId: "sim_test" });
}

describe("compileRunInputs — the summary the preview panel reads", () => {
  it("names the uploaded file an agent came from, not its calibration source", () => {
    // `persona.id` is the canonical persona the 19 engine fields were inherited
    // from — usually a name the author never typed. Reporting it as the source
    // file also breaks the language lookup, which is keyed by filename.
    const { summary } = compile();
    const iris = summary?.agents.find((a) => a.id === "iris");
    expect(iris?.personaFile).toBe("iris.persona.md");
    expect(iris?.calibrationFrom).not.toBe("iris.persona.md");
  });

  it("resolves a cast member that names a persona by pack id", () => {
    const { summary } = compile();
    expect(summary?.agents.find((a) => a.id === "dario")?.personaFile).toBe("dario.persona.md");
  });

  it("preserves validated persona provenance through compile and config validation instead of dropping or re-keying it to calibration", () => {
    const { config } = compile();
    const iris = config?.agents.find((a) => a.id === "iris");
    expect(iris?.persona.id).toBe("tomas");
    expect(iris?.promptProfile.personaId).toBe("iris");
    expect(iris?.promptProfile.provenance).toMatchObject({ personaId: "iris", originKind: "synthetic_original", status: "active" });
  });

  it("compiles a generated room for deterministic mock inspection with unknown-provenance warnings and no blocking error", () => {
    const generated = roomFiles({
      title: "The empty platform",
      situation: "Two fictional travellers blame each other for a missed train.",
      people: [
        { name: "Casey Fiction", role: "connector", goal: "Catch the train." },
        { name: "Devon Fiction", role: "skeptic", goal: "Prove the delay was avoidable." },
      ],
    });
    const result = compile({ kind: "markdown", personas: generated.personas, scenario: generated.scenario });
    expect(result.ok).toBe(true);
    expect(result.config).not.toBeNull();
    expect(result.diagnostics.filter((d) => d.level === "error")).toEqual([]);
    const warnings = result.diagnostics.filter((d) => d.level === "warning").map((d) => d.message).join(" ");
    expect(warnings).toContain("originKind is unknown");
    expect(warnings).toContain("active ledger means only that this is the current ledger, not authorization");
    expect(warnings).toContain("mock/compile inspection may proceed");
    expect(warnings).toContain("real local inference, publication, human deployment, and non-local provider egress fail closed");
    for (const agent of result.config?.agents ?? []) {
      expect(agent.promptProfile.provenance).toMatchObject({ originKind: "unknown", status: "active" });
      expect(agent.llm.providerType).toBe("mock");
    }
  });

  it("keys the language table by the same filename the agents point at", () => {
    const { summary } = compile();
    const looked = (summary?.agents ?? []).map((a) => summary?.languages[a.personaFile]?.language);
    expect(looked).toEqual(["pt-BR", "pt-BR", "pt-BR"]);
  });

  it("reports the detected language and where it came from", () => {
    const { summary } = compile();
    expect(summary?.languages["iris.persona.md"]).toMatchObject({
      language: "pt-BR",
      source: "frontmatter",
    });
  });

  it("returns no summary and no config when the scenario does not compile", () => {
    const result = compile({
      kind: "markdown",
      personas: [],
      scenario: { filename: "broken.md", text: "---\nname: x\n---\n" },
    });
    expect(result.ok).toBe(false);
    expect(result.config).toBeNull();
    expect(result.summary).toBeNull();
    expect(result.diagnostics.some((d) => d.level === "error")).toBe(true);
  });

  it("gives a raw-JSON config a fresh simulation id", () => {
    // The LLM budget singleton is keyed by simulation id, so a pinned id from a
    // pasted config would corrupt accounting for the next run.
    const built = compile();
    const result = compile({
      kind: "raw-json",
      config: { ...built.config, simulation: { ...built.config?.simulation, id: "local-dev" } },
    });
    expect(result.ok).toBe(true);
    expect(result.config?.simulation.id).toBe("sim_test");
  });
});

describe("compileRunInputs — one language per scene", () => {
  const withoutLanguage = (text: string) => text.replace(/^language: .*\n/m, "");

  it("gives a persona with no language the scene's, not a guess from its prose", () => {
    const { summary } = compile({
      kind: "markdown",
      scenario: markdown().scenario,
      personas: [
        { filename: "iris.persona.md", text: withoutLanguage(IRIS) },
        { filename: "dario.persona.md", text: withoutLanguage(DARIO) },
      ],
    });
    expect(summary?.languages["iris.persona.md"]?.language).toBe("pt-BR");
    expect(summary?.languages["iris.persona.md"]?.source).toBe("scenario");
  });

  it("keeps a persona's own explicit language and says when it differs from the scene", () => {
    const { summary, diagnostics } = compile({
      kind: "markdown",
      scenario: markdown().scenario,
      personas: [
        { filename: "iris.persona.md", text: IRIS.replace("language: pt-BR", "language: en") },
        { filename: "dario.persona.md", text: DARIO },
      ],
    });
    expect(summary?.languages["iris.persona.md"]?.language).toBe("en");
    expect(diagnostics.some((d) => d.level === "warning" && /language/i.test(d.message) && /iris/.test(d.message + (d.file ?? "")))).toBe(true);
  });
});
