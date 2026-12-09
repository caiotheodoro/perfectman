import type { RoleplayScenario } from "./scenario.types.js";

/**
 * Copy a scenario with personas replaced. The walk replaces strings in values and object
 * keys, including relational keys, then refuses the copy if any old id or display name survives.
 * This is a pre-freeze clean-room rewriting helper; it is not evidence that the recast is
 * the same stimulus.
 */
export function recastScenario(
  scenario: RoleplayScenario,
  cast: Record<string, { personaId: string; displayName: string }>,
  oldNames: Record<string, string>,
  idSuffix = "__cleanroom",
): RoleplayScenario {
  const replaceText = (input: string): string => {
    let text = input;
    for (const [oldId, next] of Object.entries(cast)) {
      text = text.replaceAll(oldId, next.personaId);
      const oldName = oldNames[oldId];
      if (oldName) text = text.replaceAll(oldName, next.displayName);
    }
    return text;
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return replaceText(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) out[replaceText(key)] = walk(child);
      return out;
    }
    return value;
  };
  const copy = walk(scenario) as RoleplayScenario;
  copy.id = `${scenario.id}${idSuffix}`;
  const left = Object.keys(cast).concat(Object.values(oldNames)).filter((s) => JSON.stringify(copy).includes(s));
  if (left.length) throw new Error(`recast of ${scenario.id} still mentions ${left.join(", ")}`);
  return copy;
}
