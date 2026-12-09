import { MOTIVE_ARCHETYPE_SCENARIOS } from "./motive-archetypes.js";
import { V1_BEHAVIOR_SCENARIOS } from "./v1-behaviors.js";
import { recastScenario } from "./recast.js";
import type { RoleplayScenario } from "./scenario.types.js";

const byId = (id: string): RoleplayScenario => {
  const scene = [...MOTIVE_ARCHETYPE_SCENARIOS, ...V1_BEHAVIOR_SCENARIOS].find((s) => s.id === id);
  if (!scene) throw new Error(`plan-status source scene ${id} is missing`);
  return scene;
};

/**
 * Written once before any language-model run. Rationale by role fit:
 * vasco -> bram: publicly pressing/dominant instigator; dario -> ines: exclusion-sensitive
 * observer; tomas -> nuno: warm repairing connector. These mappings are stimulus choices,
 * not claims of equivalence.
 */
export const PLAN_STATUS_CAST = {
  vasco: { personaId: "bram", displayName: "Bram" },
  dario: { personaId: "ines", displayName: "Ines" },
  tomas: { personaId: "nuno", displayName: "Nuno" },
} as const;

export const CANONICAL_DISPLAY_NAMES = {
  vasco: "Vasco",
  dario: "Dario",
  tomas: "Tomas",
} as const;

export const PLAN_STATUS_SCENES = ["motive_avoidance", "motive_repair", "v1_exclusion_inferred"]
  .map((id) => recastScenario(byId(id), PLAN_STATUS_CAST, CANONICAL_DISPLAY_NAMES));
