import { describe, expect, it } from "vitest";
import { MOTIVE_ARCHETYPE_SCENARIOS } from "./motive-archetypes.js";
import { V1_BEHAVIOR_SCENARIOS } from "./v1-behaviors.js";
import { SCENARIO_REGISTRY } from "./library.js";
import { recastScenario } from "./recast.js";
import { CANONICAL_DISPLAY_NAMES, PLAN_STATUS_CAST, PLAN_STATUS_SCENES } from "./recast-plan-status.js";

const originals = [...MOTIVE_ARCHETYPE_SCENARIOS, ...V1_BEHAVIOR_SCENARIOS];
const sourceOf = (id: string) => originals.find((s) => s.id === id)!;

describe("plan-status clean-room recast", () => {
  it("replaces every persona id and display name", () => {
    for (const scene of PLAN_STATUS_SCENES) {
      const text = JSON.stringify(scene);
      for (const old of [...Object.keys(PLAN_STATUS_CAST), ...Object.values(CANONICAL_DISPLAY_NAMES)]) {
        expect(text.includes(old), `${scene.id} still contains ${old}`).toBe(false);
      }
    }
  });

  it("keeps the scene's signals, pulse count and channels", () => {
    for (const scene of PLAN_STATUS_SCENES) {
      const source = sourceOf(scene.id.replace(/__cleanroom$/, ""));
      const expectedSignals = JSON.parse(
        JSON.stringify(source.expectedSignals)
          .replaceAll("vasco", "bram")
          .replaceAll("dario", "ines")
          .replaceAll("tomas", "nuno"),
      );
      expect(scene.expectedSignals).toEqual(expectedSignals);
      expect(scene.pulseCount).toBe(source.pulseCount);
      expect(scene.channels).toHaveLength(source.channels.length);
      expect(scene.channels.map((c) => `${c.type}:${c.name}`)).toEqual(source.channels.map((c) => `${c.type}:${c.name}`));
    }
  });

  it("throws when a name survives", () => {
    const source = sourceOf("motive_repair");
    const partialCast = { ...PLAN_STATUS_CAST };
    delete (partialCast as Record<string, unknown>).tomas;
    expect(() => recastScenario(source, partialCast, CANONICAL_DISPLAY_NAMES)).toThrow(/still mentions/);
  });

  it("recast scenes are not in the bench registry", () => {
    expect(SCENARIO_REGISTRY.some((s) => s.id.endsWith("__cleanroom"))).toBe(false);
    expect(SCENARIO_REGISTRY.map((s) => s.id)).not.toContain("motive_repair__cleanroom");
  });
});
