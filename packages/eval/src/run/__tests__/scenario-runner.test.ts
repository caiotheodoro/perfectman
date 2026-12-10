import { describe, it, expect } from "vitest";
import { getPersonaById, getPersonaPackById, getScenario, type PersonaPack, type ScenarioPersonaBundle } from "@perfectman/shared";
import { canonicalPersonaResolver, personaBundleResolver, ScenarioRunner, scenarioToConfig } from "../scenario-runner.js";

describe("scenarioToConfig — hidden objective threading", () => {
  it("carries an agent's seeded hiddenObjective onto its promptProfile", () => {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");

    const objective = { description: "quero ser escolhido líder do grupo", scarceResourceId: "group_leadership" };
    const scenario = {
      ...base,
      agents: base.agents.map((a, i) => (i === 0 ? { ...a, hiddenObjective: objective } : a)),
    };

    const config = scenarioToConfig(scenario, "mock");

    expect(config.agents[0]!.promptProfile.hiddenObjective).toEqual(objective);
    expect(config.agents[1]!.promptProfile.hiddenObjective).toBeUndefined();
  });

  it("carries an agent's seeded scenarioContext onto its promptProfile", () => {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");

    const scenarioContext = {
      roomContext: "Você é um sócio de uma empresa em processo de venda.",
      startingMood: "Alerta.",
      introBehaviorInstruction: "Questione o prazo apertado.",
    };
    const scenario = {
      ...base,
      agents: base.agents.map((a, i) => (i === 0 ? { ...a, scenarioContext } : a)),
    };

    const config = scenarioToConfig(scenario, "mock");

    expect(config.agents[0]!.promptProfile.scenarioContext).toEqual(scenarioContext);
    expect(config.agents[1]!.promptProfile.scenarioContext).toBeUndefined();
  });
});

describe("scenarioToConfig — persona re-skin", () => {
  it("gives a re-skinned hoc agent its scene name and only in-cast relationship biases", () => {
    const scenario = getScenario("hoc_fatia_que_nao_existe");
    if (!scenario) throw new Error("hoc_fatia_que_nao_existe missing from the scenario registry");
    const config = scenarioToConfig(scenario, "mock");
    const iris = config.agents.find(a => a.id === "iris")!;
    expect(iris.promptProfile.displayName).toBe("Íris");
    expect(iris.promptProfile.identityFrame).toContain("Íris");
    const peers = Object.keys(iris.promptProfile.relationshipBiases).sort();
    expect(peers).toEqual(["dario", "marcela", "theo"]);
    // Iris's scene seeds no memories of its own, so the pack's unresolved
    // lines stay; Dario's scene does, so his are replaced.
    const dario = config.agents.find(a => a.id === "dario")!;
    expect(dario.promptProfile.emotionalPatterns).toEqual([]);
  });
});


describe("scenario persona substrate", () => {
  function shell(id: string, displayName: string) {
    const basePersona = getPersonaById("dario");
    const basePack = getPersonaPackById("dario");
    if (!basePersona || !basePack) throw new Error("canonical dario fixture missing");
    const persona = { ...basePersona, id, name: displayName, emotionalReactivity: id.endsWith("-a") ? 0.123 : 0.234 };
    const pack: PersonaPack = {
      ...basePack,
      personaId: id,
      displayName,
      styleExamples: [id.endsWith("-a") ? "alpha exact substrate line" : "beta exact substrate line"],
      provenance: basePack.provenance
        ? { ...basePack.provenance, personaId: id, displayName }
        : undefined,
    };
    return { persona, pack };
  }

  function twoShellBundle(): ScenarioPersonaBundle {
    return {
      schemaVersion: 1,
      id: "test-measurement-shells",
      personas: [shell("measurement-shell-a", "Measurement Shell A"), shell("measurement-shell-b", "Measurement Shell B")],
    };
  }

  function twoShellScenario(withBundle = true) {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");
    return {
      ...base,
      agents: base.agents.slice(0, 2).map((a, i) => ({ ...a, personaId: `measurement-shell-${i === 0 ? "a" : "b"}` })),
      ...(withBundle ? { personaBundle: twoShellBundle() } : {}),
    };
  }

  it("fails closed on an unknown persona instead of substituting the first canonical persona", () => {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");
    const scenario = {
      ...base,
      agents: base.agents.map((a, i) => (i === 0 ? { ...a, personaId: "not-a-registered-persona" } : a)),
    };

    expect(() => scenarioToConfig(scenario, "mock")).toThrow(/Unknown persona "not-a-registered-persona".*no canonical substitute/);
    expect(canonicalPersonaResolver().resolve("not-a-registered-persona")).toBeUndefined();
  });

  it("uses an embedded measurement bundle exactly, including its prompt pack", () => {
    const scenario = twoShellScenario(true);
    const config = scenarioToConfig(scenario, "mock");

    expect(config.agents[0]!.persona.id).toBe("measurement-shell-a");
    expect(config.agents[0]!.promptProfile.personaId).toBe("measurement-shell-a");
    expect(config.agents[0]!.promptProfile.displayName).toBe("Measurement Shell A");
    expect(config.agents[1]!.persona.id).toBe("measurement-shell-b");
  });

  it("uses an explicitly injected bundle without embedding it in the scenario", () => {
    const scenario = twoShellScenario(false);
    const resolver = personaBundleResolver(twoShellBundle());
    const config = scenarioToConfig(scenario, "mock", undefined, { personaResolver: resolver });

    expect(config.agents.map((a) => a.persona.id)).toEqual(["measurement-shell-a", "measurement-shell-b"]);
  });

  it("rejects a resolver that aliases one persona id to different persona data", () => {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");
    const aliasing = {
      id: "test-alias",
      resolve: () => ({ persona: { ...getPersonaById("dario")!, id: "someone-else" } }),
    };
    const scenario = {
      ...base,
      agents: base.agents.map((a, i) => (i === 0 ? { ...a, personaId: "requested-shell" } : a)),
    };

    expect(() => scenarioToConfig(scenario, "mock", undefined, { personaResolver: aliasing })).toThrow(/substituted "someone-else"/);
  });


  it("the pulse engine receives the bundle's explicit calibration rather than server default inflation", async () => {
    const scenario = twoShellScenario(true);
    const seen = new Map<string, number>();

    await ScenarioRunner.run(scenario, {
      llmMode: "mock",
      pulseLimit: 1,
      stepWrap: (result, snapshot) => {
        seen.set(snapshot.agentState.agentId, snapshot.persona.emotionalReactivity);
        return result;
      },
    });

    expect(seen.get("measurement-shell-a")).toBeUndefined();
    expect(seen.get(scenario.agents[0]!.agentId)).toBe(0.123);
    expect(seen.get(scenario.agents[1]!.agentId)).toBe(0.234);
  });

  it("feeds explicit bundle packs to the persona-aware mock by scene agent id", async () => {
    const scenario = twoShellScenario(true);

    const artifact = await ScenarioRunner.run(scenario, { llmMode: "mock", pulseLimit: 2 });
    const generatedSpeech = artifact.events.filter(
      (event) => (event.type === "message_sent" || event.type === "reply_sent") && event.pulseIndex > 0,
    );

    expect(generatedSpeech.some((event) => event.payload["content"] === "alpha exact substrate line")).toBe(true);
    expect(generatedSpeech.some((event) => ["oi", "pois é", "verdade"].includes(String(event.payload["content"])))).toBe(false);
  });

  it("the runner rejects an unknown cast persona before seeding or running a pulse", async () => {
    const base = getScenario("motive_gossip");
    if (!base) throw new Error("motive_gossip missing from the scenario registry");
    const scenario = {
      ...base,
      agents: base.agents.map((a, i) => (i === 0 ? { ...a, personaId: "missing-measurement-persona" } : a)),
    };

    await expect(ScenarioRunner.run(scenario, { llmMode: "mock", pulseLimit: 0 })).rejects.toThrow(/Unknown persona "missing-measurement-persona"/);
  });
});
