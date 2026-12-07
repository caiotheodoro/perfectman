import { describe, it, expect } from "vitest";
import { PersonaLoader, personaPackToProfile } from "../persona-loader.js";
import { getPersonaPackById, personaProvenanceUseProblem } from "@perfectman/shared";
import { GENERIC_PROMPT_PROFILE } from "../persona-prompt-profile.js";

describe("PersonaLoader", () => {
  it("resolves the authored persona pack for a canonical persona", () => {
    const profile = PersonaLoader.getProfile("vasco");
    expect(profile).toBeDefined();
    expect(profile.personaId).toBe("vasco");
    expect(profile.displayName).toBe("Vasco");
    expect(profile.language).toBe("pt-BR");
    expect(profile.identityFrame.length).toBeGreaterThan(40);
    expect(profile.voiceGuidelines.length).toBeGreaterThanOrEqual(3);
    expect(profile.styleExamples.default.length).toBeGreaterThanOrEqual(5);
    expect(Object.keys(profile.relationshipBiases).length).toBeGreaterThanOrEqual(1);
  });

  it("carries the persona's messageLength into the prompt profile", () => {
    const pack = getPersonaPackById("vasco");
    expect(pack).toBeDefined();
    const profile = personaPackToProfile(pack!);

    expect(profile.messageLength).toBe(pack!.presenceProfile.messageLength);
  });

  it("capitalises the displayName from the personaId", () => {
    const profile = PersonaLoader.getProfile("DARIO");
    expect(profile.displayName).toBe("DARIO");
    expect(profile.personaId).toBe("DARIO");
  });

  it("returns a generic fallback profile for any persona ID not supplied by local config", () => {
    const profile = PersonaLoader.getProfile("unknown-persona");

    expect(profile).toBeDefined();
    expect(profile).not.toBe(GENERIC_PROMPT_PROFILE);
    expect(profile.personaId).toBe("unknown-persona");
    expect(profile.displayName).toBe("Unknown-persona");
    expect(profile.language).toBe("en");
    expect(profile.identityFrame).toContain("standard chat room participant");
  });

  it("does not ship versioned real-person profiles by persona ID", () => {
    const profile = PersonaLoader.getProfile("real-person-id");

    expect(profile.personaId).toBe("real-person-id");
    expect(profile.displayName).toBe("Real-person-id");
    expect(profile.identityFrame).toContain("standard chat room participant");
  });

  it("unknown fallback provenance is unknown and fail-closed rather than inheriting the generic synthetic ledger", () => {
    const profile = PersonaLoader.getProfile("definitely-unknown-persona");
    expect(profile.provenance?.personaId).toBe("definitely-unknown-persona");
    expect(profile.provenance?.originKind).toBe("unknown");
    expect(personaProvenanceUseProblem(profile.provenance, "provider_egress", { nonLocalProvider: true })).toContain("non-local provider");
    expect(personaProvenanceUseProblem(profile.provenance, "human_deployment")).toContain("not cleared for human deployment");
    expect(personaProvenanceUseProblem(profile.provenance, "published")).toContain("not cleared for published artifacts");
  });

  it("should default LLMConfig to mock settings", () => {
    const config = PersonaLoader.getLLMConfig("example-character");
    expect(config).toBeDefined();
    expect(config.providerType).toBe("mock");
    expect(config.modelName).toBe("mock-model");
    expect(config.timeoutMs).toBe(5000);
  });

  it("should apply persona-tuned sampling for canonical personas", () => {
    const config = PersonaLoader.getLLMConfig("dario");
    expect(config.temperature).toBe(0.7);
    expect(config.extraBody).toMatchObject({ top_p: 0.9 });
  });

  it("should apply custom overrides to resolved LLMConfig", () => {
    const overrides = {
      providerType: "openai-compatible" as const,
      modelName: "qwen-3-special",
      temperature: 0.9,
    };
    const config = PersonaLoader.getLLMConfig("example-character", overrides);
    expect(config).toBeDefined();
    expect(config.providerType).toBe("openai-compatible");
    expect(config.modelName).toBe("qwen-3-special");
    expect(config.temperature).toBe(0.9);
    expect(config.timeoutMs).toBe(5000); // kept default from base mock
  });
});

describe("personaPackToProfile — scenario re-skin", () => {
  const pack = getPersonaPackById("vasco");
  if (!pack) throw new Error("vasco pack missing");
  const cast = ["iris", "dario", "marcela", "theo"];
  const scenarioContext = {
    roomContext: "Você é Íris.",
    startingMood: "Apressada.",
    introBehaviorInstruction: "Anuncie a proposta.",
    displayName: "Íris",
    castMap: { dario: "dario", lara: "marcela", tomas: "theo" },
  };
  const castDisplayNames = { iris: "Íris", dario: "Dario", marcela: "Marcela", theo: "Théo" };

  it("lets the scenario's displayName win over the pack's and says so in the identity frame", () => {
    const profile = personaPackToProfile(pack, { scenarioContext, castAgentIds: cast, castDisplayNames });
    expect(profile.displayName).toBe("Íris");
    expect(profile.identityFrame.startsWith("In this scene you are Íris")).toBe(true);
    expect(profile.identityFrame).toContain(pack.identityFrame);
    // Without a re-skin nothing changes.
    expect(personaPackToProfile(pack).displayName).toBe("Vasco");
  });

  it("remaps relationship biases through castMap and drops peers outside the cast", () => {
    const profile = personaPackToProfile(pack, { scenarioContext, castAgentIds: cast, castDisplayNames });
    expect(Object.keys(profile.relationshipBiases).sort()).toEqual(["dario", "marcela", "theo"]);
    // Same prose, scene names substituted for pack names.
    expect(profile.relationshipBiases["marcela"]?.view).toBe(
      pack.relationshipBiases["lara"]!.replace(/\bLara\b/g, "Marcela").replace(/\bDario\b/g, "Dario").replace(/\bTomas\b/g, "Théo"),
    );
    expect(Object.keys(personaPackToProfile(pack).relationshipBiases)).toContain("renan");
  });

  it("casts the renan pack for the first time: biases about all four peers survive under the band's ids", () => {
    // hoc_banda_no_festival — Renan is the fifth member, so renan's biases about
    // vasco/dario/lara/tomas must all land on vic/dudu/bea/kai, and the
    // scene name wins over the pack's "Renan" spelling exactly as for others.
    const renan = getPersonaPackById("renan");
    if (!renan) throw new Error("renan pack missing");
    const bandCast = ["vic", "bea", "dudu", "kai", "renan"];
    const profile = personaPackToProfile(renan, {
      scenarioContext: {
        roomContext: "Você é Renan, tecladista.",
        startingMood: "Elétrico.",
        introBehaviorInstruction: "Pergunte na cara.",
        displayName: "Renan",
        castMap: { vasco: "vic", dario: "dudu", lara: "bea", tomas: "kai", renan: "renan" },
      },
      castAgentIds: bandCast,
      castDisplayNames: { vic: "Vic", bea: "Bea", dudu: "Dudu", kai: "Kai", renan: "Renan" },
    });
    expect(Object.keys(profile.relationshipBiases).sort()).toEqual(["bea", "dudu", "kai", "vic"]);
    // The prose is re-skinned too: the pack says "Vasco gives instant material"; the band member is Vic. A real read had Renan calling Bea
    // "lara" and Kai "tomas" before this.
    expect(profile.relationshipBiases["vic"]?.view).toContain("Vic gives instant material");
    expect(profile.relationshipBiases["vic"]?.view).not.toMatch(/\bVasco\b/);
    expect(profile.relationshipBiases["bea"]?.view).toMatch(/^Bea /);
    expect(profile.relationshipBiases["bea"]?.view).not.toMatch(/\bLara\b/);
    expect(profile.relationshipBiases["kai"]?.view).not.toMatch(/\bTomas\b/);
    expect(profile.displayName).toBe("Renan");
  });

  it("drops pack-derived unresolved memory lines when the scenario seeds its own memories", () => {
    const seeded = personaPackToProfile(pack, { scenarioContext, castAgentIds: cast, castDisplayNames, replacesMemories: true });
    expect(seeded.emotionalPatterns).toEqual([]);
    const unseeded = personaPackToProfile(pack, { scenarioContext, castAgentIds: cast, castDisplayNames });
    expect(unseeded.emotionalPatterns.length).toBeGreaterThan(0);
  });
});
