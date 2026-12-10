import { describe, expect, it } from "vitest";
import { ALL_PERSONAS } from "../constants/personas.js";
import { validatePersonaProvenance } from "../persona/persona-provenance.types.js";
import { ALL_PERSONA_PACKS } from "./index.js";
import { REPLICATION_PERSONAS, REPLICATION_PERSONA_PACKS } from "./replication/index.js";

describe("replication clean-room persona packs", () => {
  it("exports five paired configs and packs outside the product roster", () => {
    expect(REPLICATION_PERSONAS).toHaveLength(5);
    expect(REPLICATION_PERSONA_PACKS).toHaveLength(5);
    expect(REPLICATION_PERSONA_PACKS.map((pack) => pack.personaId)).toEqual(REPLICATION_PERSONAS.map((persona) => persona.id));
    for (const persona of REPLICATION_PERSONAS) {
      expect(ALL_PERSONAS.some((canonical) => canonical.id === persona.id)).toBe(false);
      expect(ALL_PERSONA_PACKS.some((canonical) => canonical.personaId === persona.id)).toBe(false);
    }
  });

  it("covers the five dramatic functions with a complete within-population relationship map", () => {
    expect(new Set(REPLICATION_PERSONAS.map((persona) => persona.archetype))).toEqual(new Set(["provocateur", "observer", "connector", "strategist", "enthusiast"]));
    const ids = REPLICATION_PERSONAS.map((persona) => persona.id);
    for (const pack of REPLICATION_PERSONA_PACKS) {
      expect(Object.keys(pack.relationshipBiases).sort()).toEqual(ids.filter((id) => id !== pack.personaId).sort());
    }
  });

  it("has structurally valid active synthetic-original provenance ledgers", () => {
    for (const pack of REPLICATION_PERSONA_PACKS) {
      const checked = validatePersonaProvenance(pack.provenance);
      expect(checked.problems, pack.personaId).toEqual([]);
      expect(checked.value?.originKind).toBe("synthetic_original");
      expect(checked.value?.status).toBe("active");
      expect(checked.value?.permissions).toEqual({
        mayUseInLocalResearch: true,
        mayUseInPublishedArtifacts: false,
        mayUseInHumanDeployment: false,
      });
    }
  });

  it("does not reuse canonical style examples", () => {
    const canonicalExamples = new Set(ALL_PERSONA_PACKS.flatMap((pack) => pack.styleExamples));
    for (const pack of REPLICATION_PERSONA_PACKS) {
      expect(pack.styleExamples.length).toBeGreaterThanOrEqual(12);
      for (const example of pack.styleExamples) expect(canonicalExamples.has(example), `${pack.personaId}: ${example}`).toBe(false);
    }
  });
});
