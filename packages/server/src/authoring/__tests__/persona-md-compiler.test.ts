import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { personaProvenanceUseProblem } from "@perfectman/shared";
import { compilePersonaMarkdown } from "../persona-md-compiler.js";
import type { Diagnostic } from "../diagnostics.js";

const FIXTURE = readFileSync(join(__dirname, "fixtures/iris.persona.md"), "utf8");

function provenanceYaml(personaId: string): string {
  return `provenance:\n  schemaVersion: 1\n  personaId: ${personaId}\n  displayName: Test Persona\n  originKind: synthetic_original\n  status: active\n  authoredBy: compiler test\n  createdAt: "2026-12-06T00:00:00.000Z"\n  updatedAt: "2026-12-06T00:00:00.000Z"\n  sourceRefs:\n    - kind: none\n      ref: compiler-test\n      consentScope: none\n      consentStatus: not_applicable\n  transformation:\n    method: none\n    identifiersRemoved: true\n    incidentsRemovedOrFictionalized: true\n    relationshipGraphFictionalized: true\n    styleParaphrased: true\n  sensitivity:\n    psychologicalInferences: false\n    relationshipInferences: false\n    incidentReferences: false\n    directStyleEvidence: false\n  permissions:\n    mayUseInLocalResearch: true\n    mayUseInPublishedArtifacts: true\n    mayUseInHumanDeployment: true\n  decisionRefs:\n    - compiler-test\n`;
}

function compile(text: string, file = "iris.persona.md") {
  // Test documents are synthetic and otherwise exercise unrelated fields; inject
  // provenance here so production compilation remains fail-closed.
  if (text.startsWith("---") && !text.includes("provenance:")) {
    const id = /(?:personaId|id):\s*"?([\w-]+)"?/.exec(text)?.[1] ?? "a";
    text = text.replace(/\n---\n/, `\n${provenanceYaml(id)}---\n`);
  }
  return compilePersonaMarkdown(text, file);
}

function messages(diagnostics: readonly Diagnostic[], level: Diagnostic["level"]): string[] {
  return diagnostics.filter((d) => d.level === level).map((d) => d.message);
}

describe("compilePersonaMarkdown — the golden fixture", () => {
  const result = compile(FIXTURE);

  it("compiles without errors and keeps the compiler fixture closed to real-model use", () => {
    expect(result.pack).not.toBeNull();
    expect(messages(result.diagnostics, "error")).toEqual([]);
    const provenance = result.pack?.provenance;
    expect(provenance?.permissions).toMatchObject({
      mayUseInLocalResearch: false,
      mayUseInPublishedArtifacts: false,
      mayUseInHumanDeployment: false,
    });
    expect(personaProvenanceUseProblem(provenance, "research_local")).toContain("not cleared for local research use");
    expect(personaProvenanceUseProblem(provenance, "published")).toContain("not cleared for published artifacts");
    expect(personaProvenanceUseProblem(provenance, "human_deployment")).toContain("not cleared for human deployment");
    expect(personaProvenanceUseProblem(provenance, "provider_egress", { nonLocalProvider: true })).toContain("not cleared to leave the machine");
  });

  it("maps frontmatter identity fields onto the pack", () => {
    expect(result.pack).toMatchObject({
      personaId: "iris",
      displayName: "Íris",
      archetype: "connector",
      language: "pt-BR",
    });
  });

  it("takes the identity frame from ## Identity as prose", () => {
    expect(result.pack?.identityFrame).toContain("Você é Íris");
    expect(result.pack?.identityFrame).toContain("porque você se importa demais.");
  });

  it("reads voice, style examples and social theory as bullet lists", () => {
    expect(result.pack?.voiceGuidelines).toHaveLength(2);
    expect(result.pack?.styleExamples).toEqual([
      "gente, respira comigo",
      "isso merece um almoço pra conversar direito",
      "tô bem sim!! (não tô, mas depois eu conto)",
    ]);
    expect(result.pack?.socialTheory).toHaveLength(1);
  });

  it("reads relationships as agentId → description", () => {
    expect(result.pack?.relationshipBiases).toEqual({
      dario: "Quando ele fica quieto você sente como uma mudança de clima.",
      marcela: "A aprovação dela é a única que te desestabiliza.",
    });
  });

  it("reads memory seeds from the fenced yaml block", () => {
    expect(result.pack?.memorySeeds).toEqual([
      {
        type: "relationship",
        subjectAgentIds: ["dario"],
        summary: "Ele sumiu no fim da noite e eu só percebi de manhã.",
        emotionalTone: "guilt",
        confidence: 0.8,
        intensity: 0.6,
        unresolved: true,
      },
    ]);
  });

  it("preserves a trigger sensitivity above 1 — packs use these as multipliers", () => {
    expect(result.pack?.edgeProfile.triggers[0]?.sensitivity).toBe(2.2);
  });

  it("collects the edge profile from its four prose sections", () => {
    expect(result.pack?.edgeProfile).toMatchObject({
      chaosCap: "medium",
      maskTells: ["Alegria que chega um tempo rápido demais."],
      impulseBehaviors: ["Manda um privado antes de responder em público."],
      privateMotiveLexicon: ["Preciso que ninguém saia daqui magoado comigo."],
      hardLimits: ["Nunca expõe um segredo que alguém contou em privado."],
    });
  });

  it("reads presence and sampling from frontmatter", () => {
    expect(result.pack?.presenceProfile).toEqual({
      responseDelayMs: [600, 3000],
      silenceTolerancePulses: 2,
      messageLength: "short",
      punctuationTells: ["kk", "..."],
    });
    expect(result.pack?.sampling).toEqual({
      temperature: 0.9,
      topP: 0.95,
      repetitionPenalty: 1.15,
      maxTokens: 400,
    });
  });

  it("carries writingStyle and calibrationFrom, which have no PersonaPack slot", () => {
    expect(result).toMatchObject({
      writingStyle: "warm, quick, deflects with humor when cornered",
      calibrationFrom: "tomas",
    });
  });

  it("notes that pending intentions are authored but not yet read by the prompt compiler", () => {
    expect(messages(result.diagnostics, "info").join(" ")).toContain("Pending Intentions");
  });
});

describe("compilePersonaMarkdown — required fields", () => {
  it("errors on missing identity frontmatter, naming each field", () => {
    const result = compile("## Identity\nx\n## Voice\n- y\n## Style Examples\n- a\n- b\n- c");
    const errors = messages(result.diagnostics, "error").join(" ");
    expect(errors).toContain("personaId");
    expect(errors).toContain("displayName");
    expect(errors).toContain("archetype");
  });

  it("errors when ## Identity is absent", () => {
    const result = compile("---\npersonaId: a\ndisplayName: A\narchetype: x\n---\n## Voice\n- v");
    expect(messages(result.diagnostics, "error").join(" ")).toContain("no `## Identity` section");
  });

  it("errors when there are fewer than three style examples", () => {
    const result = compile(
      "---\npersonaId: a\ndisplayName: A\narchetype: x\n---\n## Identity\ni\n## Voice\n- v\n## Style Examples\n- one\n- two",
    );
    expect(messages(result.diagnostics, "error").join(" ")).toContain("2 style example(s)");
  });

  it("accepts `id`/`name` as aliases for personaId/displayName", () => {
    const result = compile("---\nid: a\nname: A\narchetype: x\n---\n## Identity\ni\n## Voice\n- v\n## Style Examples\n- 1\n- 2\n- 3");
    expect(result.pack).toMatchObject({ personaId: "a", displayName: "A" });
  });

  it("returns a null pack rather than throwing when the markdown itself is malformed", () => {
    const result = compile("---\nid: [unclosed\n---\n");
    expect(result.pack).toBeNull();
    expect(messages(result.diagnostics, "error").join(" ")).toContain("not valid YAML");
  });
});

describe("compilePersonaMarkdown — provenance fail-closed", () => {
  it("errors when a persona has no provenance ledger", () => {
    const raw = "---\npersonaId: a\ndisplayName: A\narchetype: x\n---\n## Identity\ni\n## Voice\n- v\n## Style Examples\n- 1\n- 2\n- 3";
    const result = compilePersonaMarkdown(raw, "raw.persona.md");
    expect(result.diagnostics.filter((d) => d.level === "error").map((d) => d.message).join(" ")).toContain("no frontmatter `provenance`");
  });

  it("treats a self-declared real-person ledger as metadata and fails publication/deployment/egress closed", () => {
    // The golden fixture itself is a closed compiler fixture. Restore broad
    // self-declared permissions only in memory here so this test isolates the
    // stronger real-person-derived closure rather than the permission check.
    const deployableFixture = FIXTURE
      .replace("originKind: synthetic_original", "originKind: real_person_derived")
      .replace("mayUseInLocalResearch: false", "mayUseInLocalResearch: true")
      .replace("mayUseInPublishedArtifacts: false", "mayUseInPublishedArtifacts: true")
      .replace("mayUseInHumanDeployment: false", "mayUseInHumanDeployment: true");
    const result = compilePersonaMarkdown(deployableFixture, "iris.persona.md");
    expect(messages(result.diagnostics, "error")).toEqual([]);
    expect(messages(result.diagnostics, "warning").join(" ")).toContain("not reviewer-attested authorization");
    expect(result.pack?.provenance?.originKind).toBe("real_person_derived");
    expect(personaProvenanceUseProblem(result.pack?.provenance, "published")).toContain("reviewer-attested");
    expect(personaProvenanceUseProblem(result.pack?.provenance, "human_deployment")).toContain("reviewer-attested");
    expect(personaProvenanceUseProblem(result.pack?.provenance, "provider_egress", { nonLocalProvider: true })).toContain("reviewer-attested");
  });
});

describe("compilePersonaMarkdown — shipped example casts", () => {
  it("every shipped Markdown persona carries a valid active matching provenance ledger and compiles executable", () => {
    const root = join(__dirname, "../../../../../examples/presets/casts");
    const files = readdirSync(root).flatMap((cast) => readdirSync(join(root, cast)).filter((f) => f.endsWith(".persona.md")).map((f) => join(root, cast, f)));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const result = compilePersonaMarkdown(readFileSync(file, "utf8"), file);
      expect(result.diagnostics.filter((d) => d.level === "error"), file).toEqual([]);
      expect(result.pack?.provenance?.personaId, file).toBe(result.pack?.personaId);
    }
  });
});

describe("compilePersonaMarkdown — nothing fails silently", () => {
  const base = "---\npersonaId: a\ndisplayName: A\narchetype: x\n---\n## Identity\ni\n## Voice\n- v\n## Style Examples\n- 1\n- 2\n- 3\n";

  it.each([
    {
      name: "unrecognized section",
      suffix: "## Style Exmples\n- oops",
      warning: "Unrecognized section",
      hint: "style examples",
    },
    {
      name: "structured section without yaml",
      suffix: "## Memories\n- he took credit for her work",
      warning: "no ```yaml block",
    },
    {
      name: "malformed relationship bullet",
      suffix: "## Relationships\n- dario is annoying",
      warning: "agentId: description",
    },
  ])("warns on $name instead of dropping it silently", ({ suffix, warning, hint }) => {
    const result = compile(`${base}${suffix}`);
    if (hint) {
      const diagnostic = result.diagnostics.find((d) => d.level === "warning");
      expect(diagnostic?.message).toContain(warning);
      expect(diagnostic?.hint).toContain(hint);
    } else {
      expect(messages(result.diagnostics, "warning").join(" ")).toContain(warning);
    }
  });

  it("errors on a memory with no summary, keeping the other entries", () => {
    const result = compile(
      `${base}## Memories\n\`\`\`yaml\n- type: episodic\n  emotionalTone: anger\n- type: episodic\n  summary: kept\n\`\`\``,
    );
    expect(messages(result.diagnostics, "error").join(" ")).toContain("no `summary`");
    expect(result.pack?.memorySeeds).toHaveLength(1);
  });

  it("warns and falls back on an out-of-range enum rather than emitting an invalid pack", () => {
    const result = compile(`${base.replace("archetype: x", "archetype: x\nchaosCap: chaotic")}`);
    expect(messages(result.diagnostics, "warning").join(" ")).toContain("chaosCap");
    expect(result.pack?.edgeProfile.chaosCap).toBe("medium");
  });

  it("clamps an out-of-range confidence and says so", () => {
    const result = compile(
      `${base}## Memories\n\`\`\`yaml\n- type: episodic\n  summary: s\n  confidence: 4\n\`\`\``,
    );
    expect(messages(result.diagnostics, "warning").join(" ")).toContain("clamped");
    expect(result.pack?.memorySeeds[0]?.confidence).toBe(1);
  });

  it("detects the language when frontmatter does not declare one", () => {
    const result = compile(
      "---\npersonaId: a\ndisplayName: A\narchetype: x\n---\n## Identity\nVocê é a pessoa que não desiste quando alguém precisa de você.\n## Voice\n- calorosa\n## Style Examples\n- 1\n- 2\n- 3",
    );
    expect(result.pack?.language).toBe("pt-BR");
    expect(result.language?.source).toBe("heuristic");
  });
});

describe("compilePersonaMarkdown — presence defaults", () => {
  const bare = (presence: string) => `---\npersonaId: "ana"\ndisplayName: "Ana"\narchetype: "connector"\nlanguage: "pt-BR"\n${presence}---\n\n## Identity\nVocê é Ana.\n\n## Voice\n- Fala curto.\n\n## Style Examples\n- Oi.\n- Pode ser.\n- Hm, não sei.\n`;

  it("a persona that says nothing about its message length speaks in short lines (it used to be medium, cap 40)", () => {
    expect(compile(bare(""), "ana.persona.md").pack?.presenceProfile.messageLength).toBe("short");
    expect(compile(bare("presence:\n  responseDelayMs: [500, 2000]\n"), "ana.persona.md").pack?.presenceProfile.messageLength).toBe("short");
  });

  it("an explicit length is respected, medium included", () => {
    expect(compile(bare("presence:\n  messageLength: medium\n"), "ana.persona.md").pack?.presenceProfile.messageLength).toBe("medium");
    expect(compile(bare("presence:\n  messageLength: long\n"), "ana.persona.md").pack?.presenceProfile.messageLength).toBe("long");
  });
});

